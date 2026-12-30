import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { failOnPathError } from "../../core/store/testing/path-errors";
import { makeTempDir } from "../../core/store/testing/temp-dirs";
import { describe, expect, it } from "vitest";
import { addClaudeStopHook, claudeStopHookFor, isOurClaudeStopHook } from "./claude-hooks";

describe("addClaudeStopHook", () => {
  it("при смене платформы исправляет shell, сохраняет параметры и убирает дубли рядом с чужими хуками", async () => {
    const path = join(await makeTempDir(), "settings.json");
    const file = { path, onError: failOnPathError };
    const old = { ...claudeStopHookFor("win32"), timeout: 30 };
    const foreign = { type: "command", command: "say hello" };
    await writeFile(path, JSON.stringify({ hooks: { Stop: [{ hooks: [old, foreign] }] } }));
    await addClaudeStopHook(file, "linux");
    const read = async () => JSON.parse(await readFile(path, "utf8")).hooks.Stop;
    const updated = await read();
    expect(updated).toEqual([{ hooks: [{ ...claudeStopHookFor("linux"), timeout: 30 }, foreign] }]);
    expect(updated[0].hooks[0]).not.toHaveProperty("shell");
    await writeFile(path, JSON.stringify({ hooks: { Stop: [{ hooks: [old] }, ...updated, { hooks: [old, foreign] }] } }));
    await addClaudeStopHook(file, "linux");
    expect(await read()).toEqual([...updated, { hooks: [foreign] }]);
  });
});

describe("isOurClaudeStopHook", () => {
  it("узнаёт обе свои формы хука и отвергает чужие команды и не-объекты", () => {
    expect(isOurClaudeStopHook(claudeStopHookFor("win32"))).toBe(true);
    expect(isOurClaudeStopHook(claudeStopHookFor("darwin"))).toBe(true);
    expect(isOurClaudeStopHook({ type: "command", command: "say готово" })).toBe(false);
    expect(isOurClaudeStopHook(null)).toBe(false);
    expect(isOurClaudeStopHook(claudeStopHookFor("linux").command)).toBe(false);
  });
});
