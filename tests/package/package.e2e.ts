import { execFileSync, execSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claudeStopHookFor } from "../../src/cli/agents/claude-hooks";
import { freePort } from "../../src/cli/testing/free-port";
import { gitCommitAll, makeGitRepo, makeTempDir, writeFiles } from "../../src/core/store/testing/temp-dirs";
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
  const npm = (args: string[], options: { cwd?: string } = {}) => execFileSync("npm", isWindows ? args.map(quoteForWindowsShell) : args, { ...options, encoding: "utf8", shell: isWindows, env: npmEnv });
  const destination = process.env.BACKLOG_PACKAGE_DIR ?? work;
  const packed = npm(["pack", "--ignore-scripts", "--pack-destination", destination, "--json"], { cwd: repoRoot });
  const tarball = join(destination, JSON.parse(packed)[0].filename);
  prefix = join(work, "prefix");
  npm(["install", "-g", "--prefix", prefix, tarball]);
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

describe("путь нового пользователя из tarball", () => {
  it("установленный пакет содержит манифест Orca и файлы, которые он загружает", async () => {
    const pluginDir = join(packageDir, "plugins", "orca");
    const manifest = JSON.parse(await readFile(join(pluginDir, "orca-plugin.json"), "utf8")) as {
      main: string;
      contributes: { panels: { entry: string }[] };
    };

    expect(manifest.main).toBeTruthy();
    expect(manifest.contributes.panels.length).toBeGreaterThan(0);
    for (const entry of [manifest.main, ...manifest.contributes.panels.map((panel) => panel.entry)]) {
      expect((await readFile(join(pluginDir, entry), "utf8")).trim()).not.toBe("");
    }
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
