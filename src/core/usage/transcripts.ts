import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import type { PathErrorHandler } from "../errors";
import { attributeLine, flushEstimates, newTranscriptState, transcriptLineSchema } from "../stats/cost/attribute";
import { attributeCodexLine } from "./attribute-codex";
import { sum } from "../numbers";
import { statsPeriod } from "../stats/weeks";
import { addTokens } from "../stats/cost/token-counts";
import type { TranscriptState, UsageBucket } from "../stats/cost/usage-state";
import { attemptReportingFailure, EMPTY_FINGERPRINT, listDir, NEWLINE, readAt, readFileAt, statOrNull, withFile } from "../store/fs-utils";
import { parseJson } from "../store/json-file";
import type { UsageCache, UsageCacheEntry } from "./usage-cache";
import { partition } from "../collections";
import { MINUTE_MS } from "../model/dates";
import { retainedSince } from "../model/history-window";

export type TranscriptFile = { path: string; size: number; mtimeMs: number; codex?: true };

export type ScanTranscriptsInput = {
  files: readonly TranscriptFile[];
  cache: UsageCache;
  byteBudget: number;
  now: Date;
  onUnreadable?: PathErrorHandler;
};

export type ScanTranscriptsResult = { cache: UsageCache; bytesRead: number; bytesLeft: number; filesDone: number; prunedBuckets: number };

const FINGERPRINT_BYTES = 256;
const ABANDONED_LINE_MS = 10 * MINUTE_MS;
const COUNTED_LINE_MARKERS = ['"type":"assistant"', '"type":"user"'];

export async function listTranscripts(claudeProjectsDir: string): Promise<TranscriptFile[]> {
  const files: TranscriptFile[] = [];
  for (const projectEntry of await listDir(claudeProjectsDir)) {
    if (!projectEntry.isDirectory()) continue;
    const projectDir = join(claudeProjectsDir, projectEntry.name);
    for (const entry of await listDir(projectDir)) {
      const entryPath = join(projectDir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(...(await listedFile(entryPath)));
        continue;
      }
      if (!entry.isDirectory()) continue;
      for (const subagentEntry of await listDir(join(entryPath, "subagents"), { recursive: true })) {
        if (subagentEntry.isFile() && subagentEntry.name.endsWith(".jsonl")) files.push(...(await listedFile(join(subagentEntry.parentPath, subagentEntry.name))));
      }
    }
  }
  return files;
}

async function listedFile(path: string): Promise<TranscriptFile[]> {
  const stats = await statOrNull(path);
  return stats === null ? [] : [{ path, size: stats.size, mtimeMs: stats.mtimeMs }];
}

export async function listCodexTranscripts(home: string, now: Date, onUnreadable: PathErrorHandler): Promise<TranscriptFile[]> {
  const retained = retainedSince(now);
  const bySession = new Map<string, TranscriptFile>();
  for (const folder of ["sessions", "archived_sessions"]) {
    const entries = await attemptReportingFailure(join(home, folder), (path) => listDir(path, { recursive: true }), onUnreadable);
    for (const entry of entries ?? []) {
      if (!entry.isFile() || !entry.name.startsWith("rollout-") || !entry.name.endsWith(".jsonl") || bySession.has(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const stat = await attemptReportingFailure(path, statOrNull, onUnreadable);
      if (stat !== null && stat.mtimeMs >= retained) bySession.set(entry.name, { path, size: stat.size, mtimeMs: stat.mtimeMs, codex: true });
    }
  }
  return [...bySession.values()];
}

type ChunkLimits = { longestReadableLine: number; now: Date };

type ScanStart = { offset: number; state: TranscriptState; buckets: UsageBucket[] };

export async function scanTranscripts({ files, cache, byteBudget, now, onUnreadable }: ScanTranscriptsInput): Promise<ScanTranscriptsResult> {
  let remainingBudget = byteBudget;
  const listedFiles: Record<string, UsageCacheEntry> = {};

  const [unfinished, remaining] = partition(files, ({ path }) => {
    const previous = cache.files[path];
    return previous !== undefined && previous.size > previous.offset;
  });

  for (const file of [...unfinished, ...remaining]) {
    const read = () => scanFile(file, cache.files[file.path], remainingBudget, { longestReadableLine: byteBudget, now });
    const result = onUnreadable === undefined ? await read() : await attemptReportingFailure(file.path, read, onUnreadable);
    if (result !== null) {
      listedFiles[file.path] = result.entry;
      remainingBudget -= result.budgetUsed;
    }
    await yieldToEventLoop();
  }

  const merged: UsageCache = { ...cache, files: listedFiles, carried: carryHistory(cache, listedFiles, now) };
  const { cache: pruned, prunedBuckets } = withoutStaleBuckets(merged, now);

  return {
    cache: pruned,
    bytesRead: byteBudget - remainingBudget,
    bytesLeft: sum(Object.values(listedFiles).map((entry) => entry.size - entry.offset)),
    filesDone: Object.values(listedFiles).filter((entry) => entry.offset === entry.size).length,
    prunedBuckets,
  };
}

type FileScan = { entry: UsageCacheEntry; budgetUsed: number };

async function scanFile(file: TranscriptFile, previous: UsageCacheEntry | undefined, budget: number, limits: ChunkLimits): Promise<FileScan> {
  if (previous && file.size === previous.offset && file.size === previous.size && file.mtimeMs === previous.mtimeMs) return { entry: previous, budgetUsed: 0 };
  const resumable = previous !== undefined && (await continues(file, previous));
  const start: ScanStart = resumable ? { offset: previous.offset, state: structuredClone(previous.state), buckets: previous.buckets } : { offset: 0, state: newTranscriptState(), buckets: [] };
  const chunkSize = Math.min(file.size - start.offset, budget);
  const scanned = await scanChunk(file, start, chunkSize, limits);
  const unmoved = resumable && scanned.offset === previous.offset;
  const fingerprint = unmoved ? previous.fingerprint : await fingerprintOf(file.path, scanned.offset);
  return { entry: { ...scanned, mtimeMs: file.mtimeMs, fingerprint }, budgetUsed: Math.max(chunkSize, 0) };
}

function withoutStaleBuckets(cache: UsageCache, now: Date) {
  let prunedBuckets = 0;
  const retained = retainedSince(now);
  const fresh = (buckets: UsageBucket[]) => {
    const kept = buckets.filter((bucket) => Date.parse(bucket.slot) >= retained);
    prunedBuckets += buckets.length - kept.length;
    return kept.length === buckets.length ? buckets : kept;
  };
  const pruned = {
    ...cache,
    files: Object.fromEntries(Object.entries(cache.files).map(([path, entry]) => [path, { ...entry, buckets: fresh(entry.buckets) }])),
    carried: Object.fromEntries(Object.entries(cache.carried).map(([path, buckets]) => [path, fresh(buckets)])),
  };
  return { cache: pruned, prunedBuckets };
}

function sessionKey(path: string): string {
  const parts = path.split(/[\\/]/u);
  const subagents = parts.lastIndexOf("subagents");
  if (subagents > 0) return parts.slice(subagents - 1).join("/");
  const name = basename(path);
  return name.startsWith("rollout-") ? name : parts.slice(-2).join("/");
}

function carryHistory(cache: UsageCache, listed: UsageCache["files"], now: Date): UsageCache["carried"] {
  const start = statsPeriod(now).from;
  const bySession = new Map(Object.keys(listed).map((path) => [sessionKey(path), path]));
  const carried: UsageCache["carried"] = {};
  const keep = (path: string, buckets: UsageBucket[]) => {
    if (!buckets.some((bucket) => Date.parse(bucket.slot) >= start)) return;
    const target = bySession.get(sessionKey(path)) ?? path;
    const active = listed[target];
    if (!active || active.offset < active.size) carried[target] = buckets;
  };
  for (const [path, entry] of Object.entries(cache.files)) if (!listed[path]) keep(path, entry.buckets);
  for (const [path, buckets] of Object.entries(cache.carried)) keep(path, buckets);
  return carried;
}

async function scanChunk(file: TranscriptFile, start: ScanStart, chunkSize: number, { longestReadableLine, now }: ChunkLimits): Promise<Omit<UsageCacheEntry, "fingerprint">> {
  if (chunkSize <= 0) return { size: file.size, offset: start.offset, state: start.state, buckets: start.buckets };

  const chunk = await readFileAt(file.path, start.offset, chunkSize);
  const tailAbandoned = start.offset + chunk.length === file.size && now.getTime() - file.mtimeMs >= ABANDONED_LINE_MS;
  const readableLength = tailAbandoned ? chunk.length : chunk.lastIndexOf(NEWLINE) + 1;
  if (readableLength === 0) {
    const lineTooLong = chunk.length >= longestReadableLine;
    return { size: file.size, offset: start.offset + (lineTooLong ? chunk.length : 0), state: start.state, buckets: start.buckets };
  }

  const bucketsByKey = new Map(start.buckets.map((bucket) => [bucketKey(bucket), bucket]));
  const readLine = file.codex ? attributeCodexLine : attributeClaudeLine;
  for (const line of chunk.subarray(0, readableLength).toString("utf8").split("\n")) {
    for (const addition of readLine(line, start.state)) addBucket(bucketsByKey, addition);
  }

  const offset = start.offset + readableLength;
  if (offset === file.size) for (const addition of flushEstimates(start.state)) addBucket(bucketsByKey, addition);
  return { size: file.size, offset, state: start.state, buckets: [...bucketsByKey.values()] };
}

function attributeClaudeLine(line: string, state: TranscriptState): UsageBucket[] {
  if (!COUNTED_LINE_MARKERS.some((marker) => line.includes(marker))) return [];
  const parsed = parseJson(line, transcriptLineSchema);
  return parsed === null ? [] : attributeLine(parsed, state);
}

async function continues(file: TranscriptFile, previous: UsageCacheEntry): Promise<boolean> {
  if (file.size < previous.size) return false;
  if (file.size === previous.size && file.mtimeMs === previous.mtimeMs) return true;
  return (await fingerprintOf(file.path, previous.offset)) === previous.fingerprint;
}

async function fingerprintOf(path: string, offset: number): Promise<string> {
  if (offset === 0) return EMPTY_FINGERPRINT;
  const edge = Math.min(FINGERPRINT_BYTES, offset);
  return withFile(path, async (handle) => {
    const head = await readAt(handle, 0, edge);
    const tail = await readAt(handle, offset - edge, edge);
    return createHash("sha1").update(head).update(tail).digest("hex");
  });
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function addBucket(buckets: Map<string, UsageBucket>, addition: UsageBucket): void {
  const key = bucketKey(addition);
  const existing = buckets.get(key);
  buckets.set(key, existing === undefined ? addition : combineBuckets(existing, addition));
}

function bucketKey(bucket: UsageBucket): string {
  if (bucket.history) return bucket.history.prefix;
  return JSON.stringify([bucket.slot, bucket.cwd, bucket.model, bucket.kind]);
}

function combineBuckets(existing: UsageBucket, addition: UsageBucket): UsageBucket {
  return { ...existing, tokens: addTokens(existing.tokens, addition.tokens), hookTurns: existing.hookTurns + addition.hookTurns };
}
