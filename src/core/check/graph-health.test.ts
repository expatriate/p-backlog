import { setImmediate } from "node:timers/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeGraphDb } from "../code-review-graph/testing/make-graph-db";
import { makeTask } from "../model/testing/make-task";
import { JOURNAL_FILE } from "../store/journal";
import { loadBacklog } from "../store/load";
import { gitCommitAll, gitHead, gitRun, makeTempDir, projectFile, writeFiles } from "../store/testing/temp-dirs";
import { pinnedGraphHealth, projectGraphHealth } from "./graph-health";

const CODE = ["export function one() {", "  return 1;", "}", ""].join("\n");
const SYMBOLS = [{ name: "one", kind: "Function", from: 1, to: 3 }];
const FILES = ["src/a.ts", "src/b.ts", "src/c.ts"];

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const tasks = FILES.map((path, index) => makeTask({ id: `SPA-${index + 1}`, source: `${path}:2` }));

async function repoWithGraph(editedAfterBuild: readonly string[]): Promise<string> {
  const repo = await makeTempDir();
  await writeFiles(repo, Object.fromEntries(FILES.map((path) => [path, editedAfterBuild.includes(path) ? `${CODE}// правка\n` : CODE])));
  await makeGraphDb(
    repo,
    FILES.map((path) => ({ path, hash: sha(CODE), symbols: SYMBOLS })),
  );
  return repo;
}

describe("pinnedGraphHealth", () => {
  it.each([false, true])("считает символы второго репозитория и сохраняет их при недоступном первом графе (%s)", async (unreadable) => {
    const root = await makeTempDir();
    const first = await makeTempDir();
    const second = await repoWithGraph([]);
    await writeFiles(first, { "src/other.ts": CODE });
    await writeFiles(root, { "spa/project.md": projectFile("SPA", [first, second]) });
    if (unreadable) await makeGraphDb(first, [], { schemaVersion: 99 });
    else await makeGraphDb(first, [{ path: "src/other.ts", hash: sha(CODE), symbols: SYMBOLS }]);
    const {
      projects: [project],
    } = await loadBacklog(root);
    if (project === undefined) throw new Error("Missing test project");
    const pinned = [...tasks, makeTask({ id: "SPA-4", source: "src/other.ts:2" })];

    expect(await projectGraphHealth(project, pinned, root, root)).toEqual({ state: "fresh", pinned: 4, resolved: unreadable ? 3 : 4 });
  });

  it("без второго checkout считает подтверждённый символ и оставляет неоднозначный источник без символа", async () => {
    const root = await makeTempDir();
    const repo = await repoWithGraph([]);
    gitRun(repo, ["init", "-q", "-b", "master"], "2026-09-10T10:00:00Z");
    gitCommitAll(repo, "Исходники", "2026-09-10T10:00:00Z");
    const [confirmed] = tasks;
    if (confirmed === undefined) throw new Error("Missing test task");
    const created = { kind: "created", task: confirmed.id, at: confirmed.created, type: "task", priority: "medium", tags: [], via: "cli", origin: { commit: gitHead(repo), repo } };
    await writeFiles(root, { "spa/project.md": projectFile("SPA", [repo, join(root, "offline")]), ["spa/" + JOURNAL_FILE]: JSON.stringify(created) + "\n" });
    const {
      projects: [project],
    } = await loadBacklog(root);
    if (project === undefined) throw new Error("Missing test project");

    expect(await projectGraphHealth(project, tasks, root, root)).toEqual({ state: "fresh", pinned: 3, resolved: 1 });
  });

  it("длинная проверка отдаёт управление другим запросам и считает разные задачи одного файла", async () => {
    const repo = await repoWithGraph(["src/a.ts"]);
    const total = 120;
    const pinned = Array.from({ length: total }, (_, i) => makeTask({ id: `SPA-${i + 1}`, source: i < total - 2 ? "src/a.ts:2" : "src/b.ts:2" }));
    const other = setImmediate("ready");
    const health = pinnedGraphHealth(repo, pinned);
    expect(await Promise.race([health, other])).toBe("ready");
    expect(await health).toEqual({ state: "fresh", pinned: total, resolved: 2 });
  });

  it("граф, от которого ушла большая часть файлов с задачами, — устаревший, и символов он почти не находит", async () => {
    const repo = await repoWithGraph(["src/a.ts", "src/b.ts"]);

    expect(await pinnedGraphHealth(repo, tasks)).toEqual({ state: "stale", pinned: 3, resolved: 1 });
  });

  it("одна свежая правка при актуальном графе не делает его устаревшим", async () => {
    const repo = await repoWithGraph(["src/a.ts"]);

    expect(await pinnedGraphHealth(repo, tasks)).toEqual({ state: "fresh", pinned: 3, resolved: 2 });
  });

  it("без графа и с графом чужой версии — отдельные состояния, задачи с source всё равно посчитаны", async () => {
    const withoutGraph = await makeTempDir();
    const foreign = await makeTempDir();
    await makeGraphDb(foreign, [], { schemaVersion: 99 });

    expect(await pinnedGraphHealth(withoutGraph, tasks)).toEqual({ state: "none", pinned: 3, resolved: 0 });
    expect(await pinnedGraphHealth(foreign, tasks)).toEqual({ state: "unreadable", pinned: 3, resolved: 0 });
    expect(await pinnedGraphHealth(undefined, tasks)).toEqual({ state: "none", pinned: 3, resolved: 0 });
  });
});
