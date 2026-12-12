import type { GitRunner } from "../git/run";
import type { CommitUnit, FileLines, RepoCode } from "./types";
import { churnWindowStart } from "./code-window";
import { readCommitsSince, readLines, readUnits, type HistoryRange, type HistoryRead, type RepoRefs, type ScannedCommit } from "./git-code";

export type RepoScan = {
  head: string;
  shallow: string | null;
  main: string | null;
  commits: ScannedCommit[];
  units: CommitUnit[];
  lines: FileLines[];
};

type ScanRequest = { refs: RepoRefs; now: Date; previous: RepoScan | undefined; activityOnly?: boolean; runningActivity?: Promise<RepoScan | null> | undefined };

export function scanRepo(git: GitRunner, repo: string, { refs: { head, main, shallow = "" }, now, previous: cached, activityOnly, runningActivity }: ScanRequest) {
  if (head === null) return { code: Promise.resolve(null), activity: Promise.resolve(null), effect: Promise.resolve(null) };
  const previous = cached?.shallow === shallow ? cached : undefined;
  const since = churnWindowStart(now);
  if (previous && (activityOnly || previous.head === head) && previous.main === main) {
    const sinceMs = since.getTime();
    const commits = inWindow(previous.commits, sinceMs);
    const units = inWindow(previous.units, sinceMs);
    const effect = Promise.resolve(commits === previous.commits && units === previous.units ? previous : { ...previous, commits, units });
    const code = activityOnly ? null : { head, shallow, main: null, commits, lines: previous.lines, units: [] };
    return { code: Promise.resolve(code), activity: effect, effect };
  }
  const readActivity = async (): Promise<RepoScan | null> => {
    const units = main === null ? [] : await extendHistory((range) => readUnits(git, repo, since, { ...range, shallow }), main, historyOf(previous?.main, previous?.units));
    return units === null ? null : { head, shallow, main, commits: [], lines: [], units: windowOf(units, since) };
  };
  const activity = runningActivity ?? readActivity();
  if (activityOnly) {
    const effect = activity.then((changes) => (changes && previous ? { ...previous, main, units: changes.units } : null));
    return { code: Promise.resolve(null), activity, effect };
  }
  const code = Promise.all([
    extendHistory((range) => readCommitsSince(git, repo, since, { ...range, shallow }), head, historyOf(previous?.head, previous?.commits)),
    cached?.head === head && (previous || cached.lines.length > 0) ? cached.lines : readLines(git, repo, head),
  ]).then(([commits, lines]): RepoScan | null => (commits === null || lines === null ? null : { head, shallow, main: null, commits: windowOf(commits, since), lines, units: [] }));
  const effect = Promise.all([code, activity]).then(([files, changes]): RepoScan | null => (files === null || changes === null ? null : { ...files, main, units: changes.units }));
  return { code, activity, effect };
}

export function repoCodeOf(scan: RepoScan, now: Date, activityOnly = false): RepoCode {
  const since = churnWindowStart(now).getTime();
  const units = inWindow(scan.units, since);
  if (activityOnly) return { commits: [], lines: [], units };
  return { commits: inWindow(scan.commits, since).map(({ paths }) => paths), lines: scan.lines, units };
}

function inWindow<T extends { date: string }>(entries: T[], since: number): T[] {
  const oldest = entries.at(-1);
  if (oldest === undefined || Date.parse(oldest.date) >= since) return entries;
  return entries.filter(({ date }) => Date.parse(date) >= since);
}

type History<T> = { tip: string; entries: T[] };

function historyOf<T>(tip: string | null | undefined, entries: T[] | undefined): History<T> | undefined {
  return tip === undefined || tip === null || entries === undefined ? undefined : { tip, entries };
}

async function extendHistory<T>(read: (range: Omit<HistoryRange, "shallow">) => Promise<HistoryRead<T> | null>, tip: string, previous: History<T> | undefined): Promise<T[] | null> {
  if (previous?.tip === tip) return previous.entries;
  if (previous !== undefined) {
    const added = await read({ tip, after: previous.tip });
    if (added?.reachesAfter === true) return [...added.entries, ...previous.entries];
  }
  return (await read({ tip }))?.entries ?? null;
}

function windowOf<T extends { date: string }>(entries: readonly T[], since: Date): T[] {
  return entries.filter((entry) => Date.parse(entry.date) >= since.getTime()).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
