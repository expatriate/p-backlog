import { execFileSync } from "node:child_process";
import { readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { gitCheckout, gitCommitAll, gitMergeNoFastForward, gitRun, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { countingGit } from "../git/testing/counting-git";
import { presenceOffDisk } from "./candidates";
import { branchesOf, collectRepoFacts, diffsSince } from "./repo-facts";

const marksSince = (iso: string, paths: readonly string[]) => new Map(paths.map((path) => [path, Date.parse(iso)]));

describe("collectRepoFacts", () => {
  it("недоверенный каталог: команда исправления — готовая строка git, а не его предупреждение об относительном safe.directory перед ней", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const globalConfig = join(home, "gitconfig");
    await writeFile(globalConfig, "[safe]\n\tdirectory = relative/path\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
    vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const facts = await collectRepoFacts(repo, new Map());

    expect(facts).toMatchObject({ history: "unsafe-repo", trustCommand: expect.stringMatching(/^git config --global --add safe\.directory /) });
  });

  it("ошибка конфигурации Git оставляет отсутствующие файлы непроверенными", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const globalConfig = join(home, "gitconfig");
    await writeFile(globalConfig, "[broken\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/feature.ts"]));

    expect(facts.history).toBe("unreadable");
    expect(presenceOffDisk("src/feature.ts", branchesOf(facts))).toBe("unchecked");
  });

  it("граница неглубокого клона не делает нетронутый файл изменённым", async () => {
    const home = await makeTempDir();
    const origin = await makeGitRepo(home, "origin");
    await writeFiles(origin, { "a.ts": "a\n" });
    gitCommitAll(origin, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFiles(origin, { "b.ts": "b\n" });
    gitCommitAll(origin, "Граница", "2026-09-12T10:00:00+03:00");
    await writeFiles(origin, { "b.ts": "b2\n" });
    gitCommitAll(origin, "Правка b", "2026-09-13T10:00:00+03:00");
    const repo = join(home, "spa");
    execFileSync("git", ["clone", "-q", "--depth=2", pathToFileURL(origin).href, repo]);

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["a.ts", "b.ts"]));

    expect(facts.commits.map(({ files }) => files)).toEqual([[{ path: "b.ts" }]]);
  });

  it("собирает коммиты после даты с файлами и переименованиями, незакоммиченные правки и существующие файлы", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n", "src/old.ts": "export const old = 1;\n", "src/загрузка.ts": "" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/a.ts"), "export const a = 2;\n");
    gitCommitAll(repo, "Поправить a", "2026-09-12T10:00:00+03:00");
    await rename(join(repo, "src/old.ts"), join(repo, "src/new.ts"));
    await writeFile(join(repo, "src/загрузка.ts"), "export {};\n");
    gitCommitAll(repo, "Переименовать old", "2026-09-13T10:00:00+03:00");
    await writeFile(join(repo, "src/a.ts"), "export const a = 3;\n");

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/a.ts", "src/old.ts", "src/new.ts", "src/загрузка.ts"]));

    expect(facts.history).toBe("read");
    expect(facts.renames.map(({ subject, files }) => ({ subject, files }))).toEqual([{ subject: "Переименовать old", files: [{ path: "src/new.ts", renamedFrom: "src/old.ts" }] }]);
    expect(facts.commits.map(({ subject, date, files }) => ({ subject, date, files }))).toEqual([
      {
        subject: "Переименовать old",
        date: "2026-09-13T10:00:00+03:00",
        files: [{ path: "src/new.ts", renamedFrom: "src/old.ts" }, { path: "src/загрузка.ts" }],
      },
      { subject: "Поправить a", date: "2026-09-12T10:00:00+03:00", files: [{ path: "src/a.ts" }] },
    ]);
    expect(facts.commits[0]?.sha).toMatch(/^[0-9a-f]{7,}$/);
    expect([...facts.dirtyModifiedAt.keys()]).toEqual(["src/a.ts"]);
    expect(facts.existing).toEqual(new Set(["src/a.ts", "src/new.ts", "src/загрузка.ts"]));
  });

  it("репозиторий проекта — подкаталог git: пути коммитов, незакоммиченных правок и истории пропавшего файла от каталога проекта", async () => {
    const mono = await makeGitRepo(await makeTempDir(), "mono");
    await writeFiles(mono, { "app/src/a.ts": "export const a = 1;\n", "app/src/gone.ts": "export const gone = 1;\n", "lib/b.ts": "export const b = 1;\n" });
    gitCommitAll(mono, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFiles(mono, { "app/src/a.ts": "export const a = 2;\n", "lib/b.ts": "export const b = 2;\n" });
    gitCommitAll(mono, "Поправить a и b", "2026-09-12T10:00:00+03:00");
    await writeFiles(mono, { "app/src/a.ts": "export const a = 3;\n", "lib/b.ts": "export const b = 3;\n" });
    await rm(join(mono, "app/src/gone.ts"));

    const facts = await collectRepoFacts(join(mono, "app"), marksSince("2026-09-11T00:00:00Z", ["src/a.ts", "src/gone.ts"]));

    expect(facts.commits.map(({ files }) => files)).toEqual([[{ path: "src/a.ts" }]]);
    expect([...facts.dirtyModifiedAt.keys()]).toEqual(["src/a.ts"]);
    expect(branchesOf(facts)).toEqual({ kind: "read", committedHere: new Set(["src/gone.ts"]), onBranchTips: new Set(["src/gone.ts"]) });
  });

  it.skipIf(process.platform === "win32")("изменённая ссылка, ведущая сама на себя, — незакоммиченная правка со своим временем, а не сбой сбора фактов (ссылки на Windows требуют прав)", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n", "target.txt": "x\n" });
    await symlink("target.txt", join(repo, "link"));
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await rm(join(repo, "link"));
    await symlink("link", join(repo, "link"));

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/a.ts"]));

    expect(facts.history).toBe("read");
    expect([...facts.dirtyModifiedAt.keys()]).toEqual(["link"]);
  });

  it.skipIf(process.platform === "win32")("путь с кавычкой и табуляцией приходит из истории как есть, а не в C-кавычках (кавычка и табуляция недопустимы в именах файлов Windows)", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const odd = 'src/"quoted"\tname.ts';
    await writeFiles(repo, { [odd]: "a\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, odd), "b\n");
    gitCommitAll(repo, "Правка", "2026-09-12T10:00:00+03:00");

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", [odd]));

    expect(facts.commits.map(({ files }) => files)).toEqual([[{ path: odd }]]);
  });

  it("путь задачи вне репозитория не ломает чтение истории остальных задач", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/a.ts"), "export const a = 2;\n");
    gitCommitAll(repo, "Поправить a", "2026-09-12T10:00:00+03:00");

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["../outside.ts", "", "src/a.ts"]));

    expect(facts.history).toBe("read");
    expect(facts.commits.map(({ files }) => files)).toEqual([[{ path: "src/a.ts" }]]);
  });

  it("ссылка в refs на несуществующий объект ломает только поиск пропавшего файла по веткам, не историю проекта", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/a.ts"), "export const a = 2;\n");
    gitCommitAll(repo, "Поправить a", "2026-09-12T10:00:00+03:00");
    await writeFiles(repo, { ".git/refs/heads/broken": `${"1".repeat(40)}\n` });

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/a.ts", "src/gone.ts"]));

    expect(facts.history).toBe("read");
    expect(facts.commits.map(({ subject }) => subject)).toEqual(["Поправить a"]);
    expect(branchesOf(facts)).toEqual({ kind: "unreadable" });
  });

  async function laneBehindMaster() {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "lane", { create: true });
    gitCheckout(repo, "master");
    return repo;
  }

  async function sideBranchMergedThenDeleted(mergeArgs: readonly string[], deletedOnSide: boolean) {
    const repo = await laneBehindMaster();
    gitCheckout(repo, "side", { create: true });
    await writeFiles(repo, { "src/gone.ts": "g\n" });
    gitCommitAll(repo, "Боковая ветка добавляет файл", "2026-09-11T10:00:00+03:00");
    if (deletedOnSide) {
      await rm(join(repo, "src/gone.ts"));
      gitCommitAll(repo, "Боковая ветка удаляет файл", "2026-09-11T11:00:00+03:00");
    }
    gitCheckout(repo, "master");
    gitRun(repo, ["merge", "-q", "--no-ff", ...mergeArgs, "-m", "Слить side", "side"], "2026-09-12T10:00:00+03:00");
    gitRun(repo, ["branch", "-q", "-D", "side"], "2026-09-12T11:00:00+03:00");
    gitCheckout(repo, "lane");
    return repo;
  }

  async function addedAndDeletedOnMaster() {
    const repo = await laneBehindMaster();
    await writeFiles(repo, { "src/gone.ts": "g\n" });
    gitCommitAll(repo, "master добавляет файл", "2026-09-11T10:00:00+03:00");
    await rm(join(repo, "src/gone.ts"));
    gitCommitAll(repo, "master удаляет файл", "2026-09-11T11:00:00+03:00");
    gitCheckout(repo, "lane");
    return repo;
  }

  async function stashedUntracked() {
    const repo = await laneBehindMaster();
    await writeFiles(repo, { "src/gone.ts": "g\n" });
    gitRun(repo, ["stash", "push", "-q", "--include-untracked"], "2026-09-12T10:00:00+03:00");
    return repo;
  }

  it.each([
    { case: "боковую ветку влили в master с -s ours и удалили, HEAD master не вливал", arrange: () => sideBranchMergedThenDeleted(["-s", "ours"], false) },
    { case: "боковая ветка добавила и удалила файл, master её влил, ветку удалили, HEAD master не вливал", arrange: () => sideBranchMergedThenDeleted([], true) },
    { case: "master добавил и удалил файл, HEAD master не вливал", arrange: addedAndDeletedOnMaster },
    { case: "новый файл убран в git stash -u", arrange: stashedUntracked },
  ])("файла нет ни на одной вершине ветки — он пропал, а не живёт в другой ветке: $case", async ({ arrange }) => {
    const repo = await arrange();

    const facts = await collectRepoFacts(repo, marksSince("2026-09-09T00:00:00Z", ["src/gone.ts"]));

    expect(presenceOffDisk("src/gone.ts", branchesOf(facts))).toBe("missing");
  });

  it("файл есть только на вершине ветки origin — он живёт в другой ветке, а не пропал", async () => {
    const origin = await laneBehindMaster();
    gitCheckout(origin, "feat", { create: true });
    await writeFiles(origin, { "src/feat.ts": "f\n" });
    gitCommitAll(origin, "Фича", "2026-09-11T10:00:00+03:00");
    gitCheckout(origin, "master");
    const repo = join(await makeTempDir(), "clone");
    execFileSync("git", ["clone", "-q", origin, repo]);

    const facts = await collectRepoFacts(repo, marksSince("2026-09-09T00:00:00Z", ["src/feat.ts"]));

    expect(presenceOffDisk("src/feat.ts", branchesOf(facts))).toBe("present");
  });

  it("каталог без git: только существование файлов", async () => {
    const dir = await makeTempDir();
    await writeFiles(dir, { "src/a.ts": "" });

    const facts = await collectRepoFacts(dir, marksSince("2026-09-11T00:00:00Z", ["src/a.ts", "src/b.ts"]));

    expect(facts).toEqual({
      history: "not-a-repo",
      commits: [],
      renames: [],
      dirtyModifiedAt: new Map(),
      existing: new Set(["src/a.ts"]),
      texts: new Map([["src/a.ts", ""]]),
      unreadable: new Map(),
    });
  });

  it("репозиторий без единого коммита: история прочитана и пуста, а не «нечитаема»", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n" });

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/a.ts", "src/b.ts"]));

    expect({ history: facts.history, commits: facts.commits, renames: facts.renames, branches: branchesOf(facts) }).toEqual({
      history: "read",
      commits: [],
      renames: [],
      branches: { kind: "read", committedHere: new Set(), onBranchTips: new Set() },
    });
  });

  it("git не запускается: история нечитаема, а не «каталог без git»", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    vi.stubEnv("PATH", await makeTempDir());
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const facts = await collectRepoFacts(repo, marksSince("2026-09-11T00:00:00Z", ["src/a.ts"]));

    expect(facts.history).toBe("unreadable");
  });

  it("не переписывает индекс git: сбор фактов не берёт index.lock, пока с репозиторием работает пользователь", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "export const a = 1;\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    const staleStat = new Date("2026-01-01T00:00:00Z");
    await utimes(join(repo, "src/a.ts"), staleStat, staleStat);
    const indexBefore = await readFile(join(repo, ".git/index"));

    await collectRepoFacts(repo, marksSince("2026-09-01T00:00:00Z", ["src/a.ts"]));

    expect(await readFile(join(repo, ".git/index"))).toEqual(indexBefore);
  });
});

describe("diffsSince", () => {
  const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `строка ${from + index}`);
  const changedLines = async (repo: string, path: string, since: Date) => (await diffsSince(repo)(path, since))?.changed ?? null;

  it("путь со скобками — один файл, а не шаблон, даже если git просили читать пути буквально: правка соседа src/i.ts не попадает в дифф src/[id].ts", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/[id].ts": `${lines(1, 9).join("\n")}\n`, "src/i.ts": `${lines(1, 9).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/[id].ts"), `${[...lines(1, 7), "правка", ...lines(9, 9)].join("\n")}\n`);
    await writeFile(join(repo, "src/i.ts"), `${[...lines(1, 1), "правка", ...lines(3, 9)].join("\n")}\n`);
    const since = new Date("2026-09-11T00:00:00+03:00");

    expect(await changedLines(repo, "src/[id].ts", since)).toEqual([{ from: 8, to: 8 }]);
    vi.stubEnv("GIT_LITERAL_PATHSPECS", "1");
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(await changedLines(repo, "src/[id].ts", since)).toEqual([{ from: 8, to: 8 }]);
  });

  it("контекст диффа не зависит от diff.context пользователя: правка первой строки остаётся разобранной", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 5).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    execFileSync("git", ["config", "diff.context", "0"], { cwd: repo });
    await writeFile(join(repo, "src/upload.ts"), `${["вставка", ...lines(1, 5)].join("\n")}\n`);

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([{ from: 1, to: 1 }]);
  });

  it("отдаёт строки изменённых гунков: и закоммиченные, и незакоммиченные", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 30).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), `${[...lines(1, 9), "правка", ...lines(11, 30)].join("\n")}\n`);
    gitCommitAll(repo, "Правка десятой строки", "2026-09-12T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), `${[...lines(1, 9), "правка", ...lines(11, 24), "ещё правка", ...lines(26, 30)].join("\n")}\n`);

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([
      { from: 10, to: 10 },
      { from: 25, to: 25 },
    ]);
  });

  it("неотслеживаемый файл — изменения неизвестны, а не «изменений нет», как у нетронутого отслеживаемого", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 5).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "src/new.ts": `${lines(1, 5).join("\n")}\n` });
    const diffOf = diffsSince(repo);
    const since = new Date("2026-09-11T00:00:00+03:00");

    expect(await diffOf("src/new.ts", since)).toMatchObject({ changed: null, hunks: null });
    expect(await diffOf("src/upload.ts", since)).toMatchObject({ changed: [], hunks: [] });
  });

  it("удаление строк даёт диапазон вокруг места удаления", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 30).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), `${[...lines(1, 9), ...lines(13, 30)].join("\n")}\n`);
    gitCommitAll(repo, "Убрать три строки", "2026-09-12T10:00:00+03:00");

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([{ from: 9, to: 10 }]);
  });

  it("внешний diff-инструмент и textconv из настроек git не подменяют разбор гунков", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 30).join("\n")}\n`, ".gitattributes": "*.ts diff=shout\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), `${[...lines(1, 9), "правка", ...lines(11, 30)].join("\n")}\n`);
    gitCommitAll(repo, "Правка десятой строки", "2026-09-12T10:00:00+03:00");
    execFileSync("git", ["config", "diff.external", "echo"], { cwd: repo });
    execFileSync("git", ["config", "diff.shout.textconv", "sed 1d"], { cwd: repo });

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([{ from: 10, to: 10 }]);
  });

  it("пустые строки контекста считаются и при diff.suppressBlankEmpty в настройках git", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const withBlanks = (tenth: string) => `${[...lines(1, 7), "", "", tenth, ...lines(11, 30)].join("\n")}\n`;
    await writeFiles(repo, { "src/upload.ts": withBlanks("строка 10") });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), withBlanks("правка"));
    gitCommitAll(repo, "Правка десятой строки", "2026-09-12T10:00:00+03:00");
    execFileSync("git", ["config", "diff.suppressBlankEmpty", "true"], { cwd: repo });

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([{ from: 10, to: 10 }]);
  });

  it("база diff — коммит основной линии на момент отметки, а не более свежий по дате коммит слитой позже ветки", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "v1\n" });
    gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
    gitCheckout(repo, "fix", { create: true });
    await writeFile(join(repo, "src/a.ts"), "v2\n");
    gitCommitAll(repo, "Починить a", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "fix", "2026-09-12T10:00:00+03:00");

    expect(await changedLines(repo, "src/a.ts", new Date("2026-09-11T10:00:00+03:00"))).toEqual([{ from: 1, to: 1 }]);
  });

  it("без коммитов до отметки возвращает null", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": "один\n" });
    gitCommitAll(repo, "Начало", "2026-09-12T10:00:00+03:00");

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-10T00:00:00+03:00"))).toBeNull();
  });

  it("правки в двух местах одного гунка — два диапазона, как без контекста", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": `${lines(1, 30).join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), `${["новая первая", ...lines(3, 12), "вставка", "ещё вставка", ...lines(13, 30)].join("\n")}\n`);
    gitCommitAll(repo, "Правки рядом", "2026-09-12T10:00:00+03:00");

    expect(await changedLines(repo, "src/upload.ts", new Date("2026-09-11T00:00:00+03:00"))).toEqual([
      { from: 1, to: 1 },
      { from: 12, to: 13 },
    ]);
  });

  it("база и diff файла для одной отметки читаются из git один раз, текст и изменённые строки — из одного diff", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload.ts": "один\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await writeFile(join(repo, "src/upload.ts"), "два\n");
    gitCommitAll(repo, "Правка", "2026-09-12T10:00:00+03:00");
    await writeFile(join(repo, "HEAD"), "file");
    const counting = countingGit();
    const diffOf = diffsSince(repo, counting.git);
    const since = new Date("2026-09-11T00:00:00+03:00");

    const [first, second] = await Promise.all([diffOf("src/upload.ts", since), diffOf("src/upload.ts", since)]);

    expect(first).toMatchObject({ excerpt: { text: expect.stringMatching(/-один\n\+два/), omittedLines: 0 }, changed: [{ from: 1, to: 1 }] });
    expect(second).toEqual(first);
    expect(counting.processes()).toBe(2);
  });
});
