import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { usageText } from "../src/cli/command";
import { PROBLEM_NEEDS_REVIEW } from "../src/cli/commands/check";
import { EXIT } from "../src/cli/io";
import { CLI_COMMANDS } from "../src/cli/run";
import type { Candidate } from "../src/core/check/candidates";
import type { CheckFix } from "../src/core/check/findings";

const commands = (text: string) => new Set(text.match(/backlog [a-z]+/g));
const flags = (text: string) => new Set(text.match(/--[a-z][a-z-]+/g));
const sections = (text: string) => (text.match(/^#{2,3} /gm) ?? []).length;
const kinds = {
  ...PROBLEM_NEEDS_REVIEW,
  "source-changed": true,
  "source-missing": true,
  duplicate: true,
  "references-removed": true,
  "epic-closed": true,
  "epic-reopened": true,
  "source-moved": true,
} satisfies Record<Candidate["kind"] | CheckFix["kind"], boolean>;

describe("два варианта скилла", () => {
  it("совпадают команды, флаги и число разделов", async () => {
    const ru = await readFile("skill/backlog/SKILL.md", "utf8");
    const en = await readFile("skill/backlog-en/SKILL.md", "utf8");
    expect(commands(en)).toEqual(commands(ru));
    expect(flags(en)).toEqual(flags(ru));
    expect(sections(en)).toBe(sections(ru));
  });

  it.each(["ru", "en"] as const)("команды, флаги, коды выхода и виды результатов check в %s соответствуют CLI", async (language) => {
    const dir = language === "ru" ? "backlog" : "backlog-en";
    const text = (await readFile(`skill/${dir}/SKILL.md`, "utf8")).replace(/^---[\s\S]*?\n---\r?\n/, "");
    const usage = usageText(CLI_COMMANDS, language);
    expect([...commands(usage)]).toEqual(expect.arrayContaining([...commands(text)]));
    expect([...flags(usage)]).toEqual(expect.arrayContaining([...flags(text)]));
    const takeCodes = Array.from(text.matchAll(/^\| (\d+) \|/gm), (match) => Number(match[1]));
    expect(takeCodes).toEqual([EXIT.ok, EXIT.invalid, EXIT.notFound, EXIT.refused, EXIT.failed]);
    const codes = Array.from(text.matchAll(/(?:Код выхода|Exit code) (\d+)/gi), (match) => Number(match[1]));
    expect(codes).toEqual([EXIT.refused, EXIT.needsReview]);
    for (const kind of Object.keys(kinds)) expect(text).toContain(`\`${kind}\``);
  });
});
