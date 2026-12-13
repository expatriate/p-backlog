import { execFileSync } from "node:child_process";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DAY_MS, formatLocalDay, MINUTE_MS } from "../model/dates";
import type { Project } from "../model/types";
import { gitCheckout, gitCommitAll, gitMergeNoFastForward, gitMergeSquash, gitShortHead, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { CODE_CACHE_FILE, createCodeCacheFile, type CodeCacheStore } from "./code-cache";
import { createCodeSource, type CodeSource } from "./code-source";
import { projectFixKey, repoFixKey } from "./fix-key";
import { runGit, type GitRunner } from "../git/run";
import { countingGit } from "../git/testing/counting-git";

const NOW = new Date("2026-09-18T12:00:00+03:00");
const projectOf = (id: string, repos: string[]): Project => ({ id, name: `Проект ${id}`, prefix: "SPA", repos, active: true, extra: {}, body: "", path: `/backlog/${id}/project.md` });
const fullHead = async (repo: string): Promise<string> => (await runGit(repo, ["rev-parse", "HEAD"]))?.trim() ?? "";

function heldNumstat() {
  let first = true;
  const gate: PromiseWithResolvers<void> = Promise.withResolvers();
  const git: GitRunner = async (dir, args, input) => {
    if (first && args.includes("--numstat")) {
      first = false;
      await gate.promise;
    }
    return runGit(dir, args, input);
  };
  return { git, release: gate.resolve };
}

function gitAmendAll(repo: string, isoDate: string): void {
  const env = { ...process.env, GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate };
  execFileSync("git", ["add", "-A"], { cwd: repo, env });
  execFileSync("git", ["-c", "user.name=backlog-test", "-c", "user.email=test@backlog.local", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "--no-edit"], { cwd: repo, env });
}

describe("сбор данных git по проектам", () => {
  it("одновременные отчёты делят чтение веток, следующий видит новый HEAD", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const projects = [projectOf("spa", [repo])];
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const readKey = () => source.startRead().stateKey(projects);
    await writeFiles(repo, { "a.ts": "a" });
    gitCommitAll(repo, "init", NOW.toISOString());

    const [code, effect] = await Promise.all([readKey(), readKey()]);
    expect(code).toBe(effect);
    expect(counting.processes()).toBe(1);

    await writeFiles(repo, { "a.ts": "b" });
    gitCommitAll(repo, "next", NOW.toISOString());
    expect(await readKey()).not.toBe(code);
  });

  it("проекты с данными репозиториев, недоступные пути, коммиты исправлений по ключу проекта", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const head = gitShortHead(repo);
    const source: CodeSource = createCodeSource({ home: "/home/backlog-test" });

    const projects = [projectOf("spa", [repo, "/nope/repo"])];
    const code = await source.startRead().collect(projects, NOW, "effect");
    const fixCommits = await source.startRead().fixCommits(projects, [{ projectId: "spa", hashes: [head, "deadbee"] }], NOW);

    expect(code.projects).toEqual([
      { projectId: "spa", name: "Проект spa", repos: [{ commits: [["src/a.ts"]], lines: [{ path: "src/a.ts", lines: 1 }], units: [{ date: "2026-09-10T10:00:00+03:00", lines: 1 }] }] },
    ]);
    expect(code.unavailableRepos).toEqual(["/nope/repo"]);
    expect(fixCommits.get(projectFixKey("spa", head))?.byAgent).toBe(false);
    expect(fixCommits.has(projectFixKey("spa", "deadbee"))).toBe(false);
  });

  it("репозиторий с `~` раскрывается в домашний каталог перед обращением к git", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const source: CodeSource = createCodeSource({ home });

    const code = await source.startRead().collect([projectOf("spa", ["~/spa"])], NOW, "effect");

    expect(code.projects).toEqual([
      { projectId: "spa", name: "Проект spa", repos: [{ commits: [["src/a.ts"]], lines: [{ path: "src/a.ts", lines: 1 }], units: [{ date: "2026-09-10T10:00:00+03:00", lines: 1 }] }] },
    ]);
    expect(code.unavailableRepos).toEqual([]);
  });

  it("недоступный путь остаётся в списке таким, как записан в project.md", async () => {
    const source: CodeSource = createCodeSource({ home: "/home/backlog-test" });

    const code = await source.startRead().collect([projectOf("spa", ["~/nope"])], NOW, "effect");

    expect(code.unavailableRepos).toEqual(["~/nope"]);
  });

  it("при том же HEAD и дне данные берутся из кэша, после нового коммита читаются заново", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const onlyRefs: GitRunner = (dir, args, input) => (args[0] === "cat-file" ? runGit(dir, args, input) : Promise.resolve(null));
    let git: GitRunner = runGit;
    const source = createCodeSource({ home: "/home/backlog-test", git: (dir, args, input) => git(dir, args, input) });
    const projects = [projectOf("spa", [repo])];

    const first = await source.startRead().collect(projects, NOW, "effect");
    git = onlyRefs;

    expect((await source.startRead().collect(projects, NOW, "effect")).projects).toEqual(first.projects);

    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "second", "2026-09-12T10:00:00+03:00");

    expect((await source.startRead().collect(projects, NOW, "effect")).unavailableRepos).toEqual([repo]);
  });

  it("один и тот же недоступный путь у двух проектов — одна запись", async () => {
    const source: CodeSource = createCodeSource({ home: "/home/backlog-test" });

    const code = await source.startRead().collect([projectOf("a", ["/nope/repo"]), projectOf("b", ["/nope/repo"])], NOW, "effect");

    expect(code.unavailableRepos).toEqual(["/nope/repo"]);
  });

  it("после перезапуска данные репозитория и коммиты исправлений берутся с диска, битый файл — из git", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const head = gitShortHead(repo);
    const cacheRoot = await makeTempDir();
    const projects = [projectOf("spa", [repo])];
    const requests = [{ projectId: "spa", hashes: [head, "deadbee"] }];
    const gathered = async (source: CodeSource) => ({ code: await source.startRead().collect(projects, NOW, "effect"), fixCommits: await source.startRead().fixCommits(projects, requests, NOW) });
    const first = await gathered(createCodeSource({ home: "/h", store: createCodeCacheFile(cacheRoot) }));

    const onlyRefs: GitRunner = (dir, args, input) => (args[0] === "cat-file" ? runGit(dir, args, input) : Promise.resolve(null));
    const restarted = await gathered(createCodeSource({ home: "/h", git: onlyRefs, store: createCodeCacheFile(cacheRoot) }));

    expect(restarted.code.projects).toEqual(first.code.projects);
    expect(restarted.fixCommits.get(projectFixKey("spa", head))).toEqual(first.fixCommits.get(projectFixKey("spa", head)));
    expect(JSON.parse(await readFile(join(cacheRoot, CODE_CACHE_FILE), "utf8")).fixes).not.toHaveProperty([repoFixKey(repo, "deadbee")]);

    await writeFile(join(cacheRoot, CODE_CACHE_FILE), "{битый", "utf8");
    const fromGit = await createCodeSource({ home: "/h", store: createCodeCacheFile(cacheRoot) })
      .startRead()
      .collect(projects, NOW, "effect");
    expect(fromGit).toEqual(first.code);
  });

  it("репозиторий, убранный из всех проектов, уходит из файла кэша вместе с его исправлениями, а сбор по одному проекту не трогает репозитории других", async () => {
    const parent = await makeTempDir();
    const committedRepo = async (name: string) => {
      const repo = await makeGitRepo(parent, name);
      await writeFiles(repo, { "src/a.ts": "a\n" });
      gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
      return repo;
    };
    const [a, b, c] = [await committedRepo("a"), await committedRepo("b"), await committedRepo("c")];
    const bHead = gitShortHead(b);
    const removedFix = `${b} ${bHead}`;
    const cacheRoot = await makeTempDir();
    const cached = async () => JSON.parse(await readFile(join(cacheRoot, CODE_CACHE_FILE), "utf8")) as { repos: object; fixes: object; changes: object };
    const source = createCodeSource({ home: "/h", store: createCodeCacheFile(cacheRoot) });
    const all = [projectOf("a", [a]), projectOf("b", [b]), projectOf("c", [c])];
    source.retain(all);
    await source.startRead().collect(all, NOW, "effect");
    await source.startRead().fixCommits(all, [{ projectId: "b", hashes: [bHead] }], NOW);
    expect(Object.keys((await cached()).fixes)).toContain(removedFix);

    const withoutB = [projectOf("a", [a]), projectOf("c", [c])];
    source.retain(withoutB);
    await source.startRead().collect(withoutB.slice(0, 1), NOW, "effect");

    const retained = await cached();
    expect(Object.keys(retained.repos).sort()).toEqual([a, c].sort());
    expect(Object.keys(retained.fixes)).not.toContain(removedFix);
    expect(Object.keys(retained.changes)).not.toContain(removedFix);
  });

  it("повторный расчёт Эффекта не обходит файлы неизменного снимка и сохраняет следующий коммит", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const projects = [projectOf("spa", [repo])];
    const store = createCodeCacheFile(home);
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    await createCodeSource({ home, store }).startRead().collect(projects, NOW, "effect");
    const snapshot = await store.read();
    const scan = snapshot.repos[repo];
    if (!scan) throw new Error("нет снимка репозитория");
    let fileReads = 0;
    scan.lines = scan.lines.map(({ path, lines }) => ({
      get path() {
        fileReads++;
        return path;
      },
      lines,
    }));
    const source = createCodeSource({ home, store: { read: async () => snapshot, write: store.write } });
    const later = new Date(NOW.getTime() + 6 * MINUTE_MS);
    const read = source.startRead();
    const [code] = await Promise.all([read.collect(projects, later, "effect"), read.fixCommits(projects, [], later)]);
    expect(code.projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([1]);
    expect(fileReads).toBe(0);

    await writeFiles(repo, { "a.ts": "a\nb\n" });
    gitCommitAll(repo, "next", "2026-09-11T10:00:00+03:00");
    await source.startRead().collect(projects, later, "effect");
    expect((await store.read()).repos[repo]?.lines).toEqual([{ path: "a.ts", lines: 2 }]);
  });

  it.each(["throw", "reject"])("неудавшаяся запись кэша (%s) повторяется при следующем сборе, даже если новых данных нет", async (failure) => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const cacheRoot = await makeTempDir();
    const file = createCodeCacheFile(cacheRoot);
    let writes = 0;
    const flaky: CodeCacheStore = {
      read: file.read,
      write: (snapshot) => {
        if (writes++ > 0) return file.write(snapshot);
        const error = new Error("диск занят");
        if (failure === "throw") throw error;
        return Promise.reject(error);
      },
    };
    const projects = [projectOf("spa", [repo])];
    const source = createCodeSource({ home: "/h", store: flaky });

    const first = await source.startRead().collect(projects, NOW, "effect");
    await source.startRead().collect(projects, NOW, "effect");

    const onlyRefs: GitRunner = (dir, args, input) => (args[0] === "cat-file" ? runGit(dir, args, input) : Promise.resolve(null));
    expect(
      await createCodeSource({ home: "/h", git: onlyRefs, store: createCodeCacheFile(cacheRoot) })
        .startRead()
        .collect(projects, NOW, "effect"),
    ).toEqual(first);
  });

  it.each(["1", "100"])("коммит после fetch виден без сдвига веток и записи FETCH_HEAD (fetch.unpackLimit=%s)", async (limit) => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const clone = join(await makeTempDir(), "clone");
    execFileSync("git", ["clone", "-q", repo, clone]);
    await writeFiles(clone, { "src/a.ts": "b\n" });
    gitCommitAll(clone, "fix elsewhere", "2026-09-11T10:00:00+03:00");
    const hash = gitShortHead(clone);
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const projects = [projectOf("spa", [repo])];
    const request = [{ projectId: "spa", hashes: [hash] }];
    const lookup = async (now: Date) => (await source.startRead().fixCommits(projects, request, now)).get(projectFixKey("spa", hash));
    const later = new Date(NOW.getTime() + 6 * MINUTE_MS);

    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expect(await lookup(NOW)).toBeUndefined();
    vi.setSystemTime(later);
    counting.reset();
    expect(await lookup(later)).toBeUndefined();
    expect(counting.processes()).toBe(0);

    execFileSync("git", ["-C", repo, "-c", `fetch.unpackLimit=${limit}`, "fetch", "-q", "--no-write-fetch-head", clone, "HEAD"]);

    expect(await lookup(later)).toMatchObject({ lines: 2 });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("исправление видно после восстановления прав на объект Git", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "fix", NOW.toISOString());
    const hash = gitShortHead(repo);
    const full = await fullHead(repo);
    const object = join(repo, ".git", "objects", full.slice(0, 2), full.slice(2));
    await writeFiles(repo, { "b.ts": "b\n" });
    gitCommitAll(repo, "next", NOW.toISOString());
    const source = createCodeSource({ home: "/h" });
    const lookup = async () => (await source.startRead().fixCommits([projectOf("spa", [repo])], [{ projectId: "spa", hashes: [hash] }], NOW)).get(projectFixKey("spa", hash));

    await chmod(object, 0o000);
    try {
      expect(await lookup()).toBeUndefined();
    } finally {
      await chmod(object, 0o444);
    }
    expect(await lookup()).toMatchObject({ lines: 1 });
  });

  it("коммит исправления, прочитанный до слияния ветки, получает дату слияния и теряет её при откате ветки", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "fix", { create: true });
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "fix: b", "2026-09-11T10:00:00+03:00");
    const hash = gitShortHead(repo);
    gitCheckout(repo, "master");
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const request = [{ projectId: "spa", hashes: [hash] }];
    const landedAt = async () => (await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW)).get(projectFixKey("spa", hash))?.landedAt;

    const beforeMerge = await landedAt();
    const processesBeforeMerge = counting.processes();
    await landedAt();
    const processesWhileMainUnchanged = counting.processes() - processesBeforeMerge;
    gitMergeNoFastForward(repo, "fix", "2026-09-15T10:00:00+03:00");

    expect(beforeMerge).toBeUndefined();
    expect(processesWhileMainUnchanged).toBeLessThan(processesBeforeMerge);
    expect(Date.parse((await landedAt()) ?? "")).toBe(Date.parse("2026-09-15T10:00:00+03:00"));
    gitCheckout(repo, "fix");
    execFileSync("git", ["-C", repo, "branch", "-f", "master", "master^"]);
    expect(await landedAt()).toBeUndefined();
  });

  it("параллельные отчёты до и после отката сохраняют свою дату исправления", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "a.ts": "a" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "a.ts": "b" });
    const date = "2026-09-11T10:00:00+03:00";
    gitCommitAll(repo, "fix: b", date);
    const hash = gitShortHead(repo);
    const paused: PromiseWithResolvers<void> = Promise.withResolvers();
    const resume: PromiseWithResolvers<void> = Promise.withResolvers();
    let hold = true;
    const source = createCodeSource({
      home: "/h",
      git: async (dir, args, input) => {
        if (hold && args.includes("--first-parent")) {
          hold = false;
          paused.resolve();
          await resume.promise;
        }
        return runGit(dir, args, input);
      },
    });
    const projects = [projectOf("spa", [repo])];
    const request = [{ projectId: "spa", hashes: [hash] }];
    const landedAt = async () => (await source.startRead().fixCommits(projects, request, NOW)).get(projectFixKey("spa", hash))?.landedAt;
    expect(await landedAt()).toBe(date);
    await writeFiles(repo, { "a.ts": "c" });
    gitCommitAll(repo, "next", "2026-09-12T10:00:00+03:00");
    const before = landedAt();
    await Promise.race([paused.promise, before]);
    gitCheckout(repo, "side", { create: true });
    execFileSync("git", ["-C", repo, "branch", "-f", "master", "master~2"]);
    const after = await landedAt();
    resume.resolve();
    expect(await before).toBe(date);
    expect(after).toBeUndefined();
    expect(await landedAt()).toBeUndefined();
  });

  it("хеши, которых нет в репозитории, проверяются одним процессом git, а не по процессу на хеш", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const hashes = Array.from({ length: 30 }, (_, index) => `deadbe${index.toString(16).padStart(2, "0")}`);

    await source.startRead().fixCommits([projectOf("spa", [repo])], [{ projectId: "spa", hashes }], NOW);

    expect(counting.processes()).toBe(2);
  });

  it("сбой git при чтении коммита исправления не мешает найти его при следующем сборе", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const head = gitShortHead(repo);
    const fixLogFails: GitRunner = (dir, args, input) => (args[0] === "log" && args[1] === "--no-walk=unsorted" ? Promise.resolve(null) : runGit(dir, args, input));
    let git = fixLogFails;
    const source = createCodeSource({ home: "/h", git: (dir, args, input) => git(dir, args, input) });
    const request = [{ projectId: "spa", hashes: [head] }];

    expect((await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW)).has(projectFixKey("spa", head))).toBe(false);
    git = runGit;

    expect((await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW)).has(projectFixKey("spa", head))).toBe(true);
  });

  it("после перезапуска находит squash по сохранённым путям, не пересчитывая строки исходного исправления", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const store = createCodeCacheFile(home);
    const projects = [projectOf("spa", [repo])];
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "fix", { create: true });
    await writeFiles(repo, { "a.ts": "a\nb\n", "a.test.ts": "1\n2\n" });
    gitCommitAll(repo, "fix: b", "2026-09-11T10:00:00+03:00");
    const hash = gitShortHead(repo);
    gitCheckout(repo, "master");
    const requests = [{ projectId: "spa", hashes: [hash] }];
    const first = await createCodeSource({ home, store }).startRead().fixCommits(projects, requests, NOW);
    expect(first.get(projectFixKey("spa", hash))?.landedAt).toBeUndefined();

    gitMergeSquash(repo, "fix");
    const merged = "2026-09-12T10:00:00+03:00";
    gitCommitAll(repo, "fix: b (#1)", merged);
    const withoutDiff: GitRunner = (dir, args, input) => (args.includes("--numstat") ? Promise.resolve(null) : runGit(dir, args, input));
    const restarted = await createCodeSource({ home, store, git: withoutDiff }).startRead().fixCommits(projects, requests, NOW);
    expect(restarted.get(projectFixKey("spa", hash))).toMatchObject({ lines: 3, testLines: 2, landedAt: merged });
  });

  it("на границе неполной истории нет фиктивных изменений, догрузка истории обновляет кэш без смены HEAD", async () => {
    const home = await makeTempDir();
    const origin = await makeGitRepo(home, "origin");
    await writeFiles(origin, { "a.ts": "a\nb\nc\n" });
    gitCommitAll(origin, "root", "2026-09-10T10:00:00+03:00");
    await writeFiles(origin, { "a.ts": "a\nb\nc\nd\n" });
    gitCommitAll(origin, "boundary", "2026-09-11T10:00:00+03:00");
    await writeFiles(origin, { "b.ts": "1\n2\n" });
    gitCommitAll(origin, "tip", "2026-09-12T10:00:00+03:00");
    const repo = join(home, "spa");
    execFileSync("git", ["clone", "--quiet", "--depth=2", pathToFileURL(origin).href, repo]);
    execFileSync("git", ["-C", repo, "config", "color.ui", "always"]);
    const projects = [projectOf("spa", [repo])];
    const store = createCodeCacheFile(home);
    const head = await fullHead(repo);
    const stale = { head, main: head, commits: [], lines: [], units: [{ date: NOW.toISOString(), lines: 9000 }] };
    await writeFile(join(home, CODE_CACHE_FILE), JSON.stringify({ version: 3, repos: { [repo]: stale }, changes: {}, fixes: {}, checkedAt: {} }));
    const source = createCodeSource({ home, store });
    const read = async (client: CodeSource) => (await client.startRead().collect(projects, NOW, "effect")).projects[0]?.repos[0];
    const key = await source.startRead().stateKey(projects);
    const shallow = await read(source);
    expect(shallow?.units.map(({ lines }) => lines)).toEqual([2]);
    expect(shallow?.commits).toEqual([["b.ts"]]);
    expect(shallow?.lines.map(({ lines }) => lines)).toEqual([4, 2]);
    expect(await read(createCodeSource({ home, store }))).toEqual(shallow);

    execFileSync("git", ["-C", repo, "fetch", "--quiet", "--unshallow"]);
    expect(await source.startRead().stateKey(projects)).not.toBe(key);
    const full = await read(source);
    expect(full?.units.map(({ lines }) => lines)).toEqual([2, 1, 3]);
    expect(full?.commits).toEqual([["b.ts"], ["a.ts"], ["a.ts"]]);
    expect(full).toEqual(await read(createCodeSource({ home })));
  });

  it("совпадение заголовка на границе клона не создаёт squash, догрузка истории открывает настоящее совпадение", async () => {
    const home = await makeTempDir();
    const origin = await makeGitRepo(home, "origin");
    await writeFiles(origin, { "a.ts": "a\n" });
    gitCommitAll(origin, "root", "2026-09-10T10:00:00+03:00");
    gitCheckout(origin, "side", { create: true });
    await writeFiles(origin, { "a.ts": "edit\n" });
    gitCommitAll(origin, "fix", "2026-09-11T10:00:00+03:00");
    const hash = gitShortHead(origin);
    gitCheckout(origin, "master");
    await writeFiles(origin, { "a.ts": "edit\n" });
    const merged = "2026-09-12T10:00:00+03:00";
    gitCommitAll(origin, "fix (#2)", merged);
    await writeFiles(origin, { "b.ts": "b\n" });
    gitCommitAll(origin, "fix", "2026-09-13T10:00:00+03:00");
    await writeFiles(origin, { "c.ts": "c\n" });
    gitCommitAll(origin, "tip", "2026-09-14T10:00:00+03:00");
    const repo = join(home, "spa");
    execFileSync("git", ["clone", "--quiet", "--depth=2", "--no-single-branch", pathToFileURL(origin).href, repo]);
    const source = createCodeSource({ home });
    const read = async (client: CodeSource) => (await client.startRead().fixCommits([projectOf("spa", [repo])], [{ projectId: "spa", hashes: [hash] }], NOW)).get(projectFixKey("spa", hash));

    const partial = await read(source);
    expect(partial?.lines).toBe(2);
    expect(partial?.landedAt).toBeUndefined();
    execFileSync("git", ["-C", repo, "fetch", "--quiet", "--unshallow"]);
    expect((await read(source))?.landedAt).toBe(merged);

    const key = repoFixKey(repo, hash);
    const fixes = { [key]: { ...partial, landedAt: "2026-09-13T10:00:00+03:00" } };
    await writeFile(join(home, CODE_CACHE_FILE), JSON.stringify({ version: 3, repos: {}, fixes, checkedAt: { [key]: await fullHead(repo) } }));
    expect((await read(createCodeSource({ home, store: createCodeCacheFile(home) })))?.landedAt).toBe(merged);
  });

  it("после загрузки полной истории не считает весь файл изменением граничного коммита", async () => {
    const home = await makeTempDir();
    const origin = await makeGitRepo(home, "origin");
    await writeFiles(origin, { "a.test.ts": "a\nb\nc\n" });
    gitCommitAll(origin, "first", "2026-09-10T10:00:00+03:00");
    await writeFiles(origin, { "a.test.ts": "a\nb\nc\nd\n" });
    gitCommitAll(origin, "fix", "2026-09-11T10:00:00+03:00");
    const repo = join(home, "spa");
    execFileSync("git", ["clone", "--quiet", "--depth=1", pathToFileURL(origin).href, repo]);
    execFileSync("git", ["-C", repo, "config", "color.ui", "always"]);
    const hash = gitShortHead(repo);
    const store = createCodeCacheFile(home);
    const read = async () => {
      const commits = await createCodeSource({ home, store })
        .startRead()
        .fixCommits([projectOf("spa", [repo])], [{ projectId: "spa", hashes: [hash] }], NOW);
      return commits.get(projectFixKey("spa", hash));
    };
    expect(await read()).toBeUndefined();
    execFileSync("git", ["-C", repo, "fetch", "--quiet", "--unshallow"]);
    expect(await read()).toMatchObject({ lines: 1, testLines: 1 });
  });

  it("после потери дат проверяет полный хеш и читает строки только отсутствующих исправлений", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const store = createCodeCacheFile(home);
    const projects = [projectOf("spa", [repo])];
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "first", "2026-09-10T10:00:00+03:00");
    const first = gitShortHead(repo);
    gitCheckout(repo, "fix", { create: true });
    await writeFiles(repo, { "b.test.ts": "x\ny\n" });
    gitCommitAll(repo, "second", "2026-09-11T10:00:00+03:00");
    const second = gitShortHead(repo);
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "fix", "2026-09-12T10:00:00+03:00");
    const requests = [{ projectId: "spa", hashes: [first, second] }];
    const expected = await createCodeSource({ home, store }).startRead().fixCommits(projects, requests, NOW);
    const snapshot = await store.read();
    const initial = snapshot.changes[repoFixKey(repo, first)];
    if (!initial) throw new Error("нет строк первого исправления");
    snapshot.changes[repoFixKey(repo, second)] = initial;
    const changes = { ...snapshot.changes, broken: { full: "deadbee" } };
    await writeFile(join(home, CODE_CACHE_FILE), JSON.stringify({ ...snapshot, version: 3, changes, fixes: {}, checkedAt: {} }));
    const diffHashes: string[] = [];
    const git: GitRunner = (dir, args, input) => {
      if (args.includes("--numstat")) diffHashes.push(...(input ?? "").trim().split("\n"));
      return runGit(dir, args, input);
    };
    const restored = await createCodeSource({ home, store, git }).startRead().fixCommits(projects, requests, NOW);
    expect(restored).toEqual(expected);
    expect(restored.get(projectFixKey("spa", second))).toMatchObject({ lines: 2, testLines: 2, landedAt: "2026-09-12T10:00:00+03:00" });
    expect(diffHashes).toEqual([expect.stringMatching(`^${second}`)]);
  });

  it("сбой подсчёта строк коммита исправления не запоминает его с нулём строк", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "fix", "2026-09-11T10:00:00+03:00");
    const head = gitShortHead(repo);
    const numstatFails: GitRunner = (dir, args, input) => (args.includes("--numstat") ? Promise.resolve(null) : runGit(dir, args, input));
    let git = numstatFails;
    const source = createCodeSource({ home: "/h", git: (dir, args, input) => git(dir, args, input) });
    const request = [{ projectId: "spa", hashes: [head] }];

    expect((await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW)).has(projectFixKey("spa", head))).toBe(false);
    git = runGit;

    expect((await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW)).get(projectFixKey("spa", head))?.lines).toBe(1);
  });

  it("исправление по коммиту старше окна кода, пока его запрашивают, не перечитывается из git", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "давнее исправление", "2026-05-01T10:00:00+03:00");
    const head = gitShortHead(repo);
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const request = [{ projectId: "spa", hashes: [head] }];
    await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW);
    counting.reset();

    const again = await source.startRead().fixCommits([projectOf("spa", [repo])], request, NOW);

    expect(again.has(projectFixKey("spa", head))).toBe(true);
    expect(counting.processes()).toBe(0);
  });

  it("после новых коммитов результат равен полному сканированию, а git читает только новый диапазон", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const old = await fullHead(repo);
    const calls: string[][] = [];
    const recording: GitRunner = (dir, args, input) => {
      calls.push(args);
      return runGit(dir, args, input);
    };
    const source = createCodeSource({ home: "/h", git: recording });
    const projects = [projectOf("spa", [repo])];
    await source.startRead().collect(projects, NOW, "effect");
    await writeFiles(repo, { "src/b.ts": "b\n" });
    gitCommitAll(repo, "second", "2026-09-12T10:00:00+03:00");
    await writeFiles(repo, { "src/a.ts": "a\nc\n" });
    gitCommitAll(repo, "third", "2026-09-13T10:00:00+03:00");
    const range = `${old}..${await fullHead(repo)}`;
    calls.length = 0;

    const updated = await source.startRead().collect(projects, NOW, "effect");

    expect(updated).toEqual(await createCodeSource({ home: "/h" }).startRead().collect(projects, NOW, "effect"));
    const logs = calls.filter((args) => args[0] === "log");
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.filter((args) => !args.includes(range))).toEqual([]);
  });

  it("после commit --amend результат равен полному сканированию", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    await writeFiles(repo, { "src/b.ts": "b\n" });
    gitCommitAll(repo, "second", "2026-09-12T10:00:00+03:00");
    const source = createCodeSource({ home: "/h" });
    const projects = [projectOf("spa", [repo])];
    await source.startRead().collect(projects, NOW, "effect");
    await rm(join(repo, "src/b.ts"));
    await writeFiles(repo, { "src/c.ts": "c\n" });
    gitAmendAll(repo, "2026-09-13T10:00:00+03:00");

    expect(await source.startRead().collect(projects, NOW, "effect")).toEqual(await createCodeSource({ home: "/h" }).startRead().collect(projects, NOW, "effect"));
  });

  it("при смене даты отчёт исключает старые коммиты без повторного чтения истории и изменения снимка", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "на краю окна", "2026-06-21T10:00:00+03:00");
    await writeFiles(repo, { "src/b.ts": "b\n" });
    gitCommitAll(repo, "свежий", "2026-09-10T10:00:00+03:00");
    const onlyRefs: GitRunner = (dir, args, input) => (args[0] === "cat-file" ? runGit(dir, args, input) : Promise.resolve(null));
    let git: GitRunner = runGit;
    const home = await makeTempDir();
    const source = createCodeSource({ home, store: createCodeCacheFile(home), git: (dir, args, input) => git(dir, args, input) });
    const projects = [projectOf("spa", [repo])];
    await source.startRead().collect(projects, NOW, "effect");
    const readSnapshot = () => readFile(join(home, CODE_CACHE_FILE), "utf8");
    const snapshot = await readSnapshot();
    git = onlyRefs;
    const later = new Date(NOW.getTime() + 2 * DAY_MS);

    const fresh = await createCodeSource({ home: "/h" }).startRead().collect(projects, later, "effect");

    expect(await source.startRead().collect(projects, later, "effect")).toEqual(fresh);
    expect(await readSnapshot()).toBe(snapshot);
    expect(fresh.projects[0]?.repos[0]?.commits).toEqual([["src/b.ts"]]);
  });

  it("после перезапуска не попавшее в основную ветку исправление не перепроверяется, пока она не сдвинулась", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "fix", { create: true });
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "fix: b", "2026-09-11T10:00:00+03:00");
    const hash = gitShortHead(repo);
    gitCheckout(repo, "master");
    const cacheRoot = await makeTempDir();
    const projects = [projectOf("spa", [repo])];
    const request = [{ projectId: "spa", hashes: [hash] }];
    await createCodeSource({ home: "/h", store: createCodeCacheFile(cacheRoot) })
      .startRead()
      .fixCommits(projects, request, NOW);
    let landingChecks = 0;
    const countingLanding: GitRunner = (dir, args, input) => {
      if (args.includes("--first-parent")) landingChecks++;
      return runGit(dir, args, input);
    };
    const restarted = createCodeSource({ home: "/h", git: countingLanding, store: createCodeCacheFile(cacheRoot) });

    const unchangedMain = await restarted.startRead().fixCommits(projects, request, NOW);

    expect(unchangedMain.has(projectFixKey("spa", hash))).toBe(true);
    expect(landingChecks).toBe(0);

    await writeFiles(repo, { "src/c.ts": "c\n" });
    gitCommitAll(repo, "main moves", "2026-09-12T10:00:00+03:00");
    await restarted.startRead().fixCommits(projects, request, NOW);

    expect(landingChecks).toBeGreaterThan(0);
  });

  it("файл кэша прежнего формата читается как отсутствующий: полное сканирование без ошибки", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const head = await fullHead(repo);
    const cacheRoot = await makeTempDir();
    const staleCode = { commits: [["src/stale.ts"]], lines: [], units: [] };
    await writeFile(join(cacheRoot, CODE_CACHE_FILE), JSON.stringify({ version: 1, repos: { [repo]: { key: `${head} ${head} ${formatLocalDay(NOW)}`, code: staleCode } }, fixes: {} }), "utf8");
    const errors: unknown[] = [];
    const projects = [projectOf("spa", [repo])];

    const code = await createCodeSource({ home: "/h", store: createCodeCacheFile(cacheRoot), onError: (_kind, error) => errors.push(error) })
      .startRead()
      .collect(projects, NOW, "effect");

    expect(code).toEqual(await createCodeSource({ home: "/h" }).startRead().collect(projects, NOW, "effect"));
    expect(errors).toEqual([]);
  });

  it("слияние ветки, выросшей из ранее слитой ветки с отменённым изменением, даёт то же, что полное сканирование", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "side", { create: true });
    await writeFiles(repo, { "src/x.ts": "x\n" });
    gitCommitAll(repo, "side: x", "2026-09-11T10:00:00+03:00");
    await rm(join(repo, "src/x.ts"));
    gitCommitAll(repo, "side: revert x", "2026-09-11T11:00:00+03:00");
    gitCheckout(repo, "master");
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "main: b", "2026-09-12T10:00:00+03:00");
    gitMergeNoFastForward(repo, "side", "2026-09-13T10:00:00+03:00");
    const source = createCodeSource({ home: "/h" });
    const projects = [projectOf("spa", [repo])];
    await source.startRead().collect(projects, NOW, "effect");
    gitCheckout(repo, "side");
    gitCheckout(repo, "next", { create: true });
    await writeFiles(repo, { "src/z.ts": "z\n" });
    gitCommitAll(repo, "next: z", "2026-09-11T12:00:00+03:00");
    gitCheckout(repo, "master");
    gitMergeNoFastForward(repo, "next", "2026-09-15T10:00:00+03:00");

    expect(await source.startRead().collect(projects, NOW, "effect")).toEqual(await createCodeSource({ home: "/h" }).startRead().collect(projects, NOW, "effect"));
  });

  it("основная ветка переставлена на слияние, где прежняя — второй родитель: единицы изменений как при полном сканировании", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    gitCheckout(repo, "main", { create: true });
    await writeFiles(repo, { "src/b.ts": "b\n" });
    gitCommitAll(repo, "main: b", "2026-09-11T10:00:00+03:00");
    gitCheckout(repo, "master");
    const source = createCodeSource({ home: "/h" });
    const projects = [projectOf("spa", [repo])];
    await source.startRead().collect(projects, NOW, "effect");
    gitCheckout(repo, "feature", { create: true });
    await writeFiles(repo, { "src/c.ts": "c\n" });
    gitCommitAll(repo, "feature: c", "2026-09-12T10:00:00+03:00");
    gitMergeNoFastForward(repo, "main", "2026-09-13T10:00:00+03:00");
    execFileSync("git", ["-C", repo, "branch", "-f", "main", "feature"]);
    gitCheckout(repo, "master");

    expect(await source.startRead().collect(projects, NOW, "effect")).toEqual(await createCodeSource({ home: "/h" }).startRead().collect(projects, NOW, "effect"));
  });

  it("«Код» использует уже начатый расчёт «Эффекта» для того же коммита", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const projects = [projectOf("spa", [repo])];
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const store = createCodeCacheFile(await makeTempDir());
    await createCodeSource({ home: "/h", store }).startRead().collect(projects, NOW, "effect");
    await writeFiles(repo, { "a.ts": "a\nb\nc\n" });
    gitCommitAll(repo, "next", "2026-09-11T10:00:00+03:00");

    const started: PromiseWithResolvers<void> = Promise.withResolvers();
    const held = heldNumstat();
    let histories = 0;
    const git: GitRunner = (dir, args, input) => {
      if (args.includes("--numstat")) {
        histories++;
        started.resolve();
      }
      return held.git(dir, args, input);
    };
    const source = createCodeSource({ home: "/h", git, store });
    const activity = source.startRead().collect(projects, NOW, "activity");
    try {
      await started.promise;
      const code = await source.startRead().collect(projects, NOW, "code");
      expect(code.projects[0]?.repos[0]?.lines).toEqual([{ path: "a.ts", lines: 3 }]);
    } finally {
      held.release();
      await source.drain();
    }
    expect((await activity).projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([2, 1]);
    expect(histories).toBe(1);
  });

  it("«Эффект» следует за основной веткой без ожидания «Кода», в том числе при откате", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const projects = [projectOf("spa", [repo])];
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const started: PromiseWithResolvers<void> = Promise.withResolvers();
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    let hold = false;
    const git: GitRunner = async (dir, args, input) => {
      if (hold && args[0] === "grep") {
        started.resolve();
        await gate.promise;
      }
      return runGit(dir, args, input);
    };
    const store = createCodeCacheFile(await makeTempDir());
    const source = createCodeSource({ home: "/h", git, store });
    const activity = async () => (await source.startRead().collect(projects, NOW, "activity")).projects[0]?.repos[0]?.units.map(({ lines }) => lines);
    await source.startRead().collect(projects, NOW, "effect");
    gitCheckout(repo, "feature", { create: true });
    await writeFiles(repo, { "a.ts": "a\nb\nc\n" });
    gitCommitAll(repo, "feature", "2026-09-11T10:00:00+03:00");
    hold = true;
    try {
      expect(await activity()).toEqual([1]);
      await source.drain();
      execFileSync("git", ["-C", repo, "branch", "-f", "master", "feature"]);
      const code = source.startRead().collect(projects, NOW, "code");
      await started.promise;
      expect(await activity()).toEqual([2, 1]);
      execFileSync("git", ["-C", repo, "branch", "-f", "master", "master^"]);
      expect(await activity()).toEqual([1]);
      gate.resolve();
      expect((await code).projects[0]?.repos[0]?.lines).toEqual([{ path: "a.ts", lines: 3 }]);
    } finally {
      gate.resolve();
      await source.drain();
    }
    const restarted = createCodeSource({ home: "/h", store });
    const updated = (await restarted.startRead().collect(projects, NOW, "effect")).projects[0]?.repos[0];
    expect(updated?.units.map(({ lines }) => lines)).toEqual([1]);
    expect(updated?.lines).toEqual([{ path: "a.ts", lines: 3 }]);
  });

  it("«Код» доступен до подсчёта строк, а «Эффект» получает полный результат того же снимка Git", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    const projects = [projectOf("spa", [repo])];
    const { git, release } = heldNumstat();
    const store = createCodeCacheFile(await makeTempDir());
    const source = createCodeSource({ home: "/h", git, store });
    const read = source.startRead();
    await read.stateKey(projects);
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "second", "2026-09-11T10:00:00+03:00");

    const effect = read.collect(projects, NOW, "effect");
    try {
      const code = await read.collect(projects, NOW, "code");
      expect(code.projects[0]?.repos[0]?.lines).toEqual([{ path: "src/a.ts", lines: 1 }]);
      const updated = await source.startRead().collect(projects, NOW, "effect");
      expect(updated.projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([1, 1]);
    } finally {
      release();
    }
    expect((await effect).projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([1]);
    await source.drain();
    expect((await store.read()).repos[repo]?.head).toBe(await fullHead(repo));
  });

  it("пока считается эффект, каждый запрос «Кода» видит своё окно, а после остановки полный результат остаётся на диске", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "на краю окна", "2026-06-21T10:00:00+03:00");
    const projects = [projectOf("spa", [repo])];
    const { git, release } = heldNumstat();
    const store = createCodeCacheFile(await makeTempDir());
    const source = createCodeSource({ home: "/h", store, git });
    try {
      const first = await source.startRead().collect(projects, NOW, "code");
      const later = await source.startRead().collect(projects, new Date(NOW.getTime() + 2 * DAY_MS), "code");
      expect(first.projects[0]?.repos[0]?.commits).toEqual([["src/a.ts"]]);
      expect(later.projects[0]?.repos[0]?.commits).toEqual([]);
    } finally {
      release();
      await source.drain();
    }
    const onlyRefs: GitRunner = (dir, args, input) => (args[0] === "cat-file" ? runGit(dir, args, input) : Promise.resolve(null));
    const restarted = createCodeSource({ home: "/h", store, git: onlyRefs });
    const effect = await restarted.startRead().collect(projects, NOW, "effect");
    expect(effect.projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([1]);
  });

  it("запрос с более ранней границей видит старый коммит и во время нового расчёта, и после него", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\n" });
    gitCommitAll(repo, "на краю окна", "2026-06-21T10:00:00+03:00");
    const projects = [projectOf("spa", [repo])];
    const { git, release } = heldNumstat();
    const source = createCodeSource({ home: "/h", git });
    const commitsAt = async (now: Date) => (await source.startRead().collect(projects, now, "code")).projects[0]?.repos[0]?.commits;
    try {
      expect(await commitsAt(new Date(NOW.getTime() + 2 * DAY_MS))).toEqual([]);
      expect(await commitsAt(NOW)).toEqual([["src/a.ts"]]);
    } finally {
      release();
      await source.drain();
    }
    expect(await commitsAt(NOW)).toEqual([["src/a.ts"]]);
    await source.drain();
  });

  it("более ранний запрос «Эффекта» дочитывает своё окно без пересчёта файлов", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "a.ts": "a\n" });
    gitCommitAll(repo, "на краю окна", "2026-06-21T10:00:00+03:00");
    const projects = [projectOf("spa", [repo])];
    const counting = countingGit();
    const source = createCodeSource({ home: "/h", git: counting.git });
    const read = source.startRead();
    await read.collect(projects, new Date(NOW.getTime() + 2 * DAY_MS), "code");
    await source.drain();
    counting.reset();
    const activity = await read.collect(projects, NOW, "activity");
    await source.drain();
    expect(activity.projects[0]?.repos[0]?.units.map(({ lines }) => lines)).toEqual([1]);
    expect(counting.processes()).toBe(1);
  });

  it("ключ состояния — один процесс git на репозиторий", async () => {
    const repos = [await makeGitRepo(await makeTempDir(), "a"), await makeGitRepo(await makeTempDir(), "b")];
    for (const repo of repos) {
      await writeFiles(repo, { "src/a.ts": "a\n" });
      gitCommitAll(repo, "init", "2026-09-10T10:00:00+03:00");
    }
    const counting = countingGit();

    await createCodeSource({ home: "/h", git: counting.git })
      .startRead()
      .stateKey([projectOf("spa", repos)]);

    expect(counting.processes()).toBe(2);
  });
});
