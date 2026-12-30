import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeDir, claudeProjectsDir, claudeSettingsPath, claudeSkillsDir } from "./claude-dir";

describe("каталог Claude Code", () => {
  it("CLAUDE_CONFIG_DIR переносит скиллы, настройки и расшифровки, отдельные переменные главнее", () => {
    const env = { CLAUDE_CONFIG_DIR: "/cfg" };
    expect(relative("/home/u", claudeDir({}, "/home/u"))).toBe(".claude");
    expect(relative("/cfg", claudeSkillsDir(env, "/home/u"))).toBe("skills");
    expect(relative("/cfg", claudeSettingsPath(env, "/home/u"))).toBe("settings.json");
    expect(relative("/cfg", claudeProjectsDir(env, "/home/u"))).toBe("projects");
    expect(claudeSettingsPath({ ...env, CLAUDE_SETTINGS_PATH: "/custom.json" }, "/home/u")).toBe("/custom.json");
    expect(claudeSkillsDir({ ...env, CLAUDE_SKILLS_DIR: "/s" }, "/home/u")).toBe("/s");
  });
});
