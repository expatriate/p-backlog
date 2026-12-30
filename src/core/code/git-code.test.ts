import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitCheckout, gitCommitAll, gitHead, gitMergeNoFastForward, gitMergeSquash, gitShortHead, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { CHURN_DAYS } from "./code-window";
import { readRefs } from "./git-code";
import { readFixCommits } from "./git-fixes";
import { repoCodeOf, scanRepo, type CodeReportKind } from "./repo-scan";
import { runGit, type GitRunner } from "../git/run";
import { countingGit } from "../git/testing/counting-git";
import { DAY_MS } from "../model/dates";

const AGENT_MESSAGE = "fix: retry\n\nCo-authored-by: claude Sonnet 5 <noreply@anthropic.com>";

async function sampleRepo(): Promise<string> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/a.ts": "one\ntwo\n", "package-lock.json": "{\n}\n", "web/package-lock.json": "{\n}\n" });
  gitCommitAll(repo, "init", "2026-09-01T10:00:00+03:00");
  await writeFiles(repo, { "src/a.ts": "one\ntwo\nthree\n", "src/b.ts": "b\n" });
  gitCommitAll(repo, AGENT_MESSAGE, "2026-09-10T10:00:00+03:00");
  return repo;
}

const readCode = async (repo: string, since: Date, { git = runGit, kind = "code" }: { git?: GitRunner; kind?: CodeReportKind } = {}) => {
  const now = new Date(since.getTime() + CHURN_DAYS * DAY_MS);
  const scans = scanRepo(git, repo, { refs: await readRefs(git, repo), now, previous: undefined });
  const [scan] = await Promise.all([scans[kind], scans.snapshot]);
  return scan === null ? null : repoCodeOf(scan, now, kind);
};

const FIX_DATE = "2026-09-11T10:00:00+03:00";
const MERGE_DATE = "2026-09-15T10:00:00+03:00";

async function fixOnBranch(): Promise<{ repo: string; fix: string }> {
  const repo = await makeGitRepo(await makeTempDir(), "spa");
  await writeFiles(repo, { "src/a.ts": "one\n", "src/b.ts": "b\n" });
  gitCommitAll(repo, "init", "2026-09-01T10:00:00+03:00");
  gitCheckout(repo, "fix", { create: true });
  await writeFiles(repo, { "src/a.ts": "one\ntwo\n" });
  gitCommitAll(repo, "fix: таймаут загрузки", FIX_DATE);
  const fix = gitShortHead(repo);
  gitCheckout(repo, "master");
  await writeFiles(repo, { "src/b.ts": "b\nc\n" });
  gitCommitAll(repo, "main: b", "2026-09-12T10:00:00+03:00");
  return { repo, fix };
}

async function mainOf(repo: string) {
  const { main } = await readRefs(runGit, repo);
  if (!main) throw new Error("Нет основной ветки");
  return main;
}

const landedAt = async (repo: string, fix: string) => {
  const commit = (await readFixCommits(runGit, repo, { hashes: [fix], mainCommit: await mainOf(repo) }))?.get(fix);
  return commit?.landedAt === undefined ? undefined : Date.parse(commit.landedAt);
};

describe("когда исправление попало в основную ветку", () => {
  it("коммит основной ветки — в свою дату", async () => {
    const repo = await sampleRepo();

    expect(await landedAt(repo, gitShortHead(repo))).toBe(Date.parse("2026-09-10T10:00:00+03:00"));
  });

  it("при общем обходе истории различает дату прямого коммита, merge и squash", async () => {
    const { repo, fix } = await fixOnBranch();
    const direct = gitShortHead(repo);
    gitMergeNoFastForward(repo, "fix", MERGE_DATE);
    gitCheckout(repo, "next", { create: true });
    await writeFiles(repo, { "src/c.ts": "c" });
    gitCommitAll(repo, "fix: next", "2026-09-16T10:00:00+03:00");
    const next = gitShortHead(repo);
    gitCheckout(repo, "master");
    gitMergeSquash(repo, "next");
    const squashDate = "2026-09-17T10:00:00+03:00";
    gitCommitAll(repo, "fix: next (#10)", squashDate);

    const counting = countingGit();
    const dates = await readFixCommits(counting.git, repo, { hashes: [fix, direct, next], mainCommit: await mainOf(repo) });
    expect(dates?.get(fix)?.landedAt).toBe(MERGE_DATE);
    expect(dates?.get(direct)?.landedAt).toBe("2026-09-12T10:00:00+03:00");
    expect(dates?.get(next)?.landedAt).toBe(squashDate);
    expect(counting.processes()).toBeLessThanOrEqual(5);
  });

  it("общий поиск squash различает одинаковые заголовки по пути и берёт первое подходящее слияние", async () => {
    const { repo, fix } = await fixOnBranch();
    gitCheckout(repo, "fix");
    await writeFiles(repo, { "src/c.ts": "c" });
    gitCommitAll(repo, "fix: таймаут загрузки", "2026-09-13T10:00:00+03:00");
    const other = gitShortHead(repo);
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/c.ts": "старое изменение" });
    gitCommitAll(repo, "fix: таймаут загрузки", "2026-09-12T11:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": "a" });
    gitCommitAll(repo, "Пакет (#10)\n\n- fix: таймаут загрузки", MERGE_DATE);
    await writeFiles(repo, { "src/a.ts": "ещё" });
    gitCommitAll(repo, "fix: таймаут загрузки (#11)", "2026-09-17T10:00:00+03:00");

    const mainCommit = await mainOf(repo);
    const dates = await readFixCommits(runGit, repo, { hashes: [other, fix], mainCommit });

    expect(dates?.get(fix)?.landedAt).toBe(MERGE_DATE);
    expect(dates?.get(other)).toMatchObject({ date: "2026-09-13T10:00:00+03:00" });
    expect(dates?.get(other)?.landedAt).toBeUndefined();
  });

  it("сохраняет начальные пробелы заголовка в списке исправлений squash", async () => {
    const { repo, fix } = await fixOnBranch();
    gitCheckout(repo, "fix");
    await writeFiles(repo, { "src/c.ts": "c" });
    gitCommitAll(repo, "  fix: leading space", "2026-09-13T10:00:00+03:00");
    const indented = gitShortHead(repo);
    gitCheckout(repo, "master");
    gitMergeSquash(repo, "fix");
    gitCommitAll(repo, "batch\n\n-   fix: leading space (#202)", MERGE_DATE);
    const dates = await readFixCommits(runGit, repo, { hashes: [fix, indented], mainCommit: await mainOf(repo) });
    expect(dates?.get(indented)?.landedAt).toBe(MERGE_DATE);
    expect(dates?.get(fix)?.landedAt).toBeUndefined();
  });

  it("коммит ветки, слитой merge-коммитом, — в дату слияния", async () => {
    const { repo, fix } = await fixOnBranch();
    gitMergeNoFastForward(repo, "fix", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBe(Date.parse(MERGE_DATE));
  });

  it("коммит ветки, за которым в ветке шли ещё коммиты, — в дату слияния", async () => {
    const { repo, fix } = await fixOnBranch();
    gitCheckout(repo, "fix");
    await writeFiles(repo, { "src/a.ts": "one\ntwo\nthree\n" });
    gitCommitAll(repo, "fix: повтор загрузки", "2026-09-13T10:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "fix", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBe(Date.parse(MERGE_DATE));
  });

  it("коммит ветки, влитой в промежуточную ветку, а та — в основную, — в дату слияния в основную ветку", async () => {
    const { repo, fix } = await fixOnBranch();
    gitCheckout(repo, "release", { create: true });
    await writeFiles(repo, { "src/c.ts": "c\n" });
    gitCommitAll(repo, "release: c", "2026-09-12T11:00:00+03:00");
    gitMergeNoFastForward(repo, "fix", "2026-09-13T10:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "release", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBe(Date.parse(MERGE_DATE));
  });

  it("коммит ветки, слитой squash-коммитом с его заголовком в сообщении, — в дату squash-коммита", async () => {
    const { repo, fix } = await fixOnBranch();
    gitMergeSquash(repo, "fix");
    gitCommitAll(repo, "Таймаут загрузки (#12)\n\n* fix: таймаут загрузки", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBe(Date.parse(MERGE_DATE));
  });

  it("коммит ветки, слитой squash-коммитом GitHub из одного коммита с суффиксом (#N), — в дату squash-коммита", async () => {
    const { repo, fix } = await fixOnBranch();
    gitMergeSquash(repo, "fix");
    gitCommitAll(repo, "fix: таймаут загрузки (#12)", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBe(Date.parse(MERGE_DATE));
  });

  it("не слитый коммит ветки — даты попадания нет, даже если коммит main с тем же заголовком правит другие файлы", async () => {
    const { repo, fix } = await fixOnBranch();
    await writeFiles(repo, { "src/b.ts": "b\nc\nd\n" });
    gitCommitAll(repo, "fix: таймаут загрузки", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBeUndefined();
  });

  it("не слитый коммит ветки — даты попадания нет, даже если его заголовок упомянут внутри строки сообщения", async () => {
    const { repo, fix } = await fixOnBranch();
    await writeFiles(repo, { "src/b.ts": "b\nc\nd\n" });
    gitCommitAll(repo, "docs: следом за fix: таймаут загрузки (ветка fix)", MERGE_DATE);

    expect(await landedAt(repo, fix)).toBeUndefined();
  });
});

describe("чтение git для вкладки «Код»", () => {
  it("коммиты с файлами за период и строки без lock-файлов", async () => {
    const repo = await sampleRepo();

    const code = await readCode(repo, new Date("2026-09-05T00:00:00+03:00"));

    expect(code?.commits).toEqual([["src/a.ts", "src/b.ts"]]);
    expect(code?.lines).toEqual([
      { path: "src/a.ts", lines: 3 },
      { path: "src/b.ts", lines: 1 },
    ]);
  });

  it("коммит исправления: дата и агент по трейлеру без учёта регистра, неизвестный хеш — null", async () => {
    const repo = await sampleRepo();

    const commit = (await readFixCommits(runGit, repo, { hashes: [gitShortHead(repo)], mainCommit: gitHead(repo) }))?.get(gitShortHead(repo));

    expect(commit?.byAgent).toBe(true);
    expect(Date.parse(commit?.date ?? "")).toBe(Date.parse("2026-09-10T10:00:00+03:00"));
    expect((await readFixCommits(runGit, repo, { hashes: ["deadbee"], mainCommit: gitHead(repo) }))?.get("deadbee")).toBeUndefined();
  });

  it("репозиторий — поддиректория: пути коммитов и строк относительны ей", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "pkg/src/a.ts": "a\n", "other/b.ts": "b\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");

    const code = await readCode(join(repo, "pkg"), new Date("2026-09-05T00:00:00+03:00"));

    expect(code?.commits).toEqual([["src/a.ts"]]);
    expect(code?.lines.every(({ path }) => path.startsWith("src/"))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("путь с кавычкой не теряется в строках и коммитах (кавычка недопустима в именах файлов Windows)", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { 'src/we"ird.ts': "x\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");

    const code = await readCode(repo, new Date("2026-09-05T00:00:00+03:00"));

    expect(code?.commits).toEqual([['src/we"ird.ts']]);
    expect(code?.lines).toEqual([{ path: 'src/we"ird.ts', lines: 1 }]);
  });

  it("не git — HEAD нет и данных нет", async () => {
    const dir = await makeTempDir();

    expect(await readRefs(runGit, dir)).toEqual({ head: null, main: null });
    expect(await readCode(dir, new Date("2026-09-05T00:00:00+03:00"))).toBeNull();
  });

  it("коммиты основной ветки с размером: слияние целиком, без lock-файлов, документации и бинарных", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-01T10:00:00+03:00");
    const main = execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim();
    gitCheckout(repo, "feature", { create: true });
    await writeFiles(repo, { "src/b.ts": "1\n2\n3\n", "package-lock.json": "{\n}\n" });
    gitCommitAll(repo, "feature one", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "src/c.ts": "1\n", "logo.png": "\x00PNG\n", "docs/plan.md": "1\n2\n" });
    gitCommitAll(repo, "feature two", "2026-09-11T10:00:00+03:00");
    gitCheckout(repo, main);
    gitMergeNoFastForward(repo, "feature", "2026-09-12T10:00:00+03:00");

    const code = await readCode(repo, new Date("2026-09-05T00:00:00+03:00"), { kind: "activity" });

    expect(code?.units).toEqual([{ date: "2026-09-12T10:00:00+03:00", lines: 4 }]);
  });

  it("переименование в тест считает только новые строки даже при отключённом diff.renames", async () => {
    const repo = await sampleRepo();
    execFileSync("git", ["-C", repo, "config", "diff.renames", "false"]);
    execFileSync("git", ["-C", repo, "mv", "src/a.ts", "src/a.test.ts"]);
    await writeFiles(repo, { "src/a.test.ts": "one\ntwo\nthree\nfour\n" });
    gitCommitAll(repo, "Перенос", FIX_DATE);

    const activity = await readCode(repo, new Date(FIX_DATE), { kind: "activity" });
    const hash = gitShortHead(repo);
    const fixes = await readFixCommits(runGit, repo, { hashes: [hash], mainCommit: gitHead(repo) });

    expect(activity?.units).toEqual([{ date: FIX_DATE, lines: 1 }]);
    expect(fixes?.get(hash)).toMatchObject({ lines: 1, testLines: 1 });
  });

  it("размер коммита исправления", async () => {
    const repo = await sampleRepo();

    const commit = (await readFixCommits(runGit, repo, { hashes: [gitShortHead(repo)], mainCommit: gitHead(repo) }))?.get(gitShortHead(repo));

    expect(commit?.lines).toBe(2);
  });

  it("строки тестов в коммите исправления считаются отдельно", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "one\n" });
    gitCommitAll(repo, "init", "2026-09-01T10:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": "one\ntwo\nthree\n", "src/a.test.ts": "a\nb\nc\n" });
    gitCommitAll(repo, "fix: with test", "2026-09-10T10:00:00+03:00");

    const commit = (await readFixCommits(runGit, repo, { hashes: [gitShortHead(repo)], mainCommit: gitHead(repo) }))?.get(gitShortHead(repo));

    expect(commit).toMatchObject({ lines: 5, testLines: 3 });
  });

  it("коммит исправления меняет только lock-файл — берётся сам коммит, а не ближайший предок по пути", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "one\n" });
    gitCommitAll(repo, "init", "2026-09-01T10:00:00+03:00");
    await writeFiles(repo, { "package-lock.json": "{\n}\n" });
    gitCommitAll(repo, "fix: lockfile only", "2026-09-10T10:00:00+03:00");

    const commit = (await readFixCommits(runGit, repo, { hashes: [gitShortHead(repo)], mainCommit: gitHead(repo) }))?.get(gitShortHead(repo));

    expect(Date.parse(commit?.date ?? "")).toBe(Date.parse("2026-09-10T10:00:00+03:00"));
    expect(commit?.lines).toBe(0);
  });

  it("сбой подсчёта строк активности не скрывает историю файлов в отчёте по коду", async () => {
    const repo = await sampleRepo();
    const git: GitRunner = (dir, args, input) => (args.includes("--numstat") ? Promise.resolve(null) : runGit(dir, args, input));
    const since = new Date("2026-09-05T00:00:00+03:00");

    expect((await readCode(repo, since, { git }))?.commits).toEqual([["src/a.ts", "src/b.ts"]]);
    expect(await readCode(repo, since, { git, kind: "activity" })).toBeNull();
  });

  it("репозиторий без строк текста доступен: git grep без совпадений — это ноль строк, а не ошибка", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/empty.ts": "" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");

    const code = await readCode(repo, new Date("2026-09-01T00:00:00Z"));

    expect(code).not.toBeNull();
    expect(code?.lines).toEqual([]);

    const grepFails: GitRunner = (dir, args, input) => (args[0] === "grep" ? Promise.resolve(null) : runGit(dir, args, input));
    expect(await readCode(repo, new Date("2026-09-01T00:00:00Z"), { git: grepFails })).toBeNull();
  });

  it("основная ветка: origin/HEAD, иначе main, иначе master, иначе HEAD", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const head = (await runGit(repo, ["rev-parse", "HEAD"]))?.trim();
    const commitOn = async (branch: string, text: string): Promise<string> => {
      execFileSync("git", ["-C", repo, "checkout", "-q", "-B", branch, "master"]);
      await writeFiles(repo, { "src/a.ts": text });
      gitCommitAll(repo, `on ${branch}`, "2026-09-11T10:00:00+03:00");
      return (await runGit(repo, ["rev-parse", "HEAD"]))?.trim() ?? "";
    };

    expect(await mainOf(repo)).toBe(head);

    const onMain = await commitOn("main", "a\nmain\n");
    execFileSync("git", ["-C", repo, "checkout", "-q", "master"]);
    expect(await mainOf(repo)).toBe(onMain);

    const onWork = await commitOn("work", "a\nwork\n");
    execFileSync("git", ["-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/work"]);
    expect(await mainOf(repo)).toBe(onWork);

    execFileSync("git", ["-C", repo, "checkout", "-q", "--detach"]);
    expect(await mainOf(repo)).toBe(onWork);
  });

  it("в батче есть чужой хеш — свои коммиты всё равно находятся", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const first = gitShortHead(repo);
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "second", "2026-09-11T10:00:00+03:00");
    const second = gitShortHead(repo);

    const commits = await readFixCommits(runGit, repo, { hashes: [first, "deadbee", second, "0123456789abcdef"], mainCommit: gitHead(repo) });

    expect([...(commits?.keys() ?? [])].sort()).toEqual([first, second].sort());
    expect(commits?.get(second)?.lines).toBe(1);
  });

  it("чужие хеши проверяются одним процессом git, а не по процессу на хеш", async () => {
    const repo = await sampleRepo();
    const own = gitShortHead(repo);
    const alien = Array.from({ length: 20 }, (_, index) => `dead${String(index).padStart(3, "0")}`);
    const counting = countingGit();

    const commits = await readFixCommits(counting.git, repo, { hashes: [own, ...alien], mainCommit: gitHead(repo) });

    expect([...(commits?.keys() ?? [])]).toEqual([own]);
    expect(counting.processes()).toBeLessThanOrEqual(3);
  });
});
