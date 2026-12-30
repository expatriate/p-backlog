import { describe, expect, it } from "vitest";
import { runGitOutcome, type GitOutcomeRunner } from "../git/run";
import { gitFailing } from "../git/testing/failing-git";
import type { TaskOrigin } from "../journal/events";
import { makeTask } from "../model/testing/make-task";
import { gitCheckout, gitCommitAll, gitMergeFastForward, gitMergeSquash, gitRebaseMerge, gitShortHead, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { awaitingMerge } from "./awaiting-merge";
import { NO_MARK_COMMITS } from "./reviewed-task";
import { fileOf, twinBlocks } from "./testing/source-files";

const LINES = Array.from({ length: 40 }, (_, index) => `строка ${index + 1}`);

const withLines = (replaced: Record<number, string>) => fileOf(LINES.map((line, index) => replaced[index + 1] ?? line));

async function featureOfTwoCommits(): Promise<{ repo: string; feat: TaskOrigin; next: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/a.ts": "a1\n", "src/b.ts": "b1\n", "src/c.ts": "c1\n" });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "next", { create: true });
  await writeFiles(repo, { "src/c.ts": "c2\n" });
  gitCommitAll(repo, "Ещё не слитая правка c", "2026-09-10T09:00:00+03:00");
  const next = { branch: "next", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/a.ts": "a2\n" });
  gitCommitAll(repo, "Фича правит a", "2026-09-10T10:00:00+03:00");
  const feat = { branch: "feat", commit: gitShortHead(repo) };
  await writeFiles(repo, { "src/b.ts": "b2\n" });
  gitCommitAll(repo, "Фича правит b", "2026-09-11T10:00:00+03:00");
  gitCheckout(repo, "master");
  return { repo, feat, next };
}

async function featureEditingOneFileTwiceWhileMainEditsItsEnd(): Promise<{ repo: string; feat: TaskOrigin; next: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/long.ts": withLines({}), "src/c.ts": "c1\n" });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "next", { create: true });
  await writeFiles(repo, { "src/c.ts": "c2\n" });
  gitCommitAll(repo, "Ещё не слитая правка c", "2026-09-10T09:00:00+03:00");
  const next = { branch: "next", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/long.ts": withLines({ 1: "первая" }) });
  gitCommitAll(repo, "Фича правит начало файла", "2026-09-10T10:00:00+03:00");
  const feat = { branch: "feat", commit: gitShortHead(repo) };
  await writeFiles(repo, { "src/long.ts": withLines({ 1: "первая", 5: "пятая" }) });
  gitCommitAll(repo, "Фича снова правит начало файла", "2026-09-11T10:00:00+03:00");
  gitCheckout(repo, "master");
  await writeFiles(repo, { "src/long.ts": withLines({ 40: "последняя" }) });
  gitCommitAll(repo, "Основная ветка правит конец того же файла", "2026-09-11T12:00:00+03:00");
  return { repo, feat, next };
}

async function featureEditingFirstOfTwinBlocksWhileMainEditsSecond(lineEnd: string): Promise<{ repo: string; feat: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  const twins = (first: string, second: string) => twinBlocks(first, second, lineEnd);
  await writeFiles(repo, { ".gitattributes": "* -text\n", "src/twins.ts": twins("a + b", "a + b") });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/twins.ts": twins("a * b", "a + b") });
  gitCommitAll(repo, "Фича правит первый блок", "2026-09-10T10:00:00+03:00");
  const feat = { branch: "feat", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  await writeFiles(repo, { "src/twins.ts": twins("a + b", "a * b") });
  gitCommitAll(repo, "Основная ветка так же правит второй блок", "2026-09-11T10:00:00+03:00");
  return { repo, feat };
}

async function featureSquashedAfterMainEdit({ start, feature, main }: { start: string; feature: string; main: string }): Promise<{ repo: string; feat: TaskOrigin }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/long.ts": start });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "feat", { create: true });
  await writeFiles(repo, { "src/long.ts": feature });
  gitCommitAll(repo, "Фича правит файл", "2026-09-10T10:00:00+03:00");
  const feat = { branch: "feat", commit: gitShortHead(repo) };
  gitCheckout(repo, "master");
  await writeFiles(repo, { "src/long.ts": main });
  gitCommitAll(repo, "Основная ветка тем временем правит тот же файл", "2026-09-11T12:00:00+03:00");
  gitMergeSquash(repo, "feat");
  gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");
  return { repo, feat };
}

const FUNCTION_A = "function a() {\n  return 1;\n}\n";

const functionB = (returned: string) => `function b() {\n  const x = 1;\n  return ${returned};\n}\n`;

const mergeWait = (repo: string, origins: Record<string, TaskOrigin>, git: GitOutcomeRunner) =>
  awaitingMerge({ repo, tasks: Object.keys(origins).map((id) => makeTask({ id })), marks: { ...NO_MARK_COMMITS, origins: new Map(Object.entries(origins)) }, git });

const awaiting = async (repo: string, origins: Record<string, TaskOrigin>, git = runGitOutcome) => (await mergeWait(repo, origins, git)).pending;

const gitWithBlobIdsMaskedForPatchId: GitOutcomeRunner = (repo, args, input) => runGitOutcome(repo, args, args[0] === "patch-id" ? input?.replace(/^index [0-9a-f]+\.\.[0-9a-f]+/gm, "index 0..0") : input);

it("после подтверждения на другой ветке ждёт её слияния, даже если исходная уже в master", async () => {
  const { repo, next, feat } = await featureOfTwoCommits();
  gitMergeFastForward(repo, "feat", "2026-09-11T13:00:00+03:00");
  const verified = "2026-09-11T12:00:00+03:00";
  const task = makeTask({ id: "SPA-1", created: "2026-09-10T10:00:00+03:00", verified });
  const marks = { ...NO_MARK_COMMITS, origins: new Map([[task.id, feat]]), verifications: new Map([[task.id, { ...next, at: verified }]]) };
  expect((await awaitingMerge({ repo, tasks: [task], marks })).pending).toEqual(new Set([task.id]));
});

it("подтверждение из старого журнала на коммите создания сохраняет ожидание ветки", async () => {
  const { repo, next } = await featureOfTwoCommits();
  const verified = "2026-09-11T12:00:00+03:00";
  const task = makeTask({ id: "SPA-1", created: "2026-09-10T10:00:00+03:00", verified });
  const marks = { ...NO_MARK_COMMITS, origins: new Map([[task.id, next]]), verifications: new Map([[task.id, { commit: next.commit, at: verified }]]) };
  expect((await awaitingMerge({ repo, tasks: [task], marks })).pending).toEqual(new Set([task.id]));
});

describe("awaitingMerge", () => {
  it("ветка влита squash-слиянием и жива локально — задача с неё не ждёт слияния и после правки её строк в основной ветке", async () => {
    const { repo, feat, next } = await featureOfTwoCommits();
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": "a3\n" });
    gitCommitAll(repo, "Правка a после слияния", "2026-09-13T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat, "SPA-2": next })).toEqual(new Set(["SPA-2"]));
  });

  it("ветка влита rebase-слиянием и жива локально — задача с неё не ждёт слияния", async () => {
    const { repo, feat, next } = await featureOfTwoCommits();
    await writeFiles(repo, { "src/c.ts": "c0\n" });
    gitCommitAll(repo, "Основная ветка правит c", "2026-09-11T12:00:00+03:00");
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat, "SPA-2": next })).toEqual(new Set(["SPA-2"]));
  });

  it("ветка правила файл двумя коммитами, основная ветка тем временем правила его конец, ветку влили squash-слиянием — задача не ждёт слияния", async () => {
    const { repo, feat, next } = await featureEditingOneFileTwiceWhileMainEditsItsEnd();
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat, "SPA-2": next })).toEqual(new Set(["SPA-2"]));
  });

  it("ветка правила файл двумя коммитами, основная ветка тем временем правила его конец, ветку влили rebase-слиянием — задача не ждёт слияния", async () => {
    const { repo, feat, next } = await featureEditingOneFileTwiceWhileMainEditsItsEnd();
    gitRebaseMerge(repo, "feat", "2026-09-12T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat, "SPA-2": next })).toEqual(new Set(["SPA-2"]));
  });

  it.each([
    { change: "добавила строки в начало файла", start: withLines({}), feature: withLines({ 35: "тридцать пятая" }), main: `новая первая\nновая вторая\n${withLines({})}` },
    {
      change: "добавила функцию прямо над той, что правит ветка",
      start: `${FUNCTION_A}\n${functionB("x")}`,
      feature: `${FUNCTION_A}\n${functionB("x + 1")}`,
      main: `${FUNCTION_A}\nfunction c() {\n  return 3;\n}\n\n${functionB("x")}`,
    },
    {
      change: "удалила строку между двумя правками ветки",
      start: withLines({}),
      feature: withLines({ 10: "десятая", 18: "восемнадцатая" }),
      main: fileOf(LINES.filter((line) => line !== "строка 14")),
    },
  ])("основная ветка тем временем $change, ветку влили squash-слиянием — задача не ждёт слияния", async (versions) => {
    const { repo, feat } = await featureSquashedAfterMainEdit(versions);

    expect(await awaiting(repo, { "SPA-1": feat })).toEqual(new Set());
  });

  it.each([
    { endings: "LF", lineEnd: "\n" },
    { endings: "CRLF", lineEnd: "\r\n" },
  ])("основная ветка сделала ту же правку, что и ветка, но во втором из двух одинаковых блоков файла со строками $endings — задача ждёт слияния", async ({ lineEnd }) => {
    const { repo, feat } = await featureEditingFirstOfTwinBlocksWhileMainEditsSecond(lineEnd);

    expect(await awaiting(repo, { "SPA-1": feat })).toEqual(new Set(["SPA-1"]));
  });

  it("основная ветка переписала код вокруг места вставки ветки и вставила ту же строку на том же номере — это не копия, задача ждёт слияния", async () => {
    const rewritten = { 9: "переписана 9", 10: "переписана 10", 11: "переписана 11", 12: "переписана 12" };
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/long.ts": withLines({}) });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/long.ts": withLines({ 10: "строка 10\nвставка" }) });
    gitCommitAll(repo, "Фича вставляет строку", "2026-09-10T10:00:00+03:00");
    const feat = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/long.ts": withLines(rewritten) });
    gitCommitAll(repo, "Основная ветка переписывает код", "2026-09-11T10:00:00+03:00");
    await writeFiles(repo, { "src/long.ts": withLines({ ...rewritten, 10: "переписана 10\nвставка" }) });
    gitCommitAll(repo, "Основная ветка вставляет ту же строку", "2026-09-11T11:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat })).toEqual(new Set(["SPA-1"]));
  });

  it("основная ветка сделала ту же правку, что и ветка, на том же месте, но с другим отступом — задача ждёт слияния", async () => {
    const loop = (logged: string) => `def total(items):\n    result = 0\n    for item in items:\n        result += item\n${logged}    return result\n`;
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/total.py": loop("") });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "src/total.py": loop("        log(item)\n") });
    gitCommitAll(repo, "Фича пишет в журнал каждый элемент", "2026-09-10T10:00:00+03:00");
    const feat = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/total.py": loop("    log(item)\n") });
    gitCommitAll(repo, "Основная ветка пишет в журнал последний элемент", "2026-09-11T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat })).toEqual(new Set(["SPA-1"]));
  });

  it("на git до 2.39, чей patch-id не видит содержимого бинарных правок, основная ветка по-своему изменила тот же бинарный файл, что и ветка, — задача ждёт слияния", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "assets/logo.png": "\0логотип" });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "feat", { create: true });
    await writeFiles(repo, { "assets/logo.png": "\0логотип фичи" });
    gitCommitAll(repo, "Фича меняет логотип", "2026-09-10T10:00:00+03:00");
    const feat = { branch: "feat", commit: gitShortHead(repo) };
    gitCheckout(repo, "master");
    await writeFiles(repo, { "assets/logo.png": "\0логотип основной ветки" });
    gitCommitAll(repo, "Основная ветка меняет логотип по-своему", "2026-09-11T10:00:00+03:00");

    expect(await awaiting(repo, { "SPA-1": feat }, gitWithBlobIdsMaskedForPatchId)).toEqual(new Set(["SPA-1"]));
  });

  it.each(["diff-tree", "log", "patch-id"])("%s падает при сравнении невлитой ветки с основной — задача не ждёт слияния, а ветка названа неизвестной", async (command) => {
    const { repo, feat } = await featureOfTwoCommits();

    expect(
      await mergeWait(
        repo,
        { "SPA-1": feat },
        gitFailing((args) => args[0] === command),
      ),
    ).toEqual({ pending: new Set(), unknownBranches: ["feat"] });
  });

  it("один файл ветки не удалось сравнить, другой точно не влит — задача ждёт слияния", async () => {
    const { repo, feat } = await featureOfTwoCommits();
    const patchIdOfA = gitFailing((args, input) => args[0] === "patch-id" && input?.includes("a/src/a.ts") === true);

    expect(await mergeWait(repo, { "SPA-1": feat }, patchIdOfA)).toEqual({ pending: new Set(["SPA-1"]), unknownBranches: [] });
  });

  it("сдвиги строк между слитой копией и правкой ветки не прочитались — ветка неизвестна, а не «не влита»", async () => {
    const { repo, feat } = await featureEditingOneFileTwiceWhileMainEditsItsEnd();
    gitMergeSquash(repo, "feat");
    gitCommitAll(repo, "Слить feat одним коммитом", "2026-09-12T10:00:00+03:00");

    expect(
      await mergeWait(
        repo,
        { "SPA-1": feat },
        gitFailing((args) => args[0] === "cat-file"),
      ),
    ).toEqual({ pending: new Set(), unknownBranches: ["feat"] });
  });

  it("git не ответил, предок ли HEAD коммит создания, хотя коммит есть, — ветка названа неизвестной, а не молча «не ждёт слияния»", async () => {
    const { repo, feat } = await featureOfTwoCommits();

    expect(
      await mergeWait(
        repo,
        { "SPA-1": feat },
        gitFailing((args) => args[0] === "merge-base"),
      ),
    ).toEqual({ pending: new Set(), unknownBranches: ["feat"] });
  });

  it("коммита создания нет в репозитории — задача не ждёт слияния вечно, хотя её ветка жива и не влита", async () => {
    const { repo, next } = await featureOfTwoCommits();

    expect(await mergeWait(repo, { "SPA-1": { branch: "next", commit: "1".repeat(40) }, "SPA-2": next }, runGitOutcome)).toEqual({ pending: new Set(["SPA-2"]), unknownBranches: [] });
  });

  it("коммита создания нет, а git не ответил, полный ли клон, — ветка названа неизвестной, а не молча «не ждёт слияния»", async () => {
    const { repo } = await featureOfTwoCommits();

    expect(
      await mergeWait(
        repo,
        { "SPA-1": { branch: "next", commit: "1".repeat(40) } },
        gitFailing((args) => args.includes("--is-shallow-repository")),
      ),
    ).toEqual({ pending: new Set(), unknownBranches: ["next"] });
  });

  it("коммита создания нет, git не ответил, полный ли клон, а ветки задачи уже нет — задача не ждёт слияния без предупреждения", async () => {
    const { repo } = await featureOfTwoCommits();

    expect(
      await mergeWait(
        repo,
        { "SPA-1": { branch: "gone", commit: "1".repeat(40) } },
        gitFailing((args) => args.includes("--is-shallow-repository")),
      ),
    ).toEqual({ pending: new Set(), unknownBranches: [] });
  });
});
