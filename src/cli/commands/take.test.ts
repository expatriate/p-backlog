import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { loadBacklog } from "../../core/store/load";
import { gitAddWorktree, makeGitRepo, writeFiles } from "../../core/store/testing/temp-dirs";
import { updateTask } from "../../core/store/testing/update-task";
import { EXIT } from "../io";
import { makeCliSandbox, SANDBOX_NOW } from "../testing/cli-harness";

async function statusOf(root: string, id: string): Promise<string | undefined> {
  return (await loadBacklog(root)).tasks.find((task) => task.id === id)?.status;
}

describe("backlog take", () => {
  it.each([[["SPA-1", "--project", "spa"]], [["--next", "--force"]], [["--path", "src", "--force"]]])("неприменимый флаг %j отклоняет кодом 1, а не игнорирует", async (argv) => {
    const { run } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Первая", "--source", "src/a.ts:1"]);

    expect((await run(["take", ...argv])).code).toBe(EXIT.invalid);
  });

  it("берёт задачу по ID и ставит in-progress, повторный take не падает", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Задача"]);

    const result = await run(["take", "SPA-1"]);

    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toContain("Статус: in-progress");
    expect(await statusOf(root, "SPA-1")).toBe("in-progress");
    expect((await run(["take", "SPA-1"])).code).toBe(EXIT.ok);
  });

  it("отказывает при открытых блокерах, берёт с --force", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Блокер"]);
    await run(["new", "--category", "bug", "--title", "Зависимая", "--blocked-by", "SPA-1"]);

    const refused = await run(["take", "SPA-2"]);

    expect(refused.code).toBe(EXIT.refused);
    expect(refused.err).toContain("SPA-1 — Блокер (backlog)");
    expect(await statusOf(root, "SPA-2")).toBe("backlog");
    expect((await run(["take", "SPA-2", "--force"])).code).toBe(EXIT.ok);
  });

  it("отказывает для закрытой задачи и для эпика, перечисляя открытые задачи эпика", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--title", "Эпик", "--type", "epic"]);
    await run(["new", "--category", "bug", "--title", "Часть", "--epic", "SPA-1"]);
    await updateTask(root, { id: "SPA-2", changes: { status: "cancelled" }, now: SANDBOX_NOW, via: "cli" });
    await run(["new", "--category", "bug", "--title", "Ещё часть", "--epic", "SPA-1"]);

    const epic = await run(["take", "SPA-1"]);

    expect(epic.code).toBe(EXIT.invalid);
    expect(epic.err).toContain("SPA-3 — Ещё часть");
    expect(epic.err).not.toContain("SPA-2");
    expect((await run(["take", "SPA-2"])).code).toBe(EXIT.refused);
    expect((await run(["take", "SPA-9"])).code).toBe(EXIT.notFound);
  });

  it("--next выбирает незаблокированную задачу с высшим приоритетом", async () => {
    const { run, root, home } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Блокер", "--priority", "low"]);
    await run(["new", "--category", "bug", "--title", "Критичная, но заблокирована", "--priority", "critical", "--blocked-by", "SPA-1"]);
    await run(["new", "--category", "bug", "--title", "Высокая", "--priority", "high"]);

    const result = await run(["take", "--next"]);

    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toContain("SPA-3 · Высокая");
    expect(await statusOf(root, "SPA-3")).toBe("in-progress");
    expect((await run(["take", "--next", "--project", "spa"], { cwd: home })).out).toContain("SPA-1 · Блокер");
    expect((await run(["take", "--next"])).code).toBe(EXIT.refused);
    expect((await run(["take", "--next"], { cwd: home })).code).toBe(EXIT.notFound);
    expect((await run(["take", "SPA-1", "--next"])).code).toBe(EXIT.invalid);
  });

  it("--next сначала выдаёт взятую раньше задачу, не тронутую больше суток, и просит её доделать; тронутую недавно не трогает", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Начатая и брошенная", "--priority", "low"]);
    await run(["new", "--category", "bug", "--title", "Взятая только что", "--priority", "medium"]);
    await run(["new", "--category", "bug", "--title", "Новая срочная", "--priority", "critical"]);
    await run(["take", "SPA-1"]);
    await run(["take", "SPA-2"]);
    const twoDaysAgo = new Date(SANDBOX_NOW.getTime() - 2 * 24 * 60 * 60 * 1000);
    await utimes(join(root, "spa", "SPA-1.md"), twoDaysAgo, twoDaysAgo);
    await utimes(join(root, "spa", "SPA-2.md"), SANDBOX_NOW, SANDBOX_NOW);

    const resumed = await run(["take", "--next"]);
    const next = await run(["take", "--next"]);

    expect(resumed.code).toBe(EXIT.ok);
    expect(resumed.out).toContain("SPA-1 · Начатая и брошенная");
    expect(resumed.err).toContain("SPA-1");
    expect(next.out).toContain("SPA-3 · Новая срочная");
  });

  it("две сессии не получают одну брошенную задачу", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Брошенная", "--source", "src/a.ts:1"]);
    await run(["take", "SPA-1"]);
    const old = new Date("2026-01-01");
    await utimes(join(root, "spa", "SPA-1.md"), old, old);
    const results = await Promise.all([run(["take", "--next"]), run(["take", "--next"])]);
    expect(results.filter((result) => result.out.includes("SPA-1"))).toHaveLength(1);
    expect((await run(["take", "--path", "src"])).code).toBe(EXIT.notFound);
  });

  it("пустой --path не захватывает все задачи", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Первая", "--source", "src/a.ts:1"]);
    expect((await run(["take", "--path", ""])).code).toBe(EXIT.invalid);
    expect(await statusOf(root, "SPA-1")).toBe("backlog");
  });

  it("--next без задач в очереди — «не найдено», даже если уже взятая задача ждёт блокер", async () => {
    const { run } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Блокер"]);
    await run(["new", "--category", "bug", "--title", "Взята в обход блокера", "--blocked-by", "SPA-1"]);
    await run(["take", "SPA-1"]);
    await run(["take", "SPA-2", "--force"]);

    expect((await run(["take", "--next"])).code).toBe(EXIT.notFound);
  });

  it("--path берёт все открытые задачи внутри пути, заблокированные пропускает", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Первая в stats", "--source", "src/web/stats/A.tsx:3"]);
    await run(["new", "--category", "bug", "--title", "Вторая в stats", "--source", "src/web/stats/B.tsx:9"]);
    await run(["new", "--category", "bug", "--title", "Заблокированная в stats", "--source", "src/web/stats/C.tsx:1", "--blocked-by", "SPA-4"]);
    await run(["new", "--category", "bug", "--title", "Где-то ещё", "--source", "src/web/list/L.tsx:1"]);

    const result = await run(["take", "--path", "./src/web/stats/"]);

    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toContain("Первая в stats");
    expect(result.out).toContain("Вторая в stats");
    expect(result.out).toContain("\n---\n");
    expect(result.err).toContain("SPA-3 заблокирована открытыми задачами");
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2"), await statusOf(root, "SPA-3"), await statusOf(root, "SPA-4")]).toEqual(["in-progress", "in-progress", "backlog", "backlog"]);
    expect(await run(["take", "--path", "src/server"])).toMatchObject({ code: EXIT.notFound, err: "Открытых задач по src/server нет" });
  });

  it("--path показывает связи с актуальными статусами задач, взятых той же командой", async () => {
    const { run } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Первая", "--source", "src/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Вторая", "--source", "src/b.ts:1", "--related", "SPA-1"]);

    const result = await run(["take", "--path", "src", "--json"]);

    const [, second] = JSON.parse(result.out) as { relatedTasks: { id: string; status: string }[] }[];
    expect(second?.relatedTasks).toEqual([{ id: "SPA-1", title: "Первая", status: "in-progress" }]);
  });

  it("--path после неудачной записи одной задачи берёт остальные и отдаёт массив из взятых", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Первая", "--source", "src/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Битая", "--source", "src/b.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Третья", "--source", "src/c.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Не эпик", "--source", "lib/d.ts:1"]);
    const broken = join(root, "spa", "SPA-2.md");
    await writeFile(broken, (await readFile(broken, "utf8")).replace("\n---\n", "\nepic: SPA-4\n---\n"));

    const result = await run(["take", "--path", "src", "--json"]);

    expect(result.code).not.toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2"), await statusOf(root, "SPA-3")]).toEqual(["in-progress", "backlog", "in-progress"]);
    expect((JSON.parse(result.out) as { id: string }[]).map((task) => task.id)).toEqual(["SPA-1", "SPA-3"]);
  });

  it("--path понимает путь от текущего каталога, а не только от корня репозитория", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "В stats", "--source", "src/web/stats/A.tsx:3"]);
    await run(["new", "--category", "bug", "--title", "В list", "--source", "src/web/list/L.tsx:1"]);
    await mkdir(join(repo, "src/web"), { recursive: true });

    expect((await run(["take", "--path", "stats"], { cwd: join(repo, "src/web") })).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);

    expect((await run(["take", "--path", "."])).code).toBe(EXIT.ok);
    expect(await statusOf(root, "SPA-2")).toBe("in-progress");
  });

  it("--project чужого для каталога проекта: --path берётся от корня его репозитория, даже если каталог — вложенный репозиторий со сломанным project.md", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Во вложенном", "--source", "sub/src/a.ts:1"]);
    const nested = await makeGitRepo(repo, "sub");
    await mkdir(join(nested, "lib"));
    await writeFiles(root, { "sub/project.md": `---\nname: [\nrepos: [${nested}]\n---\n` });

    expect((await run(["take", "--project", "spa", "--path", "sub/src"], { cwd: join(nested, "lib") })).code).toBe(EXIT.ok);
    expect(await statusOf(root, "SPA-1")).toBe("in-progress");
  });

  it("--path из вложенного git-репозитория без своего проекта считается от корня репозитория проекта", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Во вложенном", "--source", "sub/lib/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Снаружи", "--source", "lib/b.ts:1"]);
    const nested = await makeGitRepo(repo, "sub");

    expect((await run(["take", "--path", "lib"], { cwd: nested })).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);
    expect((await run(["take", "--path", "../lib"], { cwd: nested })).code).toBe(EXIT.ok);
    expect(await statusOf(root, "SPA-2")).toBe("in-progress");
  });

  it("--path из linked worktree внутри основного checkout считается от корня worktree", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "В lib", "--source", "lib/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Приманка", "--source", ".claude/worktrees/x/lib/b.ts:1"]);
    const worktree = join(repo, ".claude/worktrees/x");
    gitAddWorktree(repo, worktree, "x");

    expect((await run(["take", "--path", "lib"], { cwd: worktree })).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);
  });

  it("--path из вложенного репозитория внутри linked worktree основного checkout считается от корня репозитория проекта", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Во вложенном", "--source", "sub/lib/a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Приманка", "--source", ".claude/worktrees/x/sub/lib/b.ts:1"]);
    const worktree = join(repo, ".claude/worktrees/x");
    gitAddWorktree(repo, worktree, "x");
    const nested = await makeGitRepo(worktree, "sub");

    expect((await run(["take", "--path", "lib"], { cwd: nested })).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);
  });

  it("--path из вложенного репозитория при GIT_DIR в окружении (git-хук) не виснет и считается от корня репозитория проекта", async () => {
    const { run, root, repo } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Во вложенном", "--source", "sub/lib/a.ts:1"]);
    const nested = await makeGitRepo(repo, "sub");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    vi.stubEnv("GIT_DIR", join(nested, ".git"));
    vi.stubEnv("GIT_WORK_TREE", nested);

    expect((await run(["take", "--path", "lib"], { cwd: nested })).code).toBe(EXIT.ok);
    expect(await statusOf(root, "SPA-1")).toBe("in-progress");
  });

  it("--path сравнивает с путём source после схлопывания . и ..", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Через точку", "--source", "src/./a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Через родителя", "--source", "src/../lib/b.ts:1"]);

    expect((await run(["take", "--path", "src"])).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);
    expect((await run(["take", "--path", "lib"])).code).toBe(EXIT.ok);
    expect(await statusOf(root, "SPA-2")).toBe("in-progress");
  });

  it("--path находит задачу, у которой source записан через обратные косые черты", async () => {
    const { run, root } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Виндовая", "--source", "src\\lib\\a.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Другая", "--source", "src/other/b.ts:1"]);

    expect((await run(["take", "--path", "src/lib"])).code).toBe(EXIT.ok);
    expect([await statusOf(root, "SPA-1"), await statusOf(root, "SPA-2")]).toEqual(["in-progress", "backlog"]);
  });

  it("режимы не сочетаются, а «все заблокированы» отличается от «нет задач»", async () => {
    const { run } = await makeCliSandbox();
    await run(["new", "--category", "bug", "--title", "Блокер", "--source", "src/b.ts:1"]);
    await run(["new", "--category", "bug", "--title", "Зависимая", "--blocked-by", "SPA-1", "--source", "src/a.ts:2"]);

    expect((await run(["take", "--next", "--path", "src/a.ts"])).code).toBe(EXIT.invalid);
    expect((await run(["take", "SPA-2", "--path", "src/a.ts"])).code).toBe(EXIT.invalid);
    expect((await run(["take", "--path", "src/a.ts"])).code).toBe(EXIT.refused);
    expect((await run(["take", "--path", "нет-такого"])).code).toBe(EXIT.notFound);
  });
});
