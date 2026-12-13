import { expect, it } from "vitest";
import { createCodeCacheFile } from "../core/code/code-cache";
import { createCodeSource } from "../core/code/code-source";
import { countingGit } from "../core/git/testing/counting-git";
import { DEFAULT_PORT } from "../core/server-address";
import { gitCheckout, gitCommitAll, gitMergeSquash, gitShortHead, makeGitRepo, makeTempDir, projectFile, taskFile, writeFiles } from "../core/store/testing/temp-dirs";
import { serverMessages } from "./messages";
import { warmStats } from "./stats-warmup";
import { makeTestApp } from "./testing/test-app";

const REF_CHECK_BUDGET = 1;
const REPO_SCAN_BUDGET = 3;
const FIX_BATCH_BUDGET = 5;
const FIX_COUNT = 8;
const SQUASH_DATE = "2026-09-17T15:00:00+03:00";

async function squashedTasks(home: string) {
  const repo = await makeGitRepo(home, "spa");
  const files: Record<string, string> = { "spa/project.md": projectFile("SPA", [repo]) };
  await writeFiles(repo, { "src/a.ts": "init\n" });
  gitCommitAll(repo, "init", "2026-09-17T09:00:00+03:00");
  gitCheckout(repo, "fixes", { create: true });
  const titles = [];
  for (let i = 1; i <= FIX_COUNT; i++) {
    const title = `fix: case [${i}]`;
    await writeFiles(repo, { [`src/${i}.ts`]: "a\n" });
    gitCommitAll(repo, title, "2026-09-17T11:00:00+03:00");
    titles.push(`* ${title}`);
    const id = `SPA-${i}`;
    files[`spa/${id}.md`] = taskFile(id, {
      status: "done",
      closed: "2026-09-17T12:00:00+03:00",
      resolution: "fixed",
      reason: `Исправлено в ${gitShortHead(repo)}`,
    });
  }
  gitCheckout(repo, "master");
  gitMergeSquash(repo, "fixes");
  gitCommitAll(repo, `fixes (#1)\n\n${titles.join("\n")}`, SQUASH_DATE);
  return files;
}

it("прогрев объединяет поиск squash, повторное открытие Кода и Эффекта обходится без процессов Git", async () => {
  const home = await makeTempDir();
  const counter = countingGit();
  const store = createCodeCacheFile(home);
  const codeSource = createCodeSource({ home, git: counter.git, store });
  const backlog = await makeTestApp(await squashedTasks(home), { codeSource });
  const warnings: string[] = [];
  await warmStats(backlog.app, { port: DEFAULT_PORT, signal: backlog.changes.closed, warn: (line) => warnings.push(line), messages: serverMessages("ru") });

  expect(warnings).toEqual([]);
  await codeSource.drain();
  const fixes = Object.values((await store.read()).fixes);
  expect(fixes.map((fix) => fix.landedAt)).toEqual(Array<string>(FIX_COUNT).fill(SQUASH_DATE));
  expect(counter.processes()).toBeLessThanOrEqual(REF_CHECK_BUDGET + REPO_SCAN_BUDGET + FIX_BATCH_BUDGET);

  counter.reset();
  const [code, effect] = await Promise.all([backlog.request("/api/stats/code"), backlog.request("/api/stats/effect")]);
  expect(await code.json()).toMatchObject({ density: { projects: [{ lines: FIX_COUNT + 1 }] } });
  expect(await effect.json()).toMatchObject({ totals: { realLines: FIX_COUNT } });
  expect(counter.processes()).toBe(0);
}, 30000);

it("параллельные Код и Эффект отвечают до записи одного общего снимка", async () => {
  const home = await makeTempDir();
  const file = createCodeCacheFile(home);
  const gate: PromiseWithResolvers<void> = Promise.withResolvers();
  let writes = 0;
  const codeSource = createCodeSource({
    home,
    store: {
      read: file.read,
      write: async (snapshot) => {
        writes++;
        await gate.promise;
        await file.write(snapshot);
      },
    },
  });
  const backlog = await makeTestApp(await squashedTasks(home), { codeSource });
  const reports = Promise.all([backlog.request("/api/stats/code"), backlog.request("/api/stats/effect")]);
  try {
    const [code, effect] = await reports;
    expect(await code.json()).toMatchObject({ density: { projects: [{ lines: FIX_COUNT + 1 }] } });
    expect(await effect.json()).toMatchObject({ totals: { realLines: FIX_COUNT } });
  } finally {
    gate.resolve();
    await codeSource.drain();
  }
  const saved = await file.read();
  expect(Object.values(saved.fixes)).toHaveLength(FIX_COUNT);
  expect(Object.values(saved.repos)[0]?.units.length).toBeGreaterThan(0);
  expect(writes).toBe(1);
});
