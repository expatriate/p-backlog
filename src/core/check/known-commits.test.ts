import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { literalPathspecs } from "../git/run";
import { countingGit } from "../git/testing/counting-git";
import type { TaskOrigin } from "../journal/events";
import { makeTask } from "../model/testing/make-task";
import type { Task } from "../model/types";
import { gitCheckout, gitCommitAll, gitMergeNoFastForward, gitMergeSquash, gitRebase, gitRebaseMerge, gitShortHead, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { anchorOf } from "./anchor";
import { commitsKnownAtMark } from "./known-commits";
import { anchorStates, codeReview } from "./candidates";
import { commitsCarryingContent } from "./landed-content";
import { collectRepoFacts, FACTS_HISTORY_OPTIONS } from "./repo-facts";
import { NO_MARK_COMMITS, type MarkCommits } from "./reviewed-task";
import { taskBases } from "./task-base";
import { fileOf, twinBlocks } from "./testing/source-files";

const CREATED = "2026-09-11T10:00:00+03:00";
const LINES = Array.from({ length: 40 }, (_, index) => `export const value${index + 1} = ${index + 1};`);

const withValues = (lines: readonly string[], values: Record<number, number>) => lines.map((line, index) => (values[index + 1] === undefined ? line : `export const value${index + 1} = ${values[index + 1]};`));

type MarkKind = "created" | "verified";

const MARKED_TASK: Record<MarkKind, Partial<Task>> = { created: { created: CREATED }, verified: { created: "2026-09-01T10:00:00+03:00", verified: CREATED } };

function marksAt(kind: MarkKind, origin: TaskOrigin): MarkCommits {
  return kind === "created" ? { ...NO_MARK_COMMITS, origins: new Map([["SPA-1", origin]]) } : { ...NO_MARK_COMMITS, verifications: new Map([["SPA-1", { at: CREATED, commit: origin.commit }]]) };
}

async function changedCommitSubjects(repo: string, origin: TaskOrigin, source = "src/a.ts", mark: MarkKind = "created"): Promise<string[]> {
  const tasks = [makeTask({ id: "SPA-1", ...MARKED_TASK[mark], source })];
  const facts = await collectRepoFacts(repo, new Map([[source, Date.parse(CREATED)]]));
  const anchors = anchorStates(tasks, facts);
  const known = await commitsKnownAtMark({ repo, tasks, facts, anchors, bases: taskBases(repo, marksAt(mark, origin)) });
  return codeReview(tasks, { facts, late: new Map(), knownCommits: known }, anchors).flatMap(({ candidate }) => (candidate?.kind === "source-changed" ? candidate.commits.map((commit) => commit.subject) : []));
}

async function featureEditingA(): Promise<{ repo: string; origin: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/a.ts": "a1\n", "src/b.ts": "b1\n" });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/a.ts": "a2\n" });
  gitCommitAll(repo, "Фича правит a", "2026-09-10T10:00:00+03:00");
  const origin = { branch: "feat", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  return { repo, origin };
}

async function featurePickedIntoRelease(): Promise<{ repo: string; origin: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/a.ts": fileOf(LINES) });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { 10: 1000 })) });
  gitCommitAll(repo, "Фича правит value10", "2026-09-10T10:00:00+03:00");
  await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { 10: 1000, 30: 3000 })) });
  gitCommitAll(repo, "Фича правит value30", "2026-09-10T11:00:00+03:00");
  const origin = { branch: "feat", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  gitCheckout(repo, "release", { create: true });
  gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");
  gitCheckout(repo, "master");
  return { repo, origin };
}

describe("коммиты, уже известные задаче при создании", () => {
  it("git спрашивается только о задачах без якоря: один раз на слияние, коммит создания и путь и один раз о копиях коммита создания по пути", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const text = fileOf(LINES);
    await writeFiles(repo, { "src/a.ts": text });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFile(join(repo, "src/a.ts"), fileOf(withValues(LINES, { 36: 3600 })));
    gitCommitAll(repo, "Фича правит value36", "2026-09-10T12:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    const merges = [12, 13, 14];
    let lines = [...LINES];
    for (const day of merges) {
      gitCheckout(repo, `f${day}`, { create: true });
      lines = withValues(lines, { [day + 11]: day * 100 });
      await writeFile(join(repo, "src/a.ts"), fileOf(lines));
      gitCommitAll(repo, `Ветка ${day}`, `2026-09-${day}T10:00:00+03:00`);
      gitCheckout(repo, "master");
      gitMergeNoFastForward(repo, `f${day}`, `2026-09-${day}T12:00:00+03:00`);
    }
    const anchored = (id: string, line: number) => makeTask({ id, created: CREATED, source: `src/a.ts:${line}`, anchor: anchorOf(text, `src/a.ts:${line}`) ?? undefined });
    const tasks = [anchored("SPA-1", 2), anchored("SPA-2", 5), makeTask({ id: "SPA-3", created: CREATED, source: "src/a.ts" }), makeTask({ id: "SPA-4", created: CREATED, source: "src/a.ts" })];
    const facts = await collectRepoFacts(repo, new Map([["src/a.ts", Date.parse(CREATED)]]));
    const copiesQuestion = countingGit();
    await commitsCarryingContent(repo, copiesQuestion.git, FACTS_HISTORY_OPTIONS)(origin.commit, literalPathspecs(["src/a.ts"]));
    const counting = countingGit();

    const known = await commitsKnownAtMark({
      repo,
      tasks,
      facts,
      anchors: anchorStates(tasks, facts),
      bases: taskBases(repo, { ...NO_MARK_COMMITS, origins: new Map(tasks.map((task) => [task.id, origin])) }),
      git: counting.outcome,
    });

    expect(counting.processes()).toBe(merges.length + copiesQuestion.processes());
    expect(known.size).toBe(0);
  });

  it("правка ветки, отменённая ещё до создания задачи, а после слияния ветки повторённая в основной ветке, делает задачу кандидатом", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": fileOf(LINES) });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    const withFoo = [...LINES.slice(0, 3), "export const foo = 0;", ...LINES.slice(3)];
    await writeFiles(repo, { "src/a.ts": fileOf(withFoo) });
    gitCommitAll(repo, "Фича добавляет foo", "2026-09-10T10:00:00+03:00");
    const edited = LINES.map((line, index) => (index === 20 ? "export const value21 = 2100;" : line));
    await writeFiles(repo, { "src/a.ts": fileOf(edited) });
    gitCommitAll(repo, "Фича убирает foo и правит value21", "2026-09-10T12:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": fileOf([...edited.slice(0, 3), "export const foo = 0;", ...edited.slice(3)]) });
    gitCommitAll(repo, "Вернуть foo в основной ветке", "2026-09-13T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual(["Вернуть foo в основной ветке"]);
  });

  it("основная ветка сделала ту же правку, что и ветка задачи, но во втором из двух одинаковых блоков файла — после squash-слияния ветки кандидатом задачу делает эта правка, а не squash-коммит", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": twinBlocks("a + b", "a + b") });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/a.ts": twinBlocks("a * b", "a + b") });
    gitCommitAll(repo, "Фича правит первый блок", "2026-09-10T10:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/a.ts": twinBlocks("a + b", "a * b") });
    gitCommitAll(repo, "Основная ветка так же правит второй блок", "2026-09-12T10:00:00+03:00");
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-13T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual(["Основная ветка так же правит второй блок"]);
  });

  it.each(["created", "verified"] as const)("ветку задачи перебазировали на основную и влили merge-коммитом — ни копия её коммита, ни merge-коммит не делают задачу кандидатом: отметка %s", async (mark) => {
    const { repo, origin } = await featureEditingA();
    await writeFiles(repo, { "src/b.ts": "b2\n" });
    gitCommitAll(repo, "Основная ветка правит b", "2026-09-10T12:00:00+03:00");
    gitCheckout(repo, "feat");
    gitRebase(repo, "master", "2026-09-12T09:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin, "src/a.ts", mark)).toEqual([]);
  });

  it("задача заведена на detached HEAD, в origin нет ветки — squash-коммит, несущий её коммит создания, не делает её кандидатом", async () => {
    const { repo, origin } = await featureEditingA();
    await writeFiles(repo, { "src/b.ts": "b2\n" });
    gitCommitAll(repo, "Основная ветка правит b", "2026-09-10T12:00:00+03:00");
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, { commit: origin.commit })).toEqual([]);
  });

  it("коммит ветки задачи взяли cherry-pick в релизную ветку, основную ветку слили со своей веткой и с релизной — копия из релизной ветки не делает задачу кандидатом, хотя слияние с основной её отбросило из упрощённой истории файла", async () => {
    const { repo, origin } = await featureEditingA();
    gitCheckout(repo, "release", { create: true });
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-13T10:00:00+03:00");
    gitMergeNoFastForward(repo, "release", "2026-09-14T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
  });

  it("ветку задачи, дважды менявшую бинарный файл, перебазировали на основную — копии её коммитов не делают задачу кандидатом", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "assets/logo.png": "\0логотип", "src/b.ts": "b1\n" });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "assets/logo.png": "\0черновик логотипа" });
    gitCommitAll(repo, "Фича меняет логотип", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "assets/logo.png": "\0новый логотип" });
    gitCommitAll(repo, "Фича доводит логотип", "2026-09-10T11:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/b.ts": "b2\n" });
    gitCommitAll(repo, "Основная ветка правит b", "2026-09-10T12:00:00+03:00");
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin, "assets/logo.png")).toEqual([]);
  });

  it("коммиты ветки задачи сначала взяли cherry-pick в релизную ветку, потом основная ветка сама повторила первую правку и слилась с релизной — кандидатом задачу делает повтор, а не слияние", async () => {
    const { repo, origin } = await featurePickedIntoRelease();
    await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { 38: 3800 })) });
    gitCommitAll(repo, "Основная ветка правит value38", "2026-09-10T12:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { 10: 1000, 38: 3800 })) });
    gitCommitAll(repo, "Основная ветка повторяет правку value10", "2026-09-13T10:00:00+03:00");
    gitMergeNoFastForward(repo, "release", "2026-09-14T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual(["Основная ветка повторяет правку value10"]);
  });

  it("коммит создания задачи взяли cherry-pick в основную ветку, а потом влили merge-коммитом саму ветку, ушедшую дальше другим файлом, — копия не делает задачу кандидатом", async () => {
    const { repo, origin } = await featureEditingA();
    gitCheckout(repo, "feat");
    await writeFiles(repo, { "src/c.ts": "c1\n" });
    gitCommitAll(repo, "Фича добавляет c", "2026-09-11T12:00:00+03:00");
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/b.ts": "b2\n" });
    gitCommitAll(repo, "Основная ветка правит b", "2026-09-10T12:00:00+03:00");
    gitRebaseMerge(repo, "feat~1", "2026-09-12T10:00:00+03:00");
    gitMergeNoFastForward(repo, "feat", "2026-09-13T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
  });

  it("оба коммита ветки задачи взяли cherry-pick в релизную ветку, основную ветку слили со своей веткой и с релизной — копии из релизной ветки не делают задачу кандидатом, хотя слияние с основной отбросило их из упрощённой истории файла", async () => {
    const { repo, origin } = await featurePickedIntoRelease();
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-13T10:00:00+03:00");
    gitMergeNoFastForward(repo, "release", "2026-09-14T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
  });

  it.each([
    { distance: "через одну", line: 12 },
    { distance: "в пяти строках", line: 15 },
  ])("коммит ветки задачи взяли cherry-pick в основную ветку, правившую строку $distance от него, — копия не делает задачу кандидатом при любом diff.context пользователя", async ({ line }) => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": fileOf(LINES) });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { 10: 1000 })) });
    gitCommitAll(repo, "Фича правит value10", "2026-09-10T10:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/a.ts": fileOf(withValues(LINES, { [line]: line * 100 })) });
    gitCommitAll(repo, `Основная ветка правит value${line}`, "2026-09-10T12:00:00+03:00");
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
    for (const context of ["0", "10"]) {
      execFileSync("git", ["config", "diff.context", context], { cwd: repo });
      expect(await changedCommitSubjects(repo, origin)).toEqual([]);
    }
  });

  const withExtraAfter10 = (lines: readonly string[]) => [...lines.slice(0, 10), "export const extra = 0;", ...lines.slice(10)];

  it.each([
    { change: "правку value10", neighbour: 11, apply: (lines: readonly string[]) => withValues(lines, { 10: 1000 }) },
    { change: "вставку после value10", neighbour: 12, apply: withExtraAfter10 },
  ])("основная ветка правила value$neighbour и вручную перенесла $change из ветки задачи — копия не делает задачу кандидатом", async ({ neighbour, apply }) => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": fileOf(LINES) });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/a.ts": fileOf(apply(LINES)) });
    gitCommitAll(repo, "Фича", "2026-09-10T10:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    const masterLines = withValues(LINES, { [neighbour]: neighbour * 100 });
    await writeFiles(repo, { "src/a.ts": fileOf(masterLines) });
    gitCommitAll(repo, `Основная ветка правит value${neighbour}`, "2026-09-10T12:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": fileOf(apply(masterLines)) });
    gitCommitAll(repo, "Перенесена правка фичи", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
  });

  it("в репозитории с diff.algorithm=histogram коммит ветки задачи взяли cherry-pick в основную ветку, которая уже добавила такую же строку в конце файла, — копия не делает задачу кандидатом", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    execFileSync("git", ["config", "diff.algorithm", "histogram"], { cwd: repo });
    const linesSteeringHistogram = ["done();", "", "", "{", "{", "}", "}", "done();"];
    const base = ["  start();", "}", ...linesSteeringHistogram];
    await writeFiles(repo, { "src/a.ts": fileOf(base) });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/a.ts": fileOf(["stop();", "}", "  start();", "} // started", ...linesSteeringHistogram]) });
    gitCommitAll(repo, "Фича оборачивает start", "2026-09-10T10:00:00+03:00");
    const origin = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/a.ts": fileOf([...base, "stop();"]) });
    gitCommitAll(repo, "Основная ветка добавляет stop", "2026-09-10T12:00:00+03:00");
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await changedCommitSubjects(repo, origin)).toEqual([]);
  });
});
