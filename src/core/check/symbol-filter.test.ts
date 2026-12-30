import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTask } from "../model/testing/make-task";
import type { Task } from "../model/types";
import { openCodeGraph } from "../code-review-graph/graph-db";
import { makeGraphDb } from "../code-review-graph/testing/make-graph-db";
import { gitCommitAll, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import type { Candidate } from "./candidates";
import { duplicateCandidates } from "./duplicates";
import { fileHashes, filterBySymbol, symbolLookup, symbolNames, type SymbolLookup } from "./symbol-filter";
import type { CodeGraph } from "../code-review-graph/graph-db";
import { diffsSince, type DiffSince } from "./repo-facts";
import { reviewMark } from "./reviewed-task";

const hashesOf = (repo: string) =>
  fileHashes(repo, (path, error) => {
    throw new Error(`unexpected unreadable source ${path}`, { cause: error });
  });

const SYMBOLS = [
  { name: "uploadFile", kind: "Function", from: 1, to: 3 },
  { name: "retry", kind: "Function", from: 5, to: 7 },
];

function body(uploadMark: string, retryMark: string): string {
  return [`export function uploadFile() {`, `  return "${uploadMark}";`, "}", "", "export function retry() {", `  return "${retryMark}";`, "}", ""].join("\n");
}

async function repoWithChange({ inSymbol }: { inSymbol: boolean }): Promise<string> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/upload.ts": body("v1", "v1") });
  gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
  await writeFile(join(repo, "src/upload.ts"), inSymbol ? body("v2", "v1") : body("v1", "v2"));
  gitCommitAll(repo, "Правка", "2026-09-12T10:00:00+03:00");
  await indexUpload(repo);
  return repo;
}

async function indexUpload(repo: string): Promise<void> {
  const hash = createHash("sha256")
    .update(await readFile(join(repo, "src/upload.ts")))
    .digest("hex");
  await makeGraphDb(repo, [{ path: "src/upload.ts", hash, symbols: SYMBOLS }]);
}

const declaredSources = (tasks: readonly Task[]) => new Map(tasks.map((item) => [item.id, item.source ?? null]));
const context = (item: Task, since: DiffSince, symbolAt: SymbolLookup) => ({
  tasksById: new Map([[item.id, item]]),
  located: declaredSources([item]),
  diffOf: (task: Task, path: string) => since(path, new Date(reviewMark(task))),
  symbolAt,
});
const task = makeTask({ id: "SPA-1", source: "src/upload.ts:2", created: "2026-09-11T10:00:00+03:00" });
const candidate: Candidate = { kind: "source-changed", task: { id: "SPA-1", title: task.title }, path: "src/upload.ts", commits: [], uncommitted: false, method: "file" };

describe("filterBySymbol", () => {
  it("правка в другом символе того же файла убирает кандидата и называет символ, который его отсеял", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    const graph = openCodeGraph(repo);

    expect(await filterBySymbol(candidate, context(task, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ filtered: { task: "SPA-1", symbol: "uploadFile" } });
    graph?.close();
  });

  it("правка внутри символа задачи оставляет кандидата и помечает его", async () => {
    const repo = await repoWithChange({ inSymbol: true });
    const graph = openCodeGraph(repo);

    expect(await filterBySymbol(candidate, context(task, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ kept: { ...candidate, method: "symbol" } });
    graph?.close();
  });

  it.each([
    {
      case: "файла не было в коммите, от которого считается правка,",
      committed: {},
      afterCommit: async (repo: string) => {
        await writeFiles(repo, { "src/upload.ts": body("v1", "v1") });
        gitCommitAll(repo, "Загрузка", "2026-09-12T10:00:00+03:00");
      },
    },
    { case: "файл не отслеживается git", committed: {}, afterCommit: (repo: string) => writeFiles(repo, { "src/upload.ts": body("v1", "v1") }) },
    {
      case: "файл убран из индекса, но лежит на диске",
      committed: { "src/upload.ts": body("v1", "v1") },
      afterCommit: (repo: string) => {
        execFileSync("git", ["rm", "-q", "--cached", "src/upload.ts"], { cwd: repo });
      },
    },
  ])("$case — кандидат остаётся: что менялось внутри, неизвестно", async ({ committed, afterCommit }) => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "README.md": "spa\n", ...committed });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await afterCommit(repo);
    await indexUpload(repo);
    const graph = openCodeGraph(repo);

    const retryTask = { ...task, source: "src/upload.ts:6" };

    expect(await filterBySymbol(candidate, context(retryTask, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ kept: candidate });
    graph?.close();
  });

  it("без графа кандидат остаётся в том же сценарии", async () => {
    const repo = await repoWithChange({ inSymbol: false });

    expect(await filterBySymbol(candidate, context(task, diffsSince(repo), symbolLookup(null, hashesOf(repo))))).toEqual({ kept: candidate });
  });

  it("файл изменился после сборки графа — кандидат остаётся", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    const graph = openCodeGraph(repo);
    await writeFile(join(repo, "src/upload.ts"), body("v3", "v3"));

    expect(await filterBySymbol(candidate, context(task, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ kept: candidate });
    graph?.close();
  });

  it("правка внутри объявленного диапазона source, но в соседнем символе, кандидата оставляет", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    const graph = openCodeGraph(repo);
    const spanning = makeTask({ id: "SPA-9", source: "src/upload.ts:2-6", created: "2026-09-11T10:00:00+03:00" });
    const spanningCandidate: Candidate = { kind: "source-changed", task: { id: "SPA-9", title: spanning.title }, path: "src/upload.ts", commits: [], uncommitted: false, method: "file" };

    expect(await filterBySymbol(spanningCandidate, context(spanning, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ kept: { ...spanningCandidate, method: "symbol" } });
    graph?.close();
  });

  it("путь репозитория с хвостовым слешем не выключает фильтр", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    const graph = openCodeGraph(`${repo}/`);

    expect(await filterBySymbol(candidate, context(task, diffsSince(`${repo}/`), symbolLookup(graph, hashesOf(`${repo}/`))))).toEqual({ filtered: { task: "SPA-1", symbol: "uploadFile" } });
    graph?.close();
  });

  it("кандидатов других видов не трогает", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    const graph = openCodeGraph(repo);
    const missing: Candidate = { kind: "source-missing", task: { id: "SPA-2", title: "Задача SPA-2" }, path: "src/gone.ts" };

    expect(await filterBySymbol(missing, context(task, diffsSince(repo), symbolLookup(graph, hashesOf(repo))))).toEqual({ kept: missing });
    graph?.close();
  });
});

describe("symbolNames", () => {
  it("символ каждой задачи спрашивается у графа один раз, а не на каждую пару", async () => {
    const repo = await repoWithChange({ inSymbol: false });
    let asked = 0;
    const counting: CodeGraph = {
      fileState: () => "fresh",
      symbolAt: () => {
        asked++;
        return { qualifiedName: "src/upload.ts::uploadFile", kind: "Function", from: 1, to: 3 };
      },
      close: () => undefined,
    };
    const tasks = ["SPA-1", "SPA-2", "SPA-3"].map((id, index) => makeTask({ id, title: "Загрузка обрывается на последнем шаге", source: `src/upload.ts:${index + 1}` }));

    const duplicates = duplicateCandidates(tasks, symbolNames(symbolLookup(counting, hashesOf(repo)), declaredSources(tasks)));

    expect(duplicates).toHaveLength(3);
    expect(asked).toBe(3);
  });

  it("строки тела класса вне его методов — не один символ: класс слишком широк", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const text = ["class Upload {", "  size = 0;", "  retries = 3;", "  send() {", "    return 1;", "  }", "}", ""].join("\n");
    await writeFiles(repo, { "src/upload.ts": text });
    await makeGraphDb(repo, [
      {
        path: "src/upload.ts",
        hash: createHash("sha256").update(text).digest("hex"),
        symbols: [
          { name: "Upload", kind: "Class", from: 1, to: 7 },
          { name: "send", owner: "Upload", kind: "Function", from: 4, to: 6 },
        ],
      },
    ]);
    const graph = openCodeGraph(repo);
    const tasks = [
      makeTask({ id: "SPA-1", title: "Размер загрузки не сбрасывается между попытками", source: "src/upload.ts:2" }),
      makeTask({ id: "SPA-2", title: "Размер загрузки остаётся от прошлой попытки", source: "src/upload.ts:3" }),
    ];

    expect(duplicateCandidates(tasks, symbolNames(symbolLookup(graph, hashesOf(repo)), declaredSources(tasks)))).toMatchObject([{ match: "title" }]);
    graph?.close();
  });

  it("одноимённые методы разных классов одного файла — разные символы", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const text = ["class A {", "  render() {", "    return 1;", "  }", "}", "class B {", "  render() {", "    return 2;", "  }", "}", ""].join("\n");
    await writeFiles(repo, { "src/view.ts": text });
    const hash = createHash("sha256").update(text).digest("hex");
    await makeGraphDb(repo, [
      {
        path: "src/view.ts",
        hash,
        symbols: [
          { name: "render", owner: "A", kind: "Function", from: 2, to: 4 },
          { name: "render", owner: "B", kind: "Function", from: 7, to: 9 },
        ],
      },
    ]);
    const graph = openCodeGraph(repo);
    const tasks = [
      makeTask({ id: "SPA-1", title: "Отрисовка списка теряет выделенную строку", source: "src/view.ts:3" }),
      makeTask({ id: "SPA-2", title: "Отрисовка списка сбрасывает выделенную строку", source: "src/view.ts:8" }),
    ];

    expect(duplicateCandidates(tasks, symbolNames(symbolLookup(graph, hashesOf(repo)), declaredSources(tasks)))).toMatchObject([{ match: "title" }]);
    graph?.close();
  });
});
