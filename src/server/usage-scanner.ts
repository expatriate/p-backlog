import { outsideWorktreeRecorder } from "./worktree-history";
import { isDeepStrictEqual } from "node:util";
import { errorText, warnPathErrors, type PathErrorHandler } from "../core/errors";
import { MINUTE_MS } from "../core/model/dates";
import { BYTES_PER_MEBIBYTE, sum } from "../core/numbers";
import type { ScanProgress } from "../core/stats/types";
import { attemptReportingFailure } from "../core/store/fs-utils";
import { listCodexTranscripts, listTranscripts, scanTranscripts, type TranscriptFile } from "../core/usage/transcripts";
import { emptyUsageCache, readUsageCache, writeUsageCache, writeWorktreeHistory, type UsageCache, type UsageCacheEntry } from "../core/usage/usage-cache";
import type { LocalizedWarn } from "./messages";

export type UsageScannerOptions = {
  root: string;
  claudeProjectsDir: string;
  codexHome?: string;
  byteBudget?: number;
  intervalMs?: number;
  warn: LocalizedWarn;
  now?: () => Date;
};

export type UsageSnapshot = { cache: UsageCache; scan: ScanProgress; revision: number };

type PassEnd = "budget-spent" | "settled";

type Schedule = { running: false } | { running: true; timer?: ReturnType<typeof setTimeout> };

export type UsageScanner = {
  start: () => void;
  stop: () => Promise<void>;
  scanOnce: () => Promise<PassEnd>;
  scanIfNeverListed: () => void;
  snapshot: () => UsageSnapshot;
};

const DEFAULT_BYTE_BUDGET = 16 * BYTES_PER_MEBIBYTE;
const DEFAULT_INTERVAL_MS = MINUTE_MS;
export const CATCH_UP_DELAY_MS = 100;
const NOT_LISTED: ScanProgress = { listed: false, filesTotal: 0, filesDone: 0, bytesLeft: 0 };
const STOPPED: Schedule = { running: false };

export function createUsageScanner({ root, claudeProjectsDir, codexHome, byteBudget = DEFAULT_BYTE_BUDGET, intervalMs = DEFAULT_INTERVAL_MS, warn, now = () => new Date() }: UsageScannerOptions): UsageScanner {
  const initialCache = emptyUsageCache();
  let cache: UsageCache | null = null;
  let pendingWrite = false;
  let scan: ScanProgress = NOT_LISTED;
  let revision = 0;

  const reportPathError = warnPathErrors((line) => void warn(() => line));
  const recordOwners = outsideWorktreeRecorder(root);

  const setScan = (next: ScanProgress): void => {
    if (!scanEquals(scan, next)) revision += 1;
    scan = next;
  };

  const runPass = async (): Promise<PassEnd> => {
    const current = cache ?? (await readUsageCache(root));
    const moment = now();
    let readErrors = 0;
    const onUnreadable: PathErrorHandler = (path, error) => {
      readErrors += 1;
      reportPathError(path, error);
    };
    const files = await transcriptFiles(claudeProjectsDir, codexHome, moment, onUnreadable);
    setScan(progressBefore(files, current));
    const result = await scanTranscripts({ files, cache: current, byteBudget, now: moment, onUnreadable });
    const worktreeRepos = await recordOwners(result.cache, moment, readErrors === 0 && result.bytesLeft === 0);
    const next = { ...result.cache, worktreeRepos };
    const changed = cacheChanged(current, next);
    if (changed || (cache === null && cacheChanged(initialCache, next))) revision += 1;
    const previous = cache;
    cache = next;
    setScan({ listed: true, filesTotal: files.length, filesDone: result.filesDone, bytesLeft: result.bytesLeft });
    if (changed || pendingWrite) {
      const persisted = pendingWrite ? undefined : (previous ?? undefined);
      pendingWrite = true;
      await writeUsageCache(root, next, reportPathError, persisted);
      pendingWrite = false;
    } else if (previous === null && Object.keys(worktreeRepos).length > 0) {
      pendingWrite = true;
      await writeWorktreeHistory(root, worktreeRepos, reportPathError);
      pendingWrite = false;
    }
    return changed && result.bytesLeft > 0 && result.bytesRead >= byteBudget ? "budget-spent" : "settled";
  };

  return scheduleScanner({ runPass, intervalMs, warn, snapshot: () => ({ cache: cache ?? initialCache, scan, revision }) });
}

type ScannerSchedule = { runPass: () => Promise<PassEnd>; intervalMs: number; warn: LocalizedWarn; snapshot: UsageScanner["snapshot"] };

function scheduleScanner({ runPass, intervalMs, warn, snapshot }: ScannerSchedule): UsageScanner {
  let inFlight: Promise<PassEnd> | null = null;
  let schedule: Schedule = STOPPED;
  const scanOnce = (): Promise<PassEnd> => {
    inFlight ??= runPass()
      .catch(async (error: unknown): Promise<PassEnd> => {
        await warn((messages) => messages.transcriptsScanFailed(errorText(error)));
        return "settled";
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const tick = async (): Promise<void> => {
    const end = await scanOnce();
    if (schedule.running) schedule = { running: true, timer: setTimeout(() => void tick(), end === "budget-spent" ? CATCH_UP_DELAY_MS : intervalMs) };
  };

  return {
    start: () => {
      schedule = { running: true };
      void tick();
    },
    stop: async () => {
      if (schedule.running) clearTimeout(schedule.timer);
      schedule = STOPPED;
      await inFlight;
    },
    scanOnce,
    scanIfNeverListed: () => {
      if (!snapshot().scan.listed && inFlight === null) void scanOnce();
    },
    snapshot,
  };
}

async function transcriptFiles(claudeDir: string, codexHome: string | undefined, now: Date, onUnreadable: PathErrorHandler): Promise<TranscriptFile[]> {
  const claudeFiles = attemptReportingFailure(claudeDir, listTranscripts, onUnreadable);
  const codexFiles = codexHome === undefined ? [] : listCodexTranscripts(codexHome, now, onUnreadable);
  const [claude, codex] = await Promise.all([claudeFiles, codexFiles]);
  return [...(claude ?? []), ...codex];
}

function scanEquals(a: ScanProgress, b: ScanProgress): boolean {
  return a.listed === b.listed && a.filesTotal === b.filesTotal && a.filesDone === b.filesDone && a.bytesLeft === b.bytesLeft;
}

function cacheChanged(previous: UsageCache, next: UsageCache): boolean {
  const previousPaths = Object.keys(previous.files);
  const sameFileSet = previousPaths.length === Object.keys(next.files).length;
  const { files: previousFiles, ...previousRest } = previous;
  const { files: nextFiles, ...nextRest } = next;
  if (!sameFileSet || !isDeepStrictEqual(previousRest, nextRest)) return true;
  return previousPaths.some((path) => entryChanged(previousFiles[path], nextFiles[path]));
}

function entryChanged(previous: UsageCacheEntry | undefined, next: UsageCacheEntry | undefined): boolean {
  if (previous === undefined || next === undefined) return previous !== next;
  return previous.offset !== next.offset || previous.fingerprint !== next.fingerprint || !isDeepStrictEqual(previous.buckets, next.buckets);
}

function progressBefore(files: readonly TranscriptFile[], cache: UsageCache): ScanProgress {
  const offsetOf = (file: TranscriptFile) => {
    const cached = cache.files[file.path];
    return cached !== undefined && file.size >= cached.size ? cached.offset : 0;
  };
  return {
    listed: true,
    filesTotal: files.length,
    filesDone: files.filter((file) => offsetOf(file) === file.size).length,
    bytesLeft: sum(files.map((file) => file.size - offsetOf(file))),
  };
}
