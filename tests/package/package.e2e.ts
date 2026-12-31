import { execFileSync, execSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import packageManifest from "../../package.json";
import { claudeStopHookFor } from "../../src/cli/agents/claude-hooks";
import { freePort } from "../../src/cli/testing/free-port";
import { gitCommitAll, makeGitRepo, makeTempDir, projectFile, taskFile, writeFiles } from "../../src/core/store/testing/temp-dirs";
import type { TaskSource } from "../../src/orca/worker";
import { isolatedHomeEnv } from "../isolated-process";

const repoRoot = join(import.meta.dirname, "../..");
const isWindows = process.platform === "win32";

let prefix: string;
let backlogBin: string;
let packageDir: string;
let work: string;

beforeAll(async () => {
  work = await realpath(await mkdtemp(join(tmpdir(), "backlog-package-test-")));
  const npmEnv = { ...process.env, HOME: join(work, "npm-home"), USERPROFILE: join(work, "npm-home"), npm_config_cache: join(work, "npm-cache") };
  const tarball = join(repoRoot, "dist", `${packageManifest.name}-${packageManifest.version}.tgz`);
  prefix = join(work, "prefix");
  const args = ["install", "-g", "--prefix", prefix, tarball];
  execFileSync("npm", isWindows ? args.map(quoteForWindowsShell) : args, { shell: isWindows, env: npmEnv });
  backlogBin = isWindows ? join(prefix, "backlog.cmd") : join(prefix, "bin", "backlog");
  packageDir = isWindows ? join(prefix, "node_modules", "p-backlog") : join(prefix, "lib", "node_modules", "p-backlog");
}, 300_000);

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

async function settingsOnceServing(port: number): Promise<{ language: string } | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/settings`);
    return response.status === 200 ? ((await response.json()) as { language: string }) : undefined;
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function quoteForWindowsShell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function isolatedEnv(home: string): NodeJS.ProcessEnv {
  return {
    ...isolatedHomeEnv(home),
    LC_ALL: "en_US.UTF-8",
    PATH: `${join(prefix, isWindows ? "" : "bin")}${isWindows ? ";" : ":"}${process.env.PATH ?? ""}`,
  };
}

function backlogRunner(env: NodeJS.ProcessEnv) {
  return (args: string[], options: { input?: string; cwd?: string } = {}) =>
    isWindows
      ? execFileSync(quoteForWindowsShell(backlogBin), args.map(quoteForWindowsShell), { ...options, env, encoding: "utf8", shell: true })
      : execFileSync(backlogBin, args, { ...options, env, encoding: "utf8" });
}

async function panelHost(repo: string, failLaunch: boolean) {
  const { default: activate, deactivate } = await import(pathToFileURL(join(packageDir, "plugins/orca/worker.mjs")).href);
  onTestFinished(deactivate);
  const events: string[] = [];
  const workspace = { id: "main", projectId: "demo", name: "main", kind: "worktree", path: repo };
  const workspaces = [workspace];
  const storage = new Map<string, unknown>();
  const opened: string[] = [];

  async function call(method: string, params: { name: string; workspaceId: string }) {
    switch (method) {
      case "workspace.readContext":
        return { workspaceId: workspace.id };
      case "workspace.list":
        return { workspaces };
      case "workspace.open":
        opened.push(params.workspaceId);
        return { opened: true };
      case "workspace.create": {
        const created = { ...workspace, name: failLaunch ? "custom" : params.name, id: `worktree-${workspaces.length}` };
        workspaces.push(created);
        if (failLaunch) throw new Error(`Agent unavailable; the workspace was created: ${created.id}`);
        return { workspaceId: created.id };
      }
      default:
        throw new Error(method);
    }
  }

  function mount(getDirectory: () => string | undefined = () => undefined) {
    const handlers = new Map<string, (input: unknown, context: { signal: AbortSignal }) => Promise<unknown>>();
    activate({ host: { call }, storage, settings: { get: getDirectory }, panels: { handle: handlers.set.bind(handlers), post: (name: string) => events.push(name) } });
    let scope = "";
    return async (method: string, openId: string | null = null) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(method);
      const result = await handler({ workspaceId: workspace.id, id: "PB-1", openId, scope }, { signal: new AbortController().signal });
      if (method === "backlog.list") scope = (result as { scope: string }).scope;
      return result;
    };
  }
  return { mount, workspaces, opened, events };
}

describe("Панель Orca из tarball", () => {
  async function panelProject() {
    const root = await makeTempDir();
    const repo = await makeGitRepo(root, "demo");
    await writeFiles(root, { "tasks/demo/project.md": projectFile("PB", [JSON.stringify(repo)]), "tasks/demo/PB-1.md": taskFile("PB-1") });
    const env = isolatedEnv(root);
    env.BACKLOG_DIR = join("..", "tasks");
    vi.stubEnv("BACKLOG_DIR", env.BACKLOG_DIR);
    vi.stubEnv("PATH", isWindows ? `"${prefix}";${process.env.PATH}` : env.PATH);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    return { repo, root, run: backlogRunner(env) };
  }

  it("переключает каталог и подхватывает backlog take только из выбранного беклога", async () => {
    const { repo, root, run } = await panelProject();
    await writeFiles(root, { "backlog/demo/project.md": projectFile("PB", [JSON.stringify(repo)]), "backlog/demo/PB-2.md": taskFile("PB-2") });
    vi.stubEnv("BACKLOG_DIR", undefined);
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    const host = await panelHost(repo, false);
    expect(await host.mount()("backlog.list")).toMatchObject({ tasks: [{ id: "PB-2" }] });
    const request = host.mount(() => "~/tasks");
    expect(await request("backlog.list")).toMatchObject({ tasks: [{ id: "PB-1", status: "backlog" }] });
    run(["take", "PB-1"], { cwd: repo });
    await expect.poll(() => host.events, { timeout: 5000 }).toContain("backlog.changed");
    expect(await request("backlog.list")).toMatchObject({ tasks: [{ id: "PB-1", status: "in-progress" }] });
  });

  it("не создаёт worktree, если при проверке задачи сменился каталог", async () => {
    const { repo, root } = await panelProject();
    const host = await panelHost(repo, false);
    const tasks = join(root, "tasks");
    const directory = vi.fn(() => tasks);
    const request = host.mount(directory);
    await request("backlog.list");
    directory.mockReturnValueOnce(tasks).mockReturnValue("~/other");
    await expect(request("backlog.start")).rejects.toThrow("Каталог беклога изменился");
    expect(host.workspaces).toHaveLength(1);
  });

  it.each([false, true])("сохраняет связь после переименования и перезапуска, сбой запуска %s", async (fail) => {
    const { repo } = await panelProject();
    const host = await panelHost(repo, fail);
    const first = host.mount();
    await first("backlog.list");
    expect(await first("backlog.start")).toBe(fail ? "partial" : "created");
    const created = host.workspaces[1];
    if (!created) throw new Error("Missing worktree");
    created.name = "renamed";
    const request = host.mount();
    expect(await request("backlog.list")).toMatchObject({ tasks: [{ id: "PB-1", link: { workspaceId: created.id, ...(fail ? { launchFailed: true } : {}) } }] });
    await request("backlog.start");
    expect(host.opened).toEqual([created.id]);
    expect(host.workspaces).toHaveLength(2);
    host.workspaces.pop();
    await expect(request("backlog.start", created.id)).rejects.toThrow("Worktree");
    expect(host.workspaces).toHaveLength(1);
    expect(await request("backlog.list")).toMatchObject({ tasks: [{ id: "PB-1", link: null }] });
  });
});

async function installedTaskSource(settings: { backlogDir: string; port?: number }) {
  const dir = join(packageDir, "dist", "orca-tasks");
  const manifest = JSON.parse(await readFile(join(dir, "orca-plugin.json"), "utf8"));
  const worker: typeof import("../../src/orca/worker") = await import(pathToFileURL(join(dir, manifest.main)).href);
  const sources = new Map<string, TaskSource>();
  worker.default({
    settings: { get: async () => settings },
    tasks: { registerSource: (id, handlers) => sources.set(id, handlers) },
  });
  const source = sources.get(manifest.contributes.taskSources[0].id);
  if (!source) throw new Error("Missing task source");
  return source;
}

describe("Orca Tasks из tarball", () => {
  const context = { signal: new AbortController().signal };

  it("перечитывает зависимости при открытии карточки и оставляет изменение статуса агенту", async () => {
    const root = await makeTempDir();
    const source = await installedTaskSource({ backlogDir: root, port: 8765 });
    const task = taskFile("PB-1", { blockedBy: "[PB-2]", priority: "high" }, "Описание для поиска");
    await writeFiles(root, {
      "demo/project.md": projectFile("PB", [JSON.stringify(root)]),
      "demo/PB-1.md": task,
      "demo/PB-2.md": taskFile("PB-2"),
      "demo/PB-3.md": taskFile("PB-3", { type: "epic" }),
      "other/project.md": projectFile("OT", ["~/a", "~/b"]),
      "other/OT-1.md": taskFile("OT-1", { priority: "high" }, "Описание для поиска"),
      "hidden/project.md": projectFile("HD", [], { active: false }),
      "hidden/HD-1.md": taskFile("HD-1"),
    });
    const initial = await source.list({ query: "PB-2", filters: {} }, context);
    const blocker = initial.items.find((item) => item.title.startsWith("PB-2 "));
    if (!blocker) throw new Error("Missing blocker");
    const filtered = await source.list({ query: "поиска", filters: { project: "demo", priority: "high", status: "backlog" } }, context);
    expect(filtered.items).toMatchObject([{ title: expect.stringContaining("PB-1"), startBlockedReason: expect.stringContaining("PB-2") }]);
    const [blocked] = filtered.items;
    if (!blocked) throw new Error("Missing blocked task");
    expect(blocked).not.toHaveProperty("start");
    await writeFiles(root, { "demo/PB-2.md": taskFile("PB-2", { status: "done" }) });
    const detail = await source.get({ itemId: blocked.id }, context);
    expect(detail.bodyMarkdown).toContain("Описание для поиска");
    expect(detail.item).toMatchObject({ url: "http://localhost:8765/p/demo/t/PB-1", start: { projectPath: root, agentPrompt: expect.stringContaining("backlog take PB-1") } });
    expect(detail.item.start?.agentPrompt).not.toContain("Описание для поиска");
    expect(await readFile(join(root, "demo/PB-1.md"), "utf8")).toBe(task);
    const page = await source.list({ query: "", filters: {} }, context);
    expect(page.items.map(({ title }) => title.split(" ")[0]).sort()).toEqual(["OT-1", "PB-1", "PB-3"]);
    expect(page.items.filter((item) => item.start).map(({ id }) => id)).toEqual([blocked.id]);
    expect((await source.get({ itemId: blocker.id }, context)).item).not.toHaveProperty("start");
    await writeFiles(root, { "demo/project.md": projectFile("PB", [], { active: false }) });
    await expect(source.get({ itemId: blocked.id }, context)).rejects.toThrow();
  });

  it("подхватывает правку на месте, создание и удаление блокера другого проекта", async () => {
    const root = await makeTempDir();
    const source = await installedTaskSource({ backlogDir: root, port: 8765 });
    const params = { query: "PB-1", filters: {} };
    const task = taskFile("PB-1", { blockedBy: "[OT-1]" }, "first");
    await writeFiles(root, { "demo/project.md": projectFile("PB", [JSON.stringify(root)]), "demo/PB-1.md": task, "other/project.md": projectFile("OT") });
    const [item] = (await source.list(params, context)).items;
    if (!item?.start) throw new Error("Missing start");
    const detail = () => source.get({ itemId: item.id }, context);
    expect((await detail()).bodyMarkdown).toContain("first");
    await writeFile(join(root, "demo/PB-1.md"), task.replace("first", "later"));
    expect((await detail()).bodyMarkdown).toContain("later");
    await writeFiles(root, { "other/OT-1.md": taskFile("OT-1") });
    const [page, blocked] = await Promise.all([source.list(params, context), detail()]);
    expect(page.items[0]).not.toHaveProperty("start");
    expect(blocked.item.startBlockedReason).toContain("OT-1");
    await rm(join(root, "other/OT-1.md"));
    expect((await detail()).item.start?.projectPath).toBe(root);
  });

  it("старая ссылка не открывает одноимённую задачу из другого каталога", async () => {
    const first = await makeTempDir();
    const second = await makeTempDir();
    for (const root of [first, second]) await writeFiles(root, { "demo/project.md": projectFile("PB"), "demo/PB-1.md": taskFile("PB-1") });
    const settings = { backlogDir: first };
    const original = await installedTaskSource(settings);
    const [linked] = (await original.list({ query: "", filters: {} }, context)).items;
    if (!linked) throw new Error("Missing task");
    settings.backlogDir = second;
    await expect(original.get({ itemId: linked.id }, context)).rejects.toThrow();
  });

  it.each([{ priority: "low" }, { status: "done" }])("продолжает список после изменения последней задачи страницы %o", async (changes) => {
    const root = await makeTempDir();
    const source = await installedTaskSource({ backlogDir: root, port: 8765 });
    const ids = Array.from({ length: 105 }, (_, i) => `PB-${i + 1}`);
    await writeFiles(root, { "demo/project.md": projectFile("PB"), ...Object.fromEntries(ids.map((id) => [`demo/${id}.md`, taskFile(id)])) });
    const params = { query: "", filters: {} };
    const first = await source.list(params, context);
    if (!first.nextCursor) throw new Error("Missing next page");
    await writeFiles(root, { "demo/PB-100.md": taskFile("PB-100", changes) });
    const last = await source.list({ ...params, cursor: first.nextCursor }, context);
    expect([...first.items, ...last.items].map(({ title }) => title.split(" ")[0])).toEqual(ids);
    expect(last.nextCursor).toBeUndefined();
  });
});

describe("путь нового пользователя из tarball", () => {
  it("из установленного пакета доступны правая панель и отдельная страница Orca без конфликта идентификаторов", async () => {
    const readPluginFile = (file: string) => readFile(join(packageDir, "plugins", "orca", file), "utf8");
    type View = { id: string; entry: string; ui: string };
    const manifest = JSON.parse(await readPluginFile("orca-plugin.json")) as {
      main: string;
      contributes: { panels: View[] };
    };
    const { pages } = JSON.parse(await readPluginFile("orca-pages.json")) as { pages: View[] };
    const { panels } = manifest.contributes;
    expect(panels.length).toBeGreaterThan(0);
    expect(pages.length).toBeGreaterThan(0);
    const views = [...panels, ...pages];
    expect(new Set(views.map(({ id }) => id)).size).toBe(views.length);
    for (const { entry, ui } of views) {
      expect(ui).toBe("components");
      expect((await readPluginFile(entry)).trim()).not.toBe("");
    }
    expect((await readPluginFile(manifest.main)).trim()).not.toBe("");
  });

  it("поставляет веб-клиент без отладочного React", async () => {
    const assets = join(packageDir, "dist", "web", "assets");
    const scripts = (await readdir(assets)).filter((file) => file.endsWith(".js"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect((await readFile(join(assets, script), "utf8")).includes("Download the React DevTools"), script).toBe(false);
  });

  it("setup, new, hook и serve работают из установленного пакета", async () => {
    const home = await makeTempDir();
    const claudeConfigDir = join(home, ".claude");
    const env = isolatedEnv(home);
    const run = backlogRunner(env);

    run(["setup"]);
    const skillLink = join(claudeConfigDir, "skills", "backlog");
    const skillSource = join(packageDir, "skill", "backlog-en");
    expect(await realpath(skillLink)).toBe(await realpath(skillSource));
    expect(await readFile(join(skillLink, "SKILL.md"), "utf8")).toMatch(/^---/);
    const settings = JSON.parse(await readFile(join(claudeConfigDir, "settings.json"), "utf8"));
    const installedHook = settings.hooks.Stop[0].hooks[0];
    expect(installedHook).toEqual(claudeStopHookFor(process.platform));
    const hookCommand = installedHook.command as string;

    const repo = await makeGitRepo(join(home, "проекты"), "demo-app");
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "init", new Date().toISOString());
    const created = run(["new", "--category", "bug", "--title", "First task", "--source", "src/a.ts:1"], { cwd: repo, input: "Body\n" });
    expect(created).toMatch(/^[A-Z]+-\d+ /);
    await writeFile(join(repo, "src", "a.ts"), "2\n");

    const runHook = (session: string) =>
      JSON.parse(
        execFileSync(isWindows ? "powershell" : "sh", isWindows ? ["-NoProfile", "-Command", hookCommand] : ["-c", hookCommand], {
          cwd: repo,
          env,
          input: JSON.stringify({ cwd: repo, session_id: session }),
          encoding: "utf8",
        }),
      );
    expect(runHook("s1")).toMatchObject({ decision: "block" });

    const port = await freePort();
    const fallbackPort = await freePort();
    const serveEnv = { ...env, PORT: String(fallbackPort) };
    const server = isWindows
      ? spawn(process.execPath, [join(packageDir, "dist", "cli.js"), "serve", "--port", String(port)], { env: serveEnv })
      : spawn(backlogBin, ["serve", "--port", String(port)], { env: serveEnv });
    try {
      const deadline = Date.now() + 20_000;
      let settingsResponse: { language: string } | undefined;
      while (Date.now() < deadline && settingsResponse === undefined) {
        settingsResponse = await settingsOnceServing(port);
        if (settingsResponse === undefined) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(settingsResponse).toEqual({ language: "en" });

      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<div id="root">');
    } finally {
      server.kill();
    }

    run(["config", "language", "ru"]);
    expect(runHook("s2").reason).toContain("после последней проверки менялся код задач");
  }, 300_000);

  it("setup подключает Codex и Cursor, их хуки отвечают на настоящее событие через оболочку платформы", async () => {
    const home = await makeTempDir();
    const codexHome = join(home, ".codex");
    const cursorHome = join(home, ".cursor");
    await mkdir(codexHome, { recursive: true });
    await mkdir(cursorHome, { recursive: true });
    const env = isolatedEnv(home);
    const run = backlogRunner(env);

    run(["setup"]);
    expect(await realpath(join(home, ".agents", "skills", "backlog"))).toBe(await realpath(join(packageDir, "skill", "backlog-en")));
    const codexHook = JSON.parse(await readFile(join(codexHome, "hooks.json"), "utf8")).hooks.Stop[0].hooks[0];
    const cursorHook = JSON.parse(await readFile(join(cursorHome, "hooks.json"), "utf8")).hooks.stop[0];

    const repo = await makeGitRepo(join(home, "projects"), "demo-app");
    await writeFiles(repo, { "src/a.ts": "1\n" });
    gitCommitAll(repo, "init", new Date().toISOString());
    run(["new", "--category", "bug", "--title", "First task", "--source", "src/a.ts:1"], { cwd: repo, input: "Body\n" });
    await writeFile(join(repo, "src", "a.ts"), "2\n");

    const runInShell = (command: string, cwd: string, event: object) => JSON.parse(execSync(command, { cwd, env, input: JSON.stringify(event), encoding: "utf8" }));
    const codexCommand = isWindows ? codexHook.commandWindows : codexHook.command;

    expect(runInShell(codexCommand, repo, { session_id: "codex-1", turn_id: "t1", cwd: repo, hook_event_name: "Stop", stop_hook_active: false })).toMatchObject({
      decision: "block",
      reason: expect.stringContaining("src/a.ts"),
    });
    expect(runInShell(cursorHook.command, cursorHome, { conversation_id: "cursor-1", generation_id: "g1", workspace_roots: [repo], status: "completed", loop_count: 0 })).toEqual({
      followup_message: expect.stringContaining("src/a.ts"),
    });
  }, 300_000);
});
