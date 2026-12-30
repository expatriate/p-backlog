import { chmod, lstat, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { EXIT } from "../io";
import { makeCliSandbox } from "../testing/cli-harness";

const repoRoot = join(import.meta.dirname, "../../..");

describe("backlog config language", () => {
  it("показывает, меняет и отвергает неизвестный язык", async () => {
    const { run } = await makeCliSandbox();
    expect((await run(["config", "language"])).out).toBe("ru");
    expect(await run(["config", "language", "en"])).toMatchObject({ code: EXIT.ok });
    expect((await run(["config", "language"])).out).toBe("en");
    expect((await run(["config", "language", "de"])).code).toBe(EXIT.invalid);
  });

  it("переставляет ссылку скилла на вариант нужного языка", async () => {
    const { home, run } = await makeCliSandbox();
    const skillsDir = join(home, "skills");
    const env = { CLAUDE_SKILLS_DIR: skillsDir };

    expect((await run(["config", "language", "en"], { env })).code).toBe(EXIT.ok);
    expect(await realpath(join(skillsDir, "backlog"))).toBe(await realpath(join(repoRoot, "skill/backlog-en")));

    expect((await run(["config", "language", "ru"], { env })).code).toBe(EXIT.ok);
    expect(await realpath(join(skillsDir, "backlog"))).toBe(await realpath(join(repoRoot, "skill/backlog")));
  });

  it("чужой каталог не трогает, но язык меняет и предупреждает", async () => {
    const { home, run } = await makeCliSandbox();
    const skillsDir = join(home, "skills");
    await mkdir(join(skillsDir, "backlog"), { recursive: true });

    const result = await run(["config", "language", "en"], { env: { CLAUDE_SKILLS_DIR: skillsDir } });

    expect(result.code).toBe(EXIT.ok);
    expect(result.err).toContain("foreign directory");
    expect((await lstat(join(skillsDir, "backlog"))).isSymbolicLink()).toBe(false);
  });

  it("у Codex и Cursor переставляет только уже стоящую нашу ссылку, новую не заводит", async () => {
    const withLink = await makeCliSandbox();
    const codexLink = join(withLink.home, ".agents/skills/backlog");
    await mkdir(join(withLink.home, ".codex"), { recursive: true });
    await mkdir(dirname(codexLink), { recursive: true });
    await symlink(join(repoRoot, "skill/backlog"), codexLink, "dir");
    const withoutLink = await makeCliSandbox();
    await mkdir(join(withoutLink.home, ".cursor"), { recursive: true });

    expect((await withLink.run(["config", "language", "en"])).code).toBe(EXIT.ok);
    expect((await withoutLink.run(["config", "language", "en"])).code).toBe(EXIT.ok);

    expect(await realpath(codexLink)).toBe(await realpath(join(repoRoot, "skill/backlog-en")));
    await expect(lstat(join(withoutLink.home, ".agents/skills/backlog"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("недоступный каталог Codex назван в предупреждении, а скилл Claude Code переставлен (на Windows chmod не закрывает каталог)", async () => {
    const { home, run } = await makeCliSandbox();
    const locked = join(home, "locked");
    await mkdir(join(locked, ".codex"), { recursive: true });
    await chmod(locked, 0o000);
    onTestFinished(() => chmod(locked, 0o700));
    const skillsDir = join(home, "skills");

    const result = await run(["config", "language", "en"], { env: { CLAUDE_SKILLS_DIR: skillsDir, CODEX_HOME: join(locked, ".codex") } });

    expect(result.code).toBe(EXIT.ok);
    expect(result.err).toContain(`Could not read ${join(locked, ".codex")}`);
    expect(await realpath(join(skillsDir, "backlog"))).toBe(await realpath(join(repoRoot, "skill/backlog-en")));
  });

  describe.skipIf(process.platform === "win32")("нечитаемый файл настроек Claude Code (на Windows chmod не закрывает файл)", () => {
    async function sandboxWithLockedSettings() {
      const sandbox = await makeCliSandbox();
      const settingsPath = join(sandbox.home, "claude/settings.json");
      await mkdir(dirname(settingsPath), { recursive: true });
      await writeFile(settingsPath, "{}");
      await chmod(settingsPath, 0o000);
      onTestFinished(() => chmod(settingsPath, 0o600));
      return { ...sandbox, settingsPath, skillsDir: join(sandbox.home, "skills") };
    }

    it("названо в предупреждении; ссылки Claude Code нет — она не заводится, предупреждение просит повторить, а язык и ссылка Codex меняются", async () => {
      const { home, run, settingsPath, skillsDir } = await sandboxWithLockedSettings();
      const codexLink = join(home, ".agents/skills/backlog");
      await mkdir(join(home, ".codex"), { recursive: true });
      await mkdir(dirname(codexLink), { recursive: true });
      await symlink(join(repoRoot, "skill/backlog"), codexLink, "dir");

      const result = await run(["config", "language", "en"], { env: { CLAUDE_SETTINGS_PATH: settingsPath, CLAUDE_SKILLS_DIR: skillsDir } });

      expect(result.code).toBe(EXIT.ok);
      expect(result.err).toContain(`Claude Code: Could not read ${settingsPath}`);
      expect(result.err).toContain("Claude Code: the skill link was not moved: the settings file could not be read");
      expect(result.err).toContain("backlog config language en");
      expect((await run(["config", "language"])).out).toBe("en");
      expect(await realpath(codexLink)).toBe(await realpath(join(repoRoot, "skill/backlog-en")));
      await expect(lstat(join(skillsDir, "backlog"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("уже стоящая ссылка Claude Code на прежний язык переставляется, повторить не просят", async () => {
      const { run, settingsPath, skillsDir } = await sandboxWithLockedSettings();
      await mkdir(skillsDir, { recursive: true });
      await symlink(join(repoRoot, "skill/backlog"), join(skillsDir, "backlog"), "dir");

      const result = await run(["config", "language", "en"], { env: { CLAUDE_SETTINGS_PATH: settingsPath, CLAUDE_SKILLS_DIR: skillsDir } });

      expect(result.code).toBe(EXIT.ok);
      expect(result.err).toContain(`Could not read ${settingsPath}`);
      expect(result.err).not.toContain("the settings file could not be read");
      expect(await realpath(join(skillsDir, "backlog"))).toBe(await realpath(join(repoRoot, "skill/backlog-en")));
    });
  });

  it("сбой ссылки у одного агента не мешает переставить скилл остальным", async () => {
    const { home, run } = await makeCliSandbox();
    const codexLink = join(home, ".agents/skills/backlog");
    await writeFile(join(home, "not-a-dir"), "");
    await mkdir(join(home, ".codex"), { recursive: true });
    await mkdir(dirname(codexLink), { recursive: true });
    await symlink(join(repoRoot, "skill/backlog"), codexLink, "dir");

    const result = await run(["config", "language", "en"], { env: { CLAUDE_SKILLS_DIR: join(home, "not-a-dir/skills") } });

    expect(result.code).toBe(EXIT.ok);
    expect(result.err).toMatch(/^Claude Code: /m);
    expect(await realpath(codexLink)).toBe(await realpath(join(repoRoot, "skill/backlog-en")));
  });

  it.each(["{", '{"enabledPlugins":false}'])("не создаёт ручную ссылку, если настройки плагинов повреждены: %s", async (content) => {
    const { home, run } = await makeCliSandbox();
    const settingsPath = join(home, "settings.json");
    await writeFile(settingsPath, content);
    const result = await run(["config", "language", "en"], { env: { CLAUDE_SETTINGS_PATH: settingsPath } });
    expect(result.err).toContain(settingsPath);
    expect(result.err).toContain("expected a JSON object");
    await expect(lstat(join(home, ".claude/skills/backlog"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("при включённом плагине скилл Claude Code не трогает и подсказывает плагин нужного языка", async () => {
    const { home, run } = await makeCliSandbox();
    const settingsPath = join(home, ".claude/settings.json");
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ enabledPlugins: { "p-backlog-ru@p-backlog": true } }));

    const result = await run(["config", "language", "en"]);

    expect(result.code).toBe(EXIT.ok);
    expect(result.out).toContain("/plugin install p-backlog@p-backlog");
    await expect(lstat(join(home, ".claude/skills/backlog"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
