import { appendFile, chmod, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { failOnPathError } from "../store/testing/path-errors";
import { newTranscriptState } from "../stats/cost/attribute";
import { costReport } from "../stats/cost/cost-report";
import type { ScanProgress } from "../stats/types";
import type { UsageBucket } from "../stats/cost/usage-state";
import { listTranscripts, scanTranscripts, type TranscriptFile } from "./transcripts";
import { emptyUsageCache, readUsageCache, USAGE_CACHE_VERSION, usageBucketsOf, writeUsageCache, type UsageCache, type UsageCacheEntry } from "./usage-cache";
import { DAY_MS } from "../model/dates";
import { sum } from "../numbers";

const CWD = "/Users/x/projects/spa";
const BIG_BUDGET = 10_000_000;
const NOW = new Date("2026-09-19T12:00:00Z");
const SCAN: ScanProgress = { listed: true, filesTotal: 1, filesDone: 1, bytesLeft: 0 };

function usage(input: number, output: number) {
  return { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
}

function assistantLine(timestamp: string, model: string, tokens: { input: number; output: number }, content: unknown[] = []) {
  return { type: "assistant", timestamp, cwd: CWD, message: { model, usage: usage(tokens.input, tokens.output), content } };
}

function hookFeedbackLine(timestamp: string) {
  return { type: "user", isMeta: true, timestamp, cwd: CWD, message: { content: "Stop hook feedback:\nБеклог p-backlog: тест" } };
}

function bashToolUse(id: string, command: string) {
  return { type: "tool_use", id, name: "Bash", input: { command } };
}

function toolResultLine(timestamp: string, toolUseId: string, text: string) {
  return { type: "user", timestamp, cwd: CWD, message: { content: [{ type: "tool_result", tool_use_id: toolUseId, content: text }] } };
}

function jsonl(lines: unknown[]): string {
  return lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
}

function totalTokens(files: Awaited<ReturnType<typeof scanTranscripts>>["cache"]["files"]): number {
  return Object.values(files).reduce((sum, file) => sum + file.buckets.reduce((bucketSum, bucket) => bucketSum + bucket.tokens.input + bucket.tokens.output + bucket.tokens.cacheWrite5m, 0), 0);
}

async function transcriptFile(path: string, text: string): Promise<TranscriptFile> {
  await writeFile(path, text, "utf8");
  return listed(path);
}

async function listed(path: string): Promise<TranscriptFile> {
  const { size, mtimeMs } = await stat(path);
  return { path, size, mtimeMs };
}

async function unreadable(path: string): Promise<void> {
  await chmod(path, 0o000);
  onTestFinished(() => chmod(path, 0o600));
}

describe("список расшифровок", () => {
  it("находит файлы сессий и подагентов, включая вложенные подагенты workflow", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "proj1/session1.jsonl": jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 1, output: 1 })]),
      "proj1/session2/subagents/agent-a.jsonl": jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 1, output: 1 })]),
      "proj1/session2/subagents/workflows/wf_1/agent-b.jsonl": jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 1, output: 1 })]),
      "proj1/session2/other.txt": "не расшифровка",
    });

    const files = await listTranscripts(root);

    expect(files.map((file) => file.path).sort()).toEqual(
      [join(root, "proj1/session1.jsonl"), join(root, "proj1/session2/subagents/agent-a.jsonl"), join(root, "proj1/session2/subagents/workflows/wf_1/agent-b.jsonl")].sort(),
    );
  });

  it("нет каталога расшифровок — пустой список", async () => {
    const root = await makeTempDir();

    expect(await listTranscripts(join(root, "does-not-exist"))).toEqual([]);
  });
});

describe("чтение расшифровок по частям", () => {
  it("стоимость общей истории форка Codex учитывается один раз, а обе ветки и независимая сессия сохраняются", async () => {
    const root = await makeTempDir();
    const event = (type: string, payload: object) => ({ type, timestamp: NOW.toISOString(), payload });
    const output = (call_id: string) => [
      event("response_item", { type: "function_call", call_id, name: "exec_command", arguments: '{"cmd":"backlog list"}' }),
      event("response_item", { type: "function_call_output", call_id, output: "abcdef" }),
    ];
    const prefix = [
      event("turn_context", { turn_id: "shared", model: "gpt-6.2-sol" }),
      event("response_item", { type: "message", role: "user", content: [{ text: "Stop hook feedback:\nБеклог spa: перепроверь задачу" }] }),
      event("event_msg", { type: "token_count", info: { total_token_usage: usage(5, 1) } }),
      event("response_item", { type: "message", role: "user", content: [{ text: "список" }] }),
      ...output("shared"),
    ];
    const session = async (id: string, forked_from_id?: string): Promise<TranscriptFile> => {
      const lines = [event("session_meta", { id, forked_from_id, cwd: CWD }), ...prefix, ...output(id)];
      return { ...(await transcriptFile(join(root, id + ".jsonl"), jsonl(lines))), codex: true };
    };
    const child = await session("child", "parent");
    const parent = await session("parent");
    const other = await session("other");
    const scan = (files: TranscriptFile[], cache: UsageCache) => scanTranscripts({ files, cache, byteBudget: BIG_BUDGET, now: NOW });
    const totals = (cache: UsageCache) => reportOf(usageBucketsOf(cache)).totals;

    const first = await scan([child], emptyUsageCache());
    expect(totals(first.cache)).toMatchObject({ hookTurns: 1, hookTokens: 6, cliTokens: 4 });
    const sibling = await session("sibling", "parent");
    const orphans = await scan([child, sibling], first.cache);
    expect(totals(orphans.cache)).toMatchObject({ hookTurns: 1, hookTokens: 6, cliTokens: 6 });
    await writeUsageCache(root, first.cache, failOnPathError);
    const both = await scan([child, parent, other], await readUsageCache(root));
    expect(totals(both.cache)).toMatchObject({ hookTurns: 2, hookTokens: 12, cliTokens: 10 });
  });

  it("продолжает читать сессии, если один журнал Codex стал недоступен после обхода каталогов", async () => {
    const root = await makeTempDir();
    const time = NOW.toISOString();
    const claude = await transcriptFile(join(root, "claude.jsonl"), jsonl([hookFeedbackLine(time), assistantLine(time, "claude-sonnet-5", { input: 100, output: 20 })]));
    const codex = { path: root, size: 100, mtimeMs: NOW.getTime(), codex: true } as const;
    const unreadable: string[] = [];

    const result = await scanTranscripts({
      files: [codex, claude],
      cache: emptyUsageCache(),
      byteBudget: BIG_BUDGET,
      now: NOW,
      onUnreadable: (path) => unreadable.push(path),
    });

    expect(totalTokens(result.cache.files)).toBe(120);
    expect(result.filesDone).toBe(1);
    expect(unreadable).toEqual([codex.path]);
  });

  it("второй проход дочитывает только новую строку, вклад не удваивается", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const first = await transcriptFile(path, jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));

    const pass1 = await scanTranscripts({ files: [first], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });
    expect(totalTokens(pass1.cache.files)).toBe(120);
    expect(pass1.filesDone).toBe(1);
    expect(pass1.bytesLeft).toBe(0);

    await appendFile(path, jsonl([assistantLine("2026-09-19T09:05:00.000Z", "claude-sonnet-5", { input: 50, output: 10 })]));
    const second = await listed(path);

    const pass2 = await scanTranscripts({ files: [second], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass2.cache.files)).toBe(180);
    expect(pass2.filesDone).toBe(1);
    expect(pass2.bytesLeft).toBe(0);
  });

  it("незаконченная последняя строка ждёт следующего прохода", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const complete = jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]);
    const incompleteTail = JSON.stringify(assistantLine("2026-09-19T09:05:00.000Z", "claude-sonnet-5", { input: 999, output: 999 })).slice(0, -5);
    const file = await transcriptFile(path, complete + incompleteTail);

    const pass1 = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass1.cache.files)).toBe(120);
    expect(pass1.filesDone).toBe(0);
    expect(pass1.bytesLeft).toBe(Buffer.byteLength(incompleteTail, "utf8"));

    const finishedLine = JSON.stringify(assistantLine("2026-09-19T09:05:00.000Z", "claude-sonnet-5", { input: 5, output: 5 }));
    await writeFile(path, complete + finishedLine + "\n", "utf8");
    const finished = await listed(path);

    const pass2 = await scanTranscripts({ files: [finished], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass2.cache.files)).toBe(130);
    expect(pass2.filesDone).toBe(1);
    expect(pass2.bytesLeft).toBe(0);
  });

  it("давно не менявшийся файл без перевода строки в конце дочитывается: хвост разбирается как последняя строка", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const complete = jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]);
    const tailWithoutNewline = JSON.stringify(assistantLine("2026-09-19T09:05:00.000Z", "claude-sonnet-5", { input: 5, output: 5 }));
    await writeFile(path, complete + tailWithoutNewline, "utf8");
    const writtenAt = new Date("2026-09-19T09:05:00Z");
    await utimes(path, writtenAt, writtenAt);
    const file = await listed(path);

    const whileWriting = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: new Date("2026-09-19T09:06:00Z") });
    const longAfter = await scanTranscripts({ files: [file], cache: whileWriting.cache, byteBudget: BIG_BUDGET, now: new Date("2026-09-19T12:00:00Z") });

    expect(whileWriting).toMatchObject({ filesDone: 0, bytesLeft: Buffer.byteLength(tailWithoutNewline, "utf8") });
    expect(longAfter).toMatchObject({ filesDone: 1, bytesLeft: 0 });
    expect(totalTokens(longAfter.cache.files)).toBe(130);
  });

  it("файл стал меньше — читается заново с нуля, старый вклад не остаётся", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const original = await transcriptFile(
      path,
      jsonl([
        hookFeedbackLine("2026-09-19T08:59:00.000Z"),
        assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 }),
        assistantLine("2026-09-19T09:01:00.000Z", "claude-sonnet-5", { input: 100, output: 20 }),
      ]),
    );
    const pass1 = await scanTranscripts({ files: [original], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });
    expect(totalTokens(pass1.cache.files)).toBe(240);

    const rewritten = await transcriptFile(path, jsonl([hookFeedbackLine("2026-09-19T09:59:00.000Z"), assistantLine("2026-09-19T10:00:00.000Z", "claude-opus-5", { input: 7, output: 3 })]));

    const pass2 = await scanTranscripts({ files: [rewritten], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass2.cache.files)).toBe(10);
    expect(pass2.filesDone).toBe(1);
  });

  it("бюджет байт за проход ограничивает чтение, следующий проход добирает остальное", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const replies = Array.from({ length: 5 }, (_, index) => assistantLine(`2026-09-19T09:0${index}:00.000Z`, "claude-sonnet-5", { input: 100, output: 0 }));
    const allLines = [hookFeedbackLine("2026-09-19T08:59:00.000Z"), ...replies];
    const serializedLines = allLines.map((line) => `${JSON.stringify(line)}\n`);
    const budgetForFirstReplyOnly = serializedLines.slice(0, 2).reduce((sum, line) => sum + Buffer.byteLength(line, "utf8"), 0);
    const file = await transcriptFile(path, serializedLines.join(""));

    const pass1 = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: budgetForFirstReplyOnly, now: NOW });

    expect(pass1.filesDone).toBe(0);
    expect(pass1.bytesLeft).toBeGreaterThan(0);
    expect(totalTokens(pass1.cache.files)).toBe(100);

    const stillFile = await listed(path);
    const pass2 = await scanTranscripts({ files: [stillFile], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(pass2.filesDone).toBe(1);
    expect(pass2.bytesLeft).toBe(0);
    expect(totalTokens(pass2.cache.files)).toBe(500);
  });

  it("вывод backlog в конце расшифровки без следующего ответа учитывается по последней модели", async () => {
    const root = await makeTempDir();
    const lines = [
      assistantLine("2026-09-19T09:00:00.000Z", "claude-opus-5", { input: 1, output: 1 }, [bashToolUse("toolu_1", "backlog list")]),
      toolResultLine("2026-09-19T09:00:01.000Z", "toolu_1", "x".repeat(30)),
    ];
    const file = await transcriptFile(join(root, "session.jsonl"), jsonl(lines));

    const { cache } = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    expect(Object.values(cache.files)[0]?.buckets).toContainEqual(expect.objectContaining({ kind: "cli", model: "claude-opus-5", tokens: expect.objectContaining({ cacheWrite5m: 10 }) }));
  });

  it("строка длиннее лимита прохода пропускается, следующие строки читаются", async () => {
    const root = await makeTempDir();
    const giant = JSON.stringify({ type: "user", message: { content: "x".repeat(500) } });
    const text = `${giant}\n${jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 7, output: 3 })])}`;
    const file = await transcriptFile(join(root, "session.jsonl"), text);

    let cache = emptyUsageCache();
    for (let pass = 0; pass < 10; pass++) cache = (await scanTranscripts({ files: [file], cache, byteBudget: 200, now: NOW })).cache;

    expect(Object.values(cache.files)[0]?.offset).toBe(file.size);
  });

  it.each([398, 798])("дочитывает строку из %i байт при постоянной записи в предыдущий файл", async (size) => {
    const root = await makeTempDir();
    const active = join(root, "active.jsonl");
    const file = await transcriptFile(join(root, "blocked.jsonl"), "x".repeat(size - 1) + "\n");
    let cache = emptyUsageCache();
    for (let pass = 0; pass < 4; pass++) {
      await appendFile(active, "{}\n");
      cache = (await scanTranscripts({ files: [await listed(active), file], cache, byteBudget: 400, now: NOW })).cache;
    }
    expect(cache.files[file.path]?.offset).toBe(size);
  });

  it("дочитывает расшифровку за длинной строкой, даже когда предыдущий файл постоянно дописывается", async () => {
    const root = await makeTempDir();
    const active = join(root, "active.jsonl");
    const timestamp = NOW.toISOString();
    const file = await transcriptFile(join(root, "large.jsonl"), jsonl(["x".repeat(900), hookFeedbackLine(timestamp), assistantLine(timestamp, "claude-sonnet-5", { input: 7, output: 3 })]));
    let cache = emptyUsageCache();
    for (let pass = 0; pass < 6; pass++) {
      await appendFile(active, "{}\n");
      const result = await scanTranscripts({ files: [await listed(active), file], cache, byteBudget: 400, now: NOW });
      expect(result.bytesRead).toBeLessThanOrEqual(400);
      cache = result.cache;
    }
    expect(totalTokens(cache.files)).toBe(10);
  });

  it("файл перезаписан с тем же размером — читается заново, старый вклад не остаётся", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const original = await transcriptFile(path, jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-opus-5", { input: 100, output: 20 })]));
    const pass1 = await scanTranscripts({ files: [original], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    await writeFile(path, jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-opus-5", { input: 300, output: 40 })]), "utf8");
    await utimes(path, new Date(), new Date(original.mtimeMs + 1000));
    const sameSize = await listed(path);
    expect(sameSize.size).toBe(original.size);
    const pass2 = await scanTranscripts({ files: [sameSize], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass2.cache.files)).toBe(340);
  });

  it.skipIf(process.platform === "win32")("файл, до которого не дошёл бюджет прохода, не открывается (на Windows chmod не запрещает чтение)", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const file = await transcriptFile(path, jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));
    await unreadable(path);

    const pass = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: 0, now: NOW });

    expect(pass).toMatchObject({ bytesRead: 0, bytesLeft: file.size, filesDone: 0 });
  });

  it.skipIf(process.platform === "win32")("дочитанный неизменный файл не открывается на следующих проходах, вклад сохраняется (на Windows chmod не запрещает чтение)", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const file = await transcriptFile(path, jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));
    const pass1 = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });
    await unreadable(path);

    const pass2 = await scanTranscripts({ files: [await listed(path)], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(totalTokens(pass2.cache.files)).toBe(120);
    expect(pass2.filesDone).toBe(1);
  });

  it("удалённая расшифровка сохраняет вклад, пока он попадает в окно из 12 недель истории", async () => {
    const root = await makeTempDir();
    const file = await transcriptFile(
      join(root, "session.jsonl"),
      jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]),
    );
    const pass1 = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: new Date("2026-09-19T12:00:00Z") });

    const soonAfter = await scanTranscripts({ files: [], cache: pass1.cache, byteBudget: BIG_BUDGET, now: new Date("2026-10-10T12:00:00Z") });
    const sixtyDaysAfter = await scanTranscripts({ files: [], cache: soonAfter.cache, byteBudget: BIG_BUDGET, now: new Date("2026-11-18T12:00:00Z") });
    const beyondTwelveWeeks = await scanTranscripts({ files: [], cache: sixtyDaysAfter.cache, byteBudget: BIG_BUDGET, now: new Date("2026-12-18T12:00:00Z") });

    expect(weeklyHookTokens(soonAfter.cache)).toBe(120);
    expect(soonAfter).toMatchObject({ filesDone: 0, bytesLeft: 0 });
    expect(weeklyHookTokens(sixtyDaysAfter.cache)).toBe(120);
    expect(usageBucketsOf(beyondTwelveWeeks.cache)).toEqual([]);
  });

  it("та же расшифровка под другим путём (симлинк ~/.claude, другой CLAUDE_CONFIG_DIR) не считается второй раз", async () => {
    const root = await makeTempDir();
    const lines = jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]);
    await writeFiles(root, { "old/proj1/session.jsonl": lines, "new/proj1/session.jsonl": lines });
    const pass1 = await scanTranscripts({ files: [await listed(join(root, "old/proj1/session.jsonl"))], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    const pass2 = await scanTranscripts({ files: [await listed(join(root, "new/proj1/session.jsonl"))], cache: pass1.cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(weeklyHookTokens(pass2.cache)).toBe(120);
  });

  it("кэш на диске после записи читается обратно", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const file = await transcriptFile(path, jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));
    const { cache } = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    await writeUsageCache(root, cache, failOnPathError);
    const reloaded = await readUsageCache(root);

    expect(reloaded).toEqual(cache);
  });

  it("тексты из расшифровок не попадают в файл кэша", async () => {
    const root = await makeTempDir();
    const path = join(root, "session.jsonl");
    const marker = `MARKER-${"x".repeat(40)}`;
    const lines = [
      assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 5, output: 5 }, [bashToolUse("toolu_1", "backlog list")]),
      toolResultLine("2026-09-19T09:00:01.000Z", "toolu_1", marker),
      assistantLine("2026-09-19T09:00:02.000Z", "claude-opus-5", { input: 1, output: 1 }),
    ];
    const file = await transcriptFile(path, jsonl(lines));
    const { cache } = await scanTranscripts({ files: [file], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });

    await writeUsageCache(root, cache, failOnPathError);
    const raw = await readFile(join(root, ".usage-cache.json"), "utf8");

    expect(raw).not.toContain(marker);
    expect(raw).not.toContain("MARKER-");
  });
});

function hookBucket(slot: string, input: number): UsageBucket {
  return { slot, cwd: CWD, model: "claude-sonnet-5", kind: "hook", tokens: { input, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 }, hookTurns: 0 };
}

function weeklyHookTokens(cache: UsageCache): number {
  return sum(reportOf(usageBucketsOf(cache)).weeks.map((week) => week.hookTokens));
}

function reportOf(buckets: readonly UsageBucket[]) {
  return costReport({ buckets, runs: [], projectOf: () => null, now: NOW, scan: SCAN });
}

describe("кэш другой версии или с испорченной записью", () => {
  function entryOf(file: TranscriptFile, buckets: unknown): unknown {
    return { size: file.size, mtimeMs: file.mtimeMs, offset: file.size, fingerprint: "old-rules", state: newTranscriptState(), buckets };
  }

  async function liveTranscript(root: string): Promise<TranscriptFile> {
    return transcriptFile(join(root, "live.jsonl"), jsonl([hookFeedbackLine("2026-09-19T08:59:00.000Z"), assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));
  }

  const oldRulesBuckets = [hookBucket("2026-09-19T09:00:00.000Z", 999)];

  it.each([
    { kind: "прежней версии", version: USAGE_CACHE_VERSION - 1, goneIn: "files", liveBuckets: oldRulesBuckets },
    { kind: "прежней версии, уже перенёсший удалённую сессию", version: USAGE_CACHE_VERSION - 1, goneIn: "carried", liveBuckets: oldRulesBuckets },
    { kind: "будущей версии (откат пакета)", version: USAGE_CACHE_VERSION + 1, goneIn: "files", liveBuckets: oldRulesBuckets },
    { kind: "текущей версии с испорченной записью", version: USAGE_CACHE_VERSION, goneIn: "files", liveBuckets: "испорчено" },
  ])("кэш $kind: удалённая сессия остаётся в 12-недельном графике, живая расшифровка пересчитана заново", async ({ version, goneIn, liveBuckets }) => {
    const root = await makeTempDir();
    const live = await liveTranscript(root);
    const gone: TranscriptFile = { path: join(root, "gone.jsonl"), size: 10, mtimeMs: 0 };
    const goneBuckets = [hookBucket("2026-08-20T09:00:00.000Z", 7)];
    const files = { [live.path]: entryOf(live, liveBuckets), ...(goneIn === "files" ? { [gone.path]: entryOf(gone, goneBuckets) } : {}) };
    const carried = goneIn === "carried" ? { [gone.path]: goneBuckets } : {};
    await writeFile(join(root, ".usage-cache.json"), JSON.stringify({ version, files, carried }), "utf8");

    const { cache } = await scanTranscripts({ files: [live], cache: await readUsageCache(root), byteBudget: BIG_BUDGET, now: NOW });
    await writeUsageCache(root, cache, failOnPathError);

    expect(weeklyHookTokens(await readUsageCache(root))).toBe(100 + 20 + 7);
  });

  it("удаление во время пересчёта не теряет прежний вклад и не удваивает первые строки", async () => {
    const root = await makeTempDir();
    const file = await liveTranscript(root);
    const previous = { ...emptyUsageCache(), carried: { [file.path]: [hookBucket(NOW.toISOString(), 45)] } };
    const first = await scanTranscripts({ files: [file], cache: previous, byteBudget: Math.floor(file.size / 2), now: NOW });
    expect(weeklyHookTokens(first.cache)).toBe(45);
    const removed = await scanTranscripts({ files: [], cache: first.cache, byteBudget: BIG_BUDGET, now: NOW });
    expect(weeklyHookTokens(removed.cache)).toBe(45);
  });

  it("одинаковые имена файлов разных субагентов не заменяют удалённую сессию", async () => {
    const root = await makeTempDir();
    const other = join(root, "old/subagents/agent-1.jsonl");
    const file = join(root, "new/subagents/agent-1.jsonl");
    await writeFiles(root, { "new/subagents/agent-1.jsonl": "{}\n" });
    const previous = { ...emptyUsageCache(), carried: { [other]: [hookBucket(NOW.toISOString(), 45)] } };
    const result = await scanTranscripts({ files: [await listed(file)], cache: previous, byteBudget: BIG_BUDGET, now: NOW });
    expect(weeklyHookTokens(result.cache)).toBe(45);
  });

  it.each([
    ["со временем владения", [{ main: "/projects/api", since: 1 }]],
    ["строкой, как в 0.14.1", "/projects/api"],
  ])("кэш прежней версии сохраняет запомненные репозитории worktree, записанные %s: запуски удалённых линий не уходят из проекта", async (_format, owners) => {
    const root = await makeTempDir();
    await writeFile(join(root, ".usage-cache.json"), JSON.stringify({ version: USAGE_CACHE_VERSION - 1, files: {}, carried: {}, worktreeRepos: { "/projects/spa-lanes/stats": owners } }), "utf8");

    expect((await readUsageCache(root)).worktreeRepos["/projects/spa-lanes/stats"]?.map((owner) => owner.main)).toEqual(["/projects/api"]);
  });

  it("кэш текущей версии без раздела перенесённых сессий не перечитывает расшифровки", async () => {
    const root = await makeTempDir();
    const live = await liveTranscript(root);
    const counted = await scanTranscripts({ files: [live], cache: emptyUsageCache(), byteBudget: BIG_BUDGET, now: NOW });
    await writeFile(join(root, ".usage-cache.json"), JSON.stringify({ version: USAGE_CACHE_VERSION, files: counted.cache.files }), "utf8");

    const pass = await scanTranscripts({ files: [live], cache: await readUsageCache(root), byteBudget: BIG_BUDGET, now: NOW });

    expect(pass.bytesRead).toBe(0);
    expect(weeklyHookTokens(pass.cache)).toBe(100 + 20);
  });
});

describe("обрезка корзин старше окна хранения", () => {
  function bucketAt(daysAgo: number, input: number): UsageBucket {
    return hookBucket(new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString(), input);
  }

  async function staleAndFreshFixture(root: string) {
    const path = join(root, "session.jsonl");
    const file = await transcriptFile(path, jsonl([assistantLine("2026-09-19T09:00:00.000Z", "claude-sonnet-5", { input: 100, output: 20 })]));
    const freshBucket = bucketAt(1, 5);
    const previous: UsageCacheEntry = {
      size: file.size,
      mtimeMs: file.mtimeMs,
      offset: file.size,
      fingerprint: "unchanged-fingerprint",
      state: newTranscriptState(),
      buckets: [bucketAt(100, 1000), freshBucket],
    };
    const cache: UsageCache = { ...emptyUsageCache(), files: { [path]: previous } };
    return { path, file, previous, cache, freshBucket };
  }

  it("запись полностью прочитанного файла: корзина старше окна уходит, файл не перечитывается", async () => {
    const root = await makeTempDir();
    const { path, file, previous, cache, freshBucket } = await staleAndFreshFixture(root);

    const result = await scanTranscripts({ files: [file], cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(result.bytesRead).toBe(0);
    expect(result.prunedBuckets).toBe(1);
    expect(result.cache.files[path]).toEqual({ ...previous, buckets: [freshBucket] });
    expect(reportOf(result.cache.files[path]?.buckets ?? [])).toEqual(reportOf(previous.buckets));
  });

  it("запись удалённого файла со свежей корзиной: старая корзина уходит, запись остаётся", async () => {
    const root = await makeTempDir();
    const { path, previous, cache, freshBucket } = await staleAndFreshFixture(root);

    const result = await scanTranscripts({ files: [], cache, byteBudget: BIG_BUDGET, now: NOW });

    expect(result.prunedBuckets).toBe(1);
    expect(result.cache.files).toEqual({});
    expect(result.cache.carried[path]).toEqual([freshBucket]);
    expect(reportOf(usageBucketsOf(result.cache))).toEqual(reportOf(previous.buckets));
  });
});
