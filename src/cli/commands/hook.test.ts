import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { NBSP } from "../../core/i18n/plural";
import { qualityReport } from "../../core/stats/quality/quality-report";
import { reportContext } from "../../core/stats/scope";
import * as fileLock from "../../core/store/file-lock";
import { JOURNAL_FILE, readJournal } from "../../core/store/journal";
import { loadBacklog } from "../../core/store/load";
import { SIGNALS_SHOWN_FILE } from "../../core/store/signals-shown";
import { gitAddWorktree, gitCommitAll, writeFiles } from "../../core/store/testing/temp-dirs";
import { writeSettings } from "../../core/store/settings";
import { EXIT } from "../io";
import { makeCliSandbox } from "../testing/cli-harness";
import { failOnPathError } from "../../core/store/testing/path-errors";

vi.mock("../../core/store/file-lock", async (importOriginal) => (await import("../../core/store/testing/lock-wait")).fileLockWithShortWait(await importOriginal<typeof import("../../core/store/file-lock")>()));

async function changedTaskSandbox() {
  const sandbox = await makeCliSandbox();
  await writeFiles(sandbox.repo, { "src/a.ts": "1\n" });
  gitCommitAll(sandbox.repo, "Начало", "2026-09-16T10:00:00Z");
  await sandbox.run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
  await writeFile(join(sandbox.repo, "src/a.ts"), "2\n");
  gitCommitAll(sandbox.repo, "Поправить таймаут", "2026-09-18T10:00:00Z");
  return sandbox;
}

const EXPECTED_REASON = "Беклог spa: после последней проверки менялся код задач — SPA-1 (изменён src/a.ts). Перепроверь их по скиллу backlog, раздел «Перепроверить задачи».";

describe("backlog hook stop", () => {
  it("просит перепроверить задачи, чей код менялся", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Поправить таймаут", "2026-09-18T10:00:00Z");
    const event = (active: boolean) => JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: active });

    const blocked = await run(["hook", "stop"], { stdin: event(false) });

    expect(blocked.code).toBe(EXIT.ok);
    expect(JSON.parse(blocked.out)).toEqual({
      decision: "block",
      reason: "Беклог spa: после последней проверки менялся код задач — SPA-1 (изменён src/a.ts). Перепроверь их по скиллу backlog, раздел «Перепроверить задачи».",
    });
    expect((await run(["hook", "stop"], { stdin: event(true) })).out).toBe("");

    const journal = await readJournal(join(root, "spa"), "spa");
    expect(journal.events).toContainEqual(expect.objectContaining({ kind: "candidate", mode: "changed", via: "check" }));
  });

  it("молчит с кодом 0, если каталога сессии уже нет (агент удалил свой worktree)", async () => {
    const { run, home } = await makeCliSandbox();

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: join(home, "projects/removed-worktree") }) });

    expect(result).toMatchObject({ code: EXIT.ok, out: "", err: "" });
  });

  it.skipIf(process.platform === "win32")("каталог сессии под нечитаемым родителем не валит хук: каталог назван в предупреждении, код 0 (на Windows chmod не закрывает каталог)", async () => {
    const { run, home } = await makeCliSandbox();
    const locked = join(home, "locked");
    const cwd = join(locked, "session");
    await mkdir(cwd, { recursive: true });
    await chmod(locked, 0o000);
    onTestFinished(() => chmod(locked, 0o700));

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd }) });

    expect(result).toMatchObject({ code: EXIT.ok, out: "" });
    expect(result.err).toContain(`Не удалось прочитать ${cwd}, он пропущен: EACCES`);
    expect(result.err).not.toContain("не выполнена");
  });

  it.skipIf(process.platform === "win32")("нечитаемый репозиторий проекта, стоящий в списке раньше читаемого, предупреждается один раз (на Windows chmod не закрывает каталог)", async () => {
    const { run, repo, root, home } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Таймаут"]);
    const locked = join(home, "locked");
    const unreadableRepo = join(locked, "spa");
    await mkdir(unreadableRepo, { recursive: true });
    await chmod(locked, 0o000);
    onTestFinished(() => chmod(locked, 0o700));
    const projectPath = join(root, "spa", "project.md");
    await writeFile(projectPath, (await readFile(projectPath, "utf8")).replace(/repos:.*\n(\s+- .*\n)*/, `repos:\n  - ${unreadableRepo}\n  - ${repo}\n`));

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: repo }) });

    expect(result.code).toBe(EXIT.ok);
    expect(result.err.split("\n").filter((line) => line.includes(unreadableRepo))).toHaveLength(1);
  });

  it("сбой чтения беклога не валит хук: предупреждение в stderr и код 0, чтобы Windows не показывал ошибку хука", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Таймаут"]);
    await rm(join(root, "spa", "project.md"));
    await mkdir(join(root, "spa", "project.md"));

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: repo }) });

    expect(result).toMatchObject({ code: EXIT.ok, out: "" });
    expect(result.err).toContain("EISDIR");
  });

  it("в git worktree вне основного репозитория видит правку, закоммиченную в этом worktree", async () => {
    const { run, repo, home } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    const worktree = join(home, "projects/spa-feature");
    gitAddWorktree(repo, worktree, "feature");
    await writeFile(join(worktree, "src/a.ts"), "2\n");
    gitCommitAll(worktree, "Поправить таймаут", "2026-09-18T10:00:00Z");

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: worktree, hook_event_name: "Stop", stop_hook_active: false }) });

    expect(JSON.parse(result.out)).toMatchObject({ decision: "block", reason: expect.stringContaining("SPA-1") });
  });

  it("молчит в репозитории, чей project.md сломан, а не проверяет задачи проекта родительского каталога", async () => {
    const { run, repo, root } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });
    await writeFiles(root, { "spa/project.md": "---\nname: spa\nprefix: SPA\nrepos: [~/projects]\n---\n", "inner/project.md": "repos: [~/projects/spa]\n" });

    expect(await run(["hook", "stop"], { stdin: event })).toEqual({ code: EXIT.ok, out: "", err: "" });
  });

  it("молчит, если событие не разобрать, у каталога нет проекта или кандидатов нет", async () => {
    const { run, repo, home } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "X"]);

    for (const stdin of ["не json", "{}", JSON.stringify({ cwd: home }), JSON.stringify({ cwd: repo })]) {
      expect(await run(["hook", "stop"], { stdin })).toEqual({ code: EXIT.ok, out: "", err: "" });
    }
    expect((await run(["hook", "start"])).code).toBe(EXIT.invalid);
  });

  it("показывает новую тревогу раз в день, без блокировки", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Упало", "--priority", "critical"], { now: new Date(2026, 8, 1, 10) });
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const first = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 17, 10) });
    const again = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 17, 18) });
    const nextDay = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 18, 10) });

    expect(JSON.parse(first.out)).toEqual({ systemMessage: `Беклог spa: Срочные задачи ждут дольше 7${NBSP}дней: 1` });
    expect(again.out).toBe("");
    expect(JSON.parse(nextDay.out)).toEqual({ systemMessage: `Беклог spa: Срочные задачи ждут дольше 7${NBSP}дней: 1` });
    expect(JSON.parse(await readFile(join(root, "spa", SIGNALS_SHOWN_FILE), "utf8"))).toEqual({ "urgent-stale": "2026-09-18" });
  });

  it("вместе с кандидатами — и блокировка, и сообщение", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-01T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Упало", "--priority", "critical", "--source", "src/a.ts:1"], { now: new Date("2026-09-01T10:00:00Z") });
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-16T10:00:00Z");
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const result = JSON.parse((await run(["hook", "stop"], { stdin })).out) as Record<string, string>;

    expect(result.decision).toBe("block");
    expect(result.systemMessage).toBe(`Беклог spa: Срочные задачи ждут дольше 7${NBSP}дней: 1`);
  });

  it("занятая память сессии не отменяет блокировку: код 0, решение напечатано, предупреждение в stderr", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    await writeFile(join(root, "spa", "..candidates-shown.json.lock"), "другой хук");

    const result = await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false }) });

    expect(result.code).toBe(EXIT.ok);
    expect(JSON.parse(result.out)).toMatchObject({ decision: "block" });
    expect(result.err).toContain("Не удалось запомнить показанные задачи сессии");
  });

  it("нечитаемый журнал не роняет хук: тревог нет, предупреждение в stderr", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Упало", "--priority", "critical"], { now: new Date("2026-09-01T10:00:00Z") });
    await rm(join(root, "spa", "journal.jsonl"));
    await mkdir(join(root, "spa", "journal.jsonl"));
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const result = await run(["hook", "stop"], { stdin });

    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toBe("");
    expect(result.err).toContain("Не удалось посчитать тревоги");
  });

  it("задачи с низким приоритетом не останавливают сессию: уведомление раз в день, полный check их видит", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n", "src/b.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Мелочь про форматирование", "--priority", "low", "--source", "src/a.ts:1"], { now: new Date("2026-09-16T11:00:00Z") });
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-17T10:00:00Z");
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const first = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 18, 10) });
    const again = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 18, 12) });

    expect(JSON.parse(first.out)).toEqual({ systemMessage: `Беклог spa: Код менялся у 1${NBSP}задачи с низким приоритетом — перепроверьте при случае («почисти беклог»)` });
    expect(again.out).toBe("");
    expect((await run(["check"])).out).toContain("SPA-1");

    await run(["new", "--category", "bug", "--title", "Важная ошибка загрузки", "--priority", "high", "--source", "src/b.ts:1"], { now: new Date("2026-09-16T11:00:00Z") });
    await writeFile(join(repo, "src/b.ts"), "2\n");
    gitCommitAll(repo, "Правка b", "2026-09-17T11:00:00Z");

    const mixed = JSON.parse((await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 18, 14) })).out) as Record<string, string>;

    expect(mixed.decision).toBe("block");
    expect(mixed.reason).toContain("SPA-2");
    expect(mixed.reason).not.toContain("SPA-1");
  });

  it("задача с source без строки не останавливает сессию из-за правки файла, полный check её видит", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Хранилище профиля не сбрасывается при выходе", "--source", "src/a.ts"], { now: new Date("2026-09-16T11:00:00Z") });
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-17T10:00:00Z");
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const hook = await run(["hook", "stop"], { stdin, now: new Date(2026, 8, 18, 10) });

    expect(hook.out).toBe("");
    expect((await run(["check"])).out).toContain("SPA-1");
  });

  it("в одной сессии задача называется один раз, в новой — снова", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    const event = (session: string) => JSON.stringify({ session_id: session, cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const first = await run(["hook", "stop"], { stdin: event("s1") });
    const second = await run(["hook", "stop"], { stdin: event("s1") });
    const nextSession = await run(["hook", "stop"], { stdin: event("s2") });

    expect(JSON.parse(first.out).decision).toBe("block");
    expect(second.out).toBe("");
    expect(JSON.parse(nextSession.out).decision).toBe("block");
  });

  it("повторное удаление после восстановления и verify снова останавливает ту же сессию", async () => {
    const { run, repo } = await changedTaskSandbox();
    const file = join(repo, "src/a.ts");
    const stop = async () => (await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: "s", cwd: repo }) })).out;
    const verify = (ms: number) => run(["verify", "SPA-1"], { now: new Date(Date.parse("2026-09-19T10:00:00Z") + ms) });
    expect((await verify(10)).code).toBe(EXIT.ok);
    await rm(file);
    expect(await stop()).toContain("нет файла src/a.ts");
    expect(await stop()).toBe("");
    await writeFile(file, "2\n");
    expect((await verify(500)).code).toBe(EXIT.ok);
    await rm(file);
    expect(await stop()).toContain("нет файла src/a.ts");
    expect(await stop()).toBe("");
  });

  it("задачу подтвердили, потом её код снова изменили — в той же сессии она называется снова, и снова один раз", async () => {
    const { run, repo } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const beforeVerify = await run(["hook", "stop"], { stdin: event });
    const verified = await run(["verify", "SPA-1"], { now: new Date("2026-09-19T10:00:00Z") });
    const afterVerify = await run(["hook", "stop"], { stdin: event });
    await writeFile(join(repo, "src/a.ts"), "3\n");
    gitCommitAll(repo, "Снова поправить таймаут", "2026-09-20T10:00:00Z");
    const afterNewEdit = await run(["hook", "stop"], { stdin: event });
    const nextTurn = await run(["hook", "stop"], { stdin: event });

    expect(beforeVerify.out).toContain("SPA-1");
    expect(verified.code).toBe(EXIT.ok);
    expect(afterVerify.out).toBe("");
    expect(afterNewEdit.out).toContain("SPA-1");
    expect(nextTurn.out).toBe("");
  });

  it("строки задачи изменили ещё раз, не подтверждая её, — новое состояние кода называется снова, прежнее не повторяется", async () => {
    const { run, repo } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const first = await run(["hook", "stop"], { stdin: event });
    const sameCode = await run(["hook", "stop"], { stdin: event });
    await writeFile(join(repo, "src/a.ts"), "3\n");
    gitCommitAll(repo, "Снова поправить таймаут", "2026-09-20T10:00:00Z");
    const editedAgain = await run(["hook", "stop"], { stdin: event });

    expect(first.out).toContain("SPA-1");
    expect(sameCode.out).toBe("");
    expect(editedAgain.out).toContain("SPA-1");
  });

  it("у названной, но не подтверждённой задачи строки сдвинулись и поправили соседние, а её строки те же — снова она не называется", async () => {
    const { run, repo } = await makeCliSandbox();
    const lines = Array.from({ length: 20 }, (_, index) => `export const value${index + 1} = ${index + 1};`);
    await writeFiles(repo, { "src/a.ts": `${lines.join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:10"]);
    const edited = lines.with(9, "export const value10 = 100;");
    await writeFiles(repo, { "src/a.ts": `${edited.join("\n")}\n` });
    gitCommitAll(repo, "Поправить строку задачи", "2026-09-18T10:00:00Z");
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const named = await run(["hook", "stop"], { stdin: event });
    await writeFiles(repo, { "src/a.ts": `${["export const added = 0;", ...edited.with(13, "export const value14 = 140;")].join("\n")}\n` });
    gitCommitAll(repo, "Строка выше и правка поодаль", "2026-09-19T10:00:00Z");
    const afterShift = await run(["hook", "stop"], { stdin: event });

    expect(named.out).toContain("SPA-1");
    expect(afterShift.out).toBe("");
  });

  it("после подтверждений код вернули к состоянию, которое уже называлось, — задача называется снова", async () => {
    const { run, repo } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });
    const commitLine = async (text: string, isoDate: string) => {
      await writeFile(join(repo, "src/a.ts"), `${text}\n`);
      gitCommitAll(repo, `Таймаут ${text}`, isoDate);
    };

    await run(["hook", "stop"], { stdin: event });
    await run(["verify", "SPA-1"], { now: new Date("2026-09-19T10:00:00Z") });
    await commitLine("3", "2026-09-20T10:00:00Z");
    await run(["hook", "stop"], { stdin: event });
    await run(["verify", "SPA-1"], { now: new Date("2026-09-21T10:00:00Z") });
    await commitLine("2", "2026-09-22T10:00:00Z");
    const backToNamedCode = await run(["hook", "stop"], { stdin: event });

    expect(backToNamedCode.out).toContain("SPA-1");
  });

  it("сессии в основном репозитории и в worktree с другим текстом строки задачи называют её по разу и не будят друг друга своими подтверждениями", async () => {
    const { run, repo, home } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    const worktree = join(home, "projects/spa-feature");
    gitAddWorktree(repo, worktree, "feature");
    await writeFile(join(worktree, "src/a.ts"), "2\n");
    gitCommitAll(worktree, "Поправить таймаут", "2026-09-18T10:00:00Z");
    const stop = async (session: string, cwd: string) => (await run(["hook", "stop"], { stdin: JSON.stringify({ session_id: session, cwd, hook_event_name: "Stop", stop_hook_active: false }) })).out;

    const inWorktree = await stop("w", worktree);
    await run(["verify", "SPA-1"], { cwd: worktree, now: new Date("2026-09-19T10:00:00Z") });
    const inMain = await stop("m", repo);
    await run(["verify", "SPA-1"], { cwd: repo, now: new Date("2026-09-19T11:00:00Z") });
    const inWorktreeAgain = await stop("w", worktree);

    expect(inWorktree).toContain("SPA-1");
    expect(inMain).toContain("SPA-1");
    expect(inWorktreeAgain).toBe("");
  });

  it("задачи, не поместившиеся в причину, называются в следующем ходе той же сессии", async () => {
    const { run, repo } = await makeCliSandbox();
    const longDirectory = "deeply-nested-feature-directory/".repeat(4);
    const paths = Array.from({ length: 5 }, (_, index) => `src/${longDirectory}module-${index}/very-long-file-name.ts`);
    const ids = paths.map((_, index) => `SPA-${index + 1}`);
    await writeFiles(repo, Object.fromEntries(paths.map((path) => [path, "1\n"])));
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    for (const path of paths) await run(["new", "--force", "--category", "bug", "--title", path, "--source", `${path}:1`]);
    await writeFiles(repo, Object.fromEntries(paths.map((path) => [path, "2\n"])));
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });
    const stop = async () => (await run(["hook", "stop"], { stdin: event })).out;
    const namedByTurn: string[][] = [];
    for (let out = await stop(); out !== "" && namedByTurn.length < ids.length; out = await stop()) {
      const { reason } = JSON.parse(out) as { reason: string };
      namedByTurn.push(ids.filter((id) => reason.includes(`${id} (`)));
    }

    expect(namedByTurn.length).toBeGreaterThan(1);
    expect(namedByTurn.flat().sort()).toEqual([...ids].sort());
  });

  it("параллельные сессии помнят сказанное независимо друг от друга", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    const event = (session: string) => JSON.stringify({ session_id: session, cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    await run(["hook", "stop"], { stdin: event("s1") });
    await run(["hook", "stop"], { stdin: event("s2") });

    expect((await run(["hook", "stop"], { stdin: event("s1") })).out).toBe("");
    expect((await run(["hook", "stop"], { stdin: event("s2") })).out).toBe("");
  });

  it("файл памяти сессий не копит сессии старше недели", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    const event = (session: string) => JSON.stringify({ session_id: session, cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    await run(["hook", "stop"], { stdin: event("old"), now: new Date(2026, 8, 18, 10) });
    await run(["hook", "stop"], { stdin: event("new"), now: new Date(2026, 8, 26, 10) });

    const stored = JSON.parse(await readFile(join(root, "spa/.candidates-shown.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual(["new"]);
  });

  it("без session_id в событии глушения нет", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Правка", "2026-09-18T10:00:00Z");
    const stdin = JSON.stringify({ cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    expect(JSON.parse((await run(["hook", "stop"], { stdin })).out).decision).toBe("block");
    expect(JSON.parse((await run(["hook", "stop"], { stdin })).out).decision).toBe("block");
  });

  it("на языке en причина блокировки — на английском, с маркером Backlog", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeSettings(root, { language: "en" }, failOnPathError);
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Start", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Timeout", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Fix timeout", "2026-09-18T10:00:00Z");
    const stdin = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false });

    const blocked = await run(["hook", "stop"], { stdin });

    const reason = (JSON.parse(blocked.out) as { reason: string }).reason;
    expect(reason.startsWith("Backlog spa:")).toBe(true);
    expect(reason).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("Codex получает ответ о кандидате, его модель остаётся в журнале", async () => {
    const { run, repo, root } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", turn_id: "t1", cwd: repo, hook_event_name: "Stop", stop_hook_active: false, model: "gpt-5" });

    const result = await run(["hook", "stop", "--agent", "codex"], { stdin: event });

    expect(result.code).toBe(EXIT.ok);
    expect(JSON.parse(result.out)).toEqual({ decision: "block", reason: EXPECTED_REASON });
    const journal = await readJournal(join(root, "spa"), "spa");
    expect(journal.events).toContainEqual(expect.objectContaining({ kind: "candidate", task: "SPA-1", model: "gpt-5" }));
  });

  it("два одновременных Stop-хука от разных моделей дают одного кандидата в отчёте качества", async () => {
    const { run, repo, root } = await changedTaskSandbox();
    const dir = join(root, "spa");
    const journalPath = join(dir, JOURNAL_FILE);
    const models = { claude: "claude-opus-5", codex: "gpt-6.2-sol" };
    const hooks = Object.entries(models);
    const { promise: bothAtJournal, resolve: release }: PromiseWithResolvers<void> = Promise.withResolvers();
    let arrivals = 0;
    const { withWriteLock } = await vi.importActual<typeof fileLock>("../../core/store/file-lock");
    const lock = vi.spyOn(fileLock, "withWriteLock").mockImplementation(async (path, action, options) => {
      if (path === journalPath) {
        if (++arrivals === hooks.length) release();
        await bothAtJournal;
      }
      return withWriteLock(path, action, options);
    });
    const journalDeadline = new Promise<"timeout">((resolve) => {
      AbortSignal.timeout(3_000).addEventListener("abort", () => resolve("timeout"), { once: true });
    });
    const running = hooks.map(async ([agent, model]) => {
      const response = await run(["hook", "stop", "--agent", agent], {
        stdin: JSON.stringify({ session_id: agent, turn_id: "t1", cwd: repo, hook_event_name: "Stop", stop_hook_active: false, model }),
      });
      if (arrivals < hooks.length) throw new Error(`${agent} завершил Stop до барьера журнала (${arrivals}/${hooks.length}): ${JSON.stringify(response)}`);
      expect(response.code).toBe(EXIT.ok);
      expect(JSON.parse(response.out)).toEqual({ decision: "block", reason: EXPECTED_REASON });
    });
    const completed = Promise.all(running);
    onTestFinished(async () => {
      release();
      await Promise.race([Promise.allSettled(running), journalDeadline]);
      lock.mockRestore();
    });

    if ((await Promise.race([bothAtJournal, completed, journalDeadline])) === "timeout") {
      throw new Error(`Stop-хуки не дошли до барьера журнала (${arrivals}/${hooks.length})`);
    }
    await completed;

    const now = new Date("2026-09-18T12:00:00Z");
    expect((await run(["verify", "SPA-1"], { now })).code).toBe(EXIT.ok);
    const journal = await readJournal(dir, "spa");
    const { tasks } = await loadBacklog(root);
    const report = qualityReport(reportContext({ tasks, journals: [journal], projectId: "spa", now }), []);
    const counts = { candidates: 1, verified: 1, open: 0 };

    expect(report.accuracy.find(({ evidence }) => evidence === "total")).toMatchObject(counts);
    const events = journal.events.filter((event) => event.kind === "candidate");
    expect(events).toHaveLength(1);
    const model = events[0]?.model;
    expect(Object.values(models)).toContain(model);
    expect(report.modelAccuracy).toMatchObject([{ model, ...counts }]);
  });

  it("Cursor получает follow-up и не зацикливается на своём же follow-up", async () => {
    const { run, repo } = await changedTaskSandbox();
    const event = (loopCount: number, generation: string) =>
      JSON.stringify({ conversation_id: "c", generation_id: generation, workspace_roots: [repo], status: "completed", loop_count: loopCount, hook_event_name: "stop" });

    const first = await run(["hook", "stop", "--agent", "cursor"], { stdin: event(0, "g1") });

    expect(JSON.parse(first.out)).toEqual({ followup_message: EXPECTED_REASON });
    expect((await run(["hook", "stop", "--agent", "cursor"], { stdin: event(1, "g2") })).out).toBe("");
  });

  it("Cursor молчит, если ход прерван, и если событие без каталога", async () => {
    const { run, repo } = await changedTaskSandbox();
    const aborted = JSON.stringify({ conversation_id: "c", generation_id: "g1", workspace_roots: [repo], status: "aborted", loop_count: 0 });

    expect(await run(["hook", "stop", "--agent", "cursor"], { stdin: aborted })).toMatchObject({ code: EXIT.ok, out: "" });
    expect(await run(["hook", "stop", "--agent", "cursor"], { stdin: JSON.stringify({ conversation_id: "c" }) })).toMatchObject({ code: EXIT.ok, out: "", err: "" });
  });

  it("плагин и ручной хук в одном ходе: отвечает только один", async () => {
    const { run, repo } = await changedTaskSandbox();
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Готово." });

    const [a, b] = await Promise.all([run(["hook", "stop"], { stdin: event }), run(["hook", "stop"], { stdin: event })]);

    expect([a.out, b.out].filter((out) => out !== "")).toHaveLength(1);
    expect([a.code, b.code]).toEqual([EXIT.ok, EXIT.ok]);
  });

  it("два хода одной сессии с одинаковым последним ответом: второй ход тоже говорит о новой правке", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n", "src/b.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Утечка", "--source", "src/b.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Поправить таймаут", "2026-09-18T10:00:00Z");
    const event = JSON.stringify({ session_id: "s", cwd: repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Готово." });

    const first = await run(["hook", "stop"], { stdin: event, now: new Date("2026-09-18T11:00:00Z") });
    await writeFile(join(repo, "src/b.ts"), "2\n");
    gitCommitAll(repo, "Поправить утечку", "2026-09-18T11:01:00Z");
    const second = await run(["hook", "stop"], { stdin: event, now: new Date("2026-09-18T11:05:00Z") });

    expect(JSON.parse(first.out).reason).toContain("SPA-1");
    expect(JSON.parse(second.out).reason).toContain("SPA-2");
  });

  it("неизвестный агент — ошибка использования с именем агента", async () => {
    const { run } = await makeCliSandbox();

    const result = await run(["hook", "stop", "--agent", "gemini"], { stdin: "{}" });

    expect(result.code).toBe(EXIT.invalid);
    expect(result.err).toContain("gemini");
  });
});
