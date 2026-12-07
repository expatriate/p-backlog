import { execFileSync } from "node:child_process";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { formatLocalIso } from "../../core/model/dates";
import { loadBacklog } from "../../core/store/load";
import { readJournal } from "../../core/store/journal";
import { gitCheckout, gitCommitAll, withForwardSlashes, writeFiles } from "../../core/store/testing/temp-dirs";
import { EXIT } from "../io";
import { makeCliSandbox } from "../testing/cli-harness";

describe("backlog verify", () => {
  it("подтверждённая задача перестаёт быть кандидатом, --source переносит место", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    await writeFile(join(repo, "src/a.ts"), "2\n");
    gitCommitAll(repo, "Поправить соседнее", "2026-09-17T15:00:00Z");
    expect((await run(["check"])).code).toBe(EXIT.needsReview);

    const verifiedAt = new Date("2026-09-17T16:00:00Z");
    const result = await run(["verify", "SPA-1", "--source", "src/a.ts:2"], { now: verifiedAt });

    expect(result).toMatchObject({ code: EXIT.ok, out: "SPA-1: подтверждена, source → src/a.ts:2" });
    const task = (await loadBacklog(root)).tasks.find((candidate) => candidate.id === "SPA-1");
    expect(task).toMatchObject({ source: "src/a.ts:2", verified: formatLocalIso(verifiedAt) });
    expect((await run(["check"])).out).toBe("Беклог в порядке");
  });

  it("отказывает закрытой и неизвестной задаче, пустому --source", async () => {
    const { run } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "X"]);
    await run(["status", "SPA-1", "cancelled"]);

    expect((await run(["verify", "SPA-1"])).code).toBe(EXIT.refused);
    expect((await run(["verify", "SPA-40"])).code).toBe(EXIT.notFound);
    expect((await run(["verify", "SPA-1", "--source", " "])).code).toBe(EXIT.invalid);
  });

  it("--source на файл, которого нет в репозитории, отклоняется и не меняет задачу: иначе check сразу назовёт её пропавшей", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    await run(["new", "--category", "bug", "--title", "X", "--source", "src/a.ts:1"]);

    const result = await run(["verify", "SPA-1", "--source", "src/typo.ts:1"]);

    expect(result.code).toBe(EXIT.invalid);
    expect(result.err).toContain("--source src/typo.ts:1: такого файла нет в репозитории проекта");
    const [task] = (await loadBacklog(root)).tasks;
    expect([task?.source, task?.verified]).toEqual(["src/a.ts:1", undefined]);
  });

  it("ветки git не читаются — путь, которого нет на диске, не проверен: verify и new принимают его с предупреждением", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-10T10:00:00+03:00");
    await run(["new", "--category", "bug", "--title", "X", "--source", "src/a.ts:1"]);
    await writeFiles(repo, { ".git/refs/heads/broken": `${"1".repeat(40)}\n` });
    const unchecked = "--source src/typo.ts:1: файла нет на диске, а ветки git прочитать не удалось — путь не проверен";

    const verified = await run(["verify", "SPA-1", "--source", "src/typo.ts:1"]);
    expect(verified.code).toBe(EXIT.ok);
    expect(verified.err).toContain(unchecked);
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-1")?.source).toBe("src/typo.ts:1");
    expect((await run(["new", "--category", "bug", "--title", "Z", "--source", "src/typo.ts:1"])).err).toContain(unchecked);
  });

  it("--source на папку и на файл из другой ветки принимается: check их пропавшими не считает", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n", "src/feature/b.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    gitCheckout(repo, "other", { create: true });
    await writeFiles(repo, { "src/other.ts": "1\n" });
    gitCommitAll(repo, "Ветка", "2026-09-16T11:00:00Z");
    gitCheckout(repo, "-");
    await run(["new", "--category", "bug", "--title", "X", "--source", "src/a.ts:1"]);

    expect((await run(["verify", "SPA-1", "--source", "src/feature"])).code).toBe(EXIT.ok);
    expect((await run(["verify", "SPA-1", "--source", "src/other.ts:1"])).code).toBe(EXIT.ok);
  });

  it("--source на файл из другой ветки принимается и там, где git не доверяет каталогу и ветки не прочитать — с подсказкой про safe.directory", async () => {
    const { run, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    gitCheckout(repo, "other", { create: true });
    await writeFiles(repo, { "src/other.ts": "1\n" });
    gitCommitAll(repo, "Ветка", "2026-09-16T11:00:00Z");
    gitCheckout(repo, "-");
    await run(["new", "--category", "bug", "--title", "X", "--source", "src/a.ts:1"]);
    vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const verified = await run(["verify", "SPA-1", "--source", "src/other.ts:1"]);

    expect(verified.code).toBe(EXIT.ok);
    expect(verified.err).toContain(`Исправление: git config --global --add safe.directory ${withForwardSlashes(repo)}`);
  });

  it("подтверждение пишет в журнал verified, с --source — с новым местом", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n", "src/b.ts": "1\n2\n" });
    await run(["new", "--category", "bug", "--title", "X", "--source", "src/a.ts:1"]);

    await run(["verify", "SPA-1"], { now: new Date("2026-09-17T15:00:00Z") });
    await run(["verify", "SPA-1", "--source", "src/b.ts:2"], { now: new Date("2026-09-17T16:00:00Z") });

    const verified = (await readJournal(join(root, "spa"), "spa")).events.filter((event) => event.kind === "verified");
    expect(verified).toMatchObject([{ via: "cli" }, { via: "cli", source: "src/b.ts:2" }]);
    expect(verified[0]).not.toHaveProperty("source");
  });

  it("new и verify пишут якорь фрагмента; правка вне фрагмента не делает задачу кандидатом", async () => {
    const { run, repo, root } = await makeCliSandbox();
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    await writeFiles(repo, { "src/a.ts": lines.join("\n") });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:3"]);
    expect((await loadBacklog(root)).tasks[0]?.anchor).toMatch(/^[0-9a-f]{12}@1-5\/[0-9a-f]{12}$/);

    await writeFile(join(repo, "src/a.ts"), lines.map((line, index) => (index === 15 ? "changed" : line)).join("\n"));
    gitCommitAll(repo, "Правка далеко от задачи", "2026-09-17T15:00:00Z");

    expect((await run(["check", "--changed"])).out).toBe("Беклог в порядке");

    await writeFile(join(repo, "src/a.ts"), lines.map((line, index) => (index === 2 ? "changed near task" : line)).join("\n"));
    gitCommitAll(repo, "Правка в строках задачи", "2026-09-17T16:00:00Z");
    expect((await run(["check", "--changed"])).code).toBe(EXIT.needsReview);

    await run(["verify", "SPA-1"], { now: new Date("2026-09-17T17:00:00Z") });

    expect((await run(["check", "--changed"])).out).toBe("Беклог в порядке");
  });

  it("подтверждает несколько задач сразу; --source — только с одной", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "A"]);
    await run(["new", "--category", "bug", "--title", "B"]);

    const result = await run(["verify", "SPA-1", "SPA-2"], { now: new Date("2026-09-17T16:00:00Z") });

    expect(result).toMatchObject({ code: EXIT.ok, out: "SPA-1: подтверждена\nSPA-2: подтверждена" });
    expect((await loadBacklog(root)).tasks.every((task) => task.verified !== undefined)).toBe(true);
    expect((await run(["verify", "SPA-1", "SPA-2", "--source", "src/a.ts:1"])).code).toBe(EXIT.invalid);
  });

  it("verify задачи, чья строка ушла за конец файла, снимает якорь, и задача перестаёт быть кандидатом", async () => {
    const { run, repo, root } = await makeCliSandbox();
    const lines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`);
    await writeFiles(repo, { "src/a.ts": `${lines.join("\n")}\n` });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:8"]);
    await writeFile(join(repo, "src/a.ts"), `${lines.slice(0, 3).join("\n")}\n`);
    gitCommitAll(repo, "Укоротить файл", "2026-09-17T15:00:00Z");

    await run(["verify", "SPA-1"], { now: new Date("2026-09-17T16:00:00Z") });

    expect((await loadBacklog(root)).tasks[0]?.anchor).toBeUndefined();
    expect((await run(["check", "--changed"], { now: new Date("2026-09-17T17:00:00Z") })).out).toBe("Беклог в порядке");
  });

  it("verify без --source после сдвига строк переносит source на новое место задачи, а не якорит соседнюю функцию", async () => {
    const { run, repo, root } = await makeCliSandbox();
    const before = ['import { a } from "a";', "", "export function alpha() {", '  return "alpha";', "}", "", "export function beta() {", '  return "v1";', "}", ""].join("\n");
    await writeFiles(repo, { "src/code.ts": before });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Бета", "--source", "src/code.ts:8"]);
    const imports = ['import { b } from "b";', 'import { c } from "c";', 'import { d } from "d";', 'import { e } from "e";'];
    const after = [...imports, before.replace('return "v1"', 'return "v2"')].join("\n");
    await writeFile(join(repo, "src/code.ts"), after);
    gitCommitAll(repo, "Импорты и правка beta", "2026-09-17T15:00:00Z");

    const checked = JSON.parse((await run(["check", "--json"])).out) as { candidates: { source?: string }[] };
    const result = await run(["verify", "SPA-1"], { now: new Date("2026-09-17T16:00:00Z") });

    expect(checked.candidates).toEqual([expect.objectContaining({ source: "src/code.ts:12" })]);
    expect(result.out).toBe("SPA-1: подтверждена, source → src/code.ts:12");
    expect((await loadBacklog(root)).tasks[0]).toMatchObject({ source: "src/code.ts:12", anchor: expect.stringMatching(/@10-13\/[0-9a-f]{12}$/) });
    expect(after.split("\n").slice(9, 13)).toEqual(["", "export function beta() {", '  return "v2";', "}"]);
  });

  const renameCases = ["история доступна", "ссылка Git повреждена", "Git не доверяет каталогу"];
  if (process.platform !== "win32" && process.getuid?.() !== 0) renameCases.push("старый путь недоступен");

  it.each(renameCases)("verify после git mv сохраняет подсказку check без якоря, если %s", async (access) => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "export const value = 1;\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    const created = await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts"]);
    expect(created.code).toBe(EXIT.ok);
    execFileSync("git", ["mv", "src/a.ts", "src/b.ts"], { cwd: repo });
    gitCommitAll(repo, "Переименовать", "2026-09-18T10:00:00Z");
    const now = new Date("2026-09-18T11:00:00Z");
    const brokenRef = ".git/refs/heads/broken";
    const sourceDir = join(repo, "src");
    if (access === "старый путь недоступен") {
      onTestFinished(() => chmod(sourceDir, 0o700));
      await chmod(sourceDir, 0o000);
    }
    if (access === "ссылка Git повреждена") await writeFiles(repo, { [brokenRef]: `${"1".repeat(40)}\n` });
    if (access === "Git не доверяет каталогу") {
      vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
    }

    const verified = await run(["verify", "SPA-1"], { now });

    if (access === "старый путь недоступен") await chmod(sourceDir, 0o700);
    if (access === "ссылка Git повреждена") await rm(join(repo, brokenRef));
    if (access === "Git не доверяет каталогу") vi.unstubAllEnvs();
    expect(verified.code).toBe(EXIT.needsReview);
    expect(verified.err).toContain(access === "история доступна" ? "переименован в src/b.ts" : "не удалось проверить");
    if (access === "Git не доверяет каталогу") expect(verified.err).toContain("safe.directory");
    const [task] = (await loadBacklog(root)).tasks;
    expect(task?.source).toBe("src/a.ts");
    expect(task?.verified).toBeUndefined();
    const checked = await run(["check", "--json"], { now });
    expect(checked.code).toBe(EXIT.needsReview);
    expect(JSON.parse(checked.out)).toMatchObject({ candidates: [{ kind: "source-missing", path: "src/a.ts", renamedTo: "src/b.ts" }] });
  });

  it("verify при недоступном файле кода сохраняет прежний якорь", async () => {
    const { run, repo, root } = await makeCliSandbox();
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "Начало", "2026-09-16T10:00:00Z");
    await run(["new", "--category", "bug", "--title", "Таймаут", "--source", "src/a.ts:1"]);
    const anchor = (await loadBacklog(root)).tasks[0]?.anchor;
    expect(anchor).toMatch(/^[0-9a-f]{12}@/);

    await rm(join(repo, "src/a.ts"));
    await run(["verify", "SPA-1"], { now: new Date("2026-09-17T16:00:00Z") });

    expect((await loadBacklog(root)).tasks[0]?.anchor).toBe(anchor);
  });
});
