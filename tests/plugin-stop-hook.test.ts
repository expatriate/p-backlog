import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../src/core/store/testing/temp-dirs";

const stopHook = join(import.meta.dirname, "../scripts/plugins/stop.mjs");
const isWindows = process.platform === "win32";

function envWithPath(path: string): NodeJS.ProcessEnv {
  const rest = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  return { ...rest, PATH: path };
}

async function fakeBacklogDir(): Promise<string> {
  const dir = await makeTempDir();
  const script = join(dir, "fake-backlog.mjs");
  await writeFile(script, 'let stdin = "";\nprocess.stdin.on("data", (chunk) => (stdin += chunk));\nprocess.stdin.on("end", () => console.log(JSON.stringify({ args: process.argv.slice(2), stdin })));\n');
  if (isWindows) await writeFile(join(dir, "backlog.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  else await writeFile(join(dir, "backlog"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return dir;
}

describe("хук плагина", () => {
  it.each(["claude", "codex"])("передаёт событие в backlog hook stop --agent %s и возвращает его ответ", async (agent) => {
    const event = JSON.stringify({ cwd: "/repo", session_id: "s" });

    const plugin = join(import.meta.dirname, "../plugins/p-backlog-ru");
    const { hooks } = JSON.parse(await readFile(join(plugin, "hooks/hooks.json"), "utf8"));
    const command = hooks.Stop[0].hooks[0].command;
    const env = envWithPath([await fakeBacklogDir(), dirname(process.execPath)].join(delimiter));
    env.CLAUDE_PLUGIN_ROOT = plugin;
    if (agent === "codex") env.PLUGIN_ROOT = plugin;
    else delete env.PLUGIN_ROOT;
    const result = spawnSync(
      command.replace("${CLAUDE_PLUGIN_ROOT}", () => plugin),
      { input: event, encoding: "utf8", env, shell: true },
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ args: ["hook", "stop", "--agent", agent], stdin: event });
  });

  it("без node в PATH завершает Stop без ошибки и ответа", async () => {
    const plugin = join(import.meta.dirname, "../plugins/p-backlog");
    const { hooks } = JSON.parse(await readFile(join(plugin, "hooks/hooks.json"), "utf8"));
    const result = spawnSync(hooks.Stop[0].hooks[0].command, { input: "{}", encoding: "utf8", env: envWithPath(await makeTempDir()), shell: true });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("без backlog в PATH молча выходит с кодом 0", async () => {
    const result = spawnSync(process.execPath, [stopHook], { input: "{}", encoding: "utf8", env: envWithPath(await makeTempDir()) });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});
