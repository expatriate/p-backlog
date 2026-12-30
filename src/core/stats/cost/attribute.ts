import { z } from "zod";
import { addTokens, tokensGrowth, totalTokens, ZERO_TOKENS, type TokenCounts } from "./token-counts";
import type { TranscriptState, UsageBucket } from "./usage-state";
import { isBacklogHookFeedback } from "../../hook-signature";
import { modelKey } from "./pricing";
import { invokesBacklog } from "./shell-commands";
import { SKILL_NAME } from "../../skill-name";
import { HOUR_MS } from "../../model/dates";

type LineContext = { slot: string; cwd: string };

const FAST_SPEED = "fast";

const SYNTHETIC_MODEL = "<synthetic>";

const UNKNOWN_MODEL = "unknown";

const SKILL_PREAMBLE = "Base directory for this skill:";

const BACKLOG_SKILL_PATH = `/skills/${SKILL_NAME}`;

const CHARS_PER_TOKEN = 3;

const PENDING_TOOL_LIMIT = 64;

const ZONE_OFFSETS_PER_HOUR = 4;

const ZONE_OFFSET_STEP_MS = HOUR_MS / ZONE_OFFSETS_PER_HOUR;

const BASH_TOOL = "Bash";

const usageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
    cache_creation_input_tokens: z.number().optional(),
    speed: z.string().optional(),
    cache_creation: z.object({ ephemeral_5m_input_tokens: z.number().optional(), ephemeral_1h_input_tokens: z.number().optional() }).passthrough().optional(),
  })
  .passthrough();

type Usage = z.infer<typeof usageSchema>;

const assistantMessageSchema = z.object({ id: z.string().optional(), model: z.string().optional(), usage: usageSchema.optional(), content: z.array(z.unknown()).optional() }).passthrough();

const userMessageSchema = z.object({ content: z.unknown().optional() }).passthrough();

const toolUseBlockSchema = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.unknown().optional() }).passthrough();

const toolResultBlockSchema = z.object({ type: z.literal("tool_result"), tool_use_id: z.string().optional(), content: z.unknown().optional() }).passthrough();

const textBlockSchema = z.object({ type: z.literal("text"), text: z.string() }).passthrough();

const bashInputSchema = z.object({ command: z.string() }).passthrough();

export const transcriptLineSchema = z
  .object({ type: z.string().optional(), timestamp: z.string().optional(), cwd: z.string().optional(), isMeta: z.boolean().optional(), message: z.unknown().optional() })
  .passthrough();

type TranscriptLine = z.infer<typeof transcriptLineSchema>;

export function newTranscriptState(): TranscriptState {
  return { hookOpen: false, lastModel: null, lastMessageId: null, lastMessageTokens: null, pending: {}, pendingEstimates: [] };
}

export function attributeLine({ type, timestamp, cwd, isMeta, message }: TranscriptLine, state: TranscriptState): UsageBucket[] {
  const context: LineContext = { slot: typeof timestamp === "string" ? slotOf(timestamp) : "", cwd: cwd ?? "" };

  if (type === "assistant") return attributeAssistant(message, state, context);
  if (type !== "user") return [];
  const content = userContentOf(message);
  if (isToolResultOnly(content)) {
    resolveToolResults(content, state, context);
    return [];
  }
  if (isMeta === true) return attributeMetaText(textOf(content), state, context);
  state.hookOpen = false;
  return [];
}

function attributeAssistant(rawMessage: unknown, state: TranscriptState, context: LineContext): UsageBucket[] {
  const message = assistantMessageSchema.safeParse(rawMessage);
  if (!message.success) return [];
  const { id, model, usage, content } = message.data;
  const buckets: UsageBucket[] = [];
  const repeatOfCountedMessage = id !== undefined && id === state.lastMessageId;
  if (usage !== undefined && isPricedModel(model)) {
    const tokens = tokensFrom(usage);
    const pricedModel = modelKey({ model, fast: usage.speed === FAST_SPEED, tokens });
    if (repeatOfCountedMessage) {
      const counted = state.lastMessageTokens ?? tokens;
      const growth = tokensGrowth(counted, tokens);
      state.lastMessageTokens = addTokens(counted, growth);
      if (state.hookOpen && totalTokens(growth) > 0) buckets.push({ ...context, model: pricedModel, kind: "hook", tokens: growth, hookTurns: 0 });
    } else {
      state.lastModel = pricedModel;
      state.lastMessageId = id ?? null;
      state.lastMessageTokens = tokens;
      if (state.hookOpen) buckets.push({ ...context, model: pricedModel, kind: "hook", tokens, hookTurns: 0 });
      buckets.push(...drainEstimates(state, pricedModel));
    }
  }
  if (content !== undefined) for (const block of content) registerToolUseBlock(block, state);
  return buckets;
}

function isPricedModel(model: string | undefined): model is string {
  return model !== undefined && model !== "" && model !== SYNTHETIC_MODEL;
}

function userContentOf(rawMessage: unknown): unknown {
  const message = userMessageSchema.safeParse(rawMessage);
  return message.success ? message.data.content : undefined;
}

function attributeMetaText(text: string, state: TranscriptState, context: LineContext): UsageBucket[] {
  if (isBacklogHookFeedback(text)) {
    state.hookOpen = true;
    return [{ ...context, model: state.lastModel ?? UNKNOWN_MODEL, kind: "hook", tokens: ZERO_TOKENS, hookTurns: 1 }];
  }
  if (!state.hookOpen && text.startsWith(SKILL_PREAMBLE) && text.replaceAll("\\", "/").includes(BACKLOG_SKILL_PATH)) {
    state.pendingEstimates.push({ kind: "skill", chars: text.length, ...context });
  }
  return [];
}

function resolveToolResults(blocks: unknown[], state: TranscriptState, context: LineContext): void {
  for (const raw of blocks) {
    const block = toolResultBlockSchema.safeParse(raw);
    if (!block.success || block.data.tool_use_id === undefined) continue;
    const kind = state.pending[block.data.tool_use_id];
    if (kind === undefined) continue;
    if (!state.hookOpen) state.pendingEstimates.push({ kind, chars: textOf(block.data.content).length, ...context });
    Reflect.deleteProperty(state.pending, block.data.tool_use_id);
  }
}

function registerToolUseBlock(raw: unknown, state: TranscriptState): void {
  const block = toolUseBlockSchema.safeParse(raw);
  if (!block.success) return;
  if (block.data.name === BASH_TOOL) {
    const input = bashInputSchema.safeParse(block.data.input);
    if (!input.success || !invokesBacklog(input.data.command)) return;
    rememberToolCall(state, block.data.id, "cli");
  }
}

export function rememberToolCall(state: TranscriptState, id: string, kind: TranscriptState["pending"][string]): void {
  state.pending[id] = kind;
  const ids = Object.keys(state.pending);
  for (const expiredId of ids.slice(0, Math.max(0, ids.length - PENDING_TOOL_LIMIT))) Reflect.deleteProperty(state.pending, expiredId);
}

export function flushEstimates(state: TranscriptState): UsageBucket[] {
  return state.lastModel === null ? [] : drainEstimates(state, state.lastModel);
}

function drainEstimates(state: TranscriptState, model: string): UsageBucket[] {
  const buckets = state.pendingEstimates.map((estimate): UsageBucket => ({
    slot: estimate.slot,
    cwd: estimate.cwd,
    model,
    kind: estimate.kind,
    tokens: { ...ZERO_TOKENS, cacheWrite5m: estimateTextTokens(estimate.chars) },
    hookTurns: 0,
  }));
  state.pendingEstimates = [];
  return buckets;
}

export function estimateTextTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function isToolResultOnly(content: unknown): content is unknown[] {
  return Array.isArray(content) && content.length > 0 && content.every((block) => toolResultBlockSchema.safeParse(block).success);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const parsed = textBlockSchema.safeParse(block);
      return parsed.success ? parsed.data.text : "";
    })
    .join("");
}

function tokensFrom(usage: Usage): TokenCounts {
  const creation = usage.cache_creation;
  const cacheWrite5m = creation === undefined ? (usage.cache_creation_input_tokens ?? 0) : (creation.ephemeral_5m_input_tokens ?? 0);
  const cacheWrite1h = creation === undefined ? 0 : (creation.ephemeral_1h_input_tokens ?? 0);
  return { input: usage.input_tokens ?? 0, cacheWrite5m, cacheWrite1h, cacheRead: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens ?? 0 };
}

export function slotOf(timestamp: string): string {
  const moment = Date.parse(timestamp);
  return Number.isNaN(moment) ? "" : new Date(moment - (moment % ZONE_OFFSET_STEP_MS)).toISOString();
}
