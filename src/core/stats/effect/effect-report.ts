import { formatLocalIso } from "../../model/dates";
import { isClosed } from "../../model/graph";
import { UNKNOWN, type Recorded } from "../../journal/events";
import type { TaskCategory } from "../../model/types";
import { fixCommitEntry, retainedFixes, type FixCommitEntry } from "../code/fixes";
import { createdIn, isFixedNow, type TaskHistory } from "../history";
import { remembered } from "../../remembered";
import { median, smallest, sum } from "../../numbers";
import { countBy } from "../../collections";
import type { Period } from "../period";
import { grainPeriods } from "../report-periods";
import { filterByProject, type ReportContext } from "../scope";
import type { CollectedCode, ProjectCode } from "../../code/types";
import type { EffectProject, EffectReport, EffectTotals, EffectPeriod, EffectNoise } from "../types";
import { dayWindows } from "../days";
import { statsPeriod, weekWindows } from "../weeks";

export const MIN_FIXES_FOR_ESTIMATE = 5;

type OpenDeferred = { kind: "open"; history: TaskHistory };
type FixedDeferred = { kind: "fixed"; history: TaskHistory; lines: number; testLines: number; at: number };
type Deferred = OpenDeferred | FixedDeferred;
type TimedUnit = { at: number; lines: number };
type FixSize = { lines: number; testLines: number };
type FixSample = FixSize & { category: Recorded<TaskCategory> | undefined };
type Estimate = (category: Recorded<TaskCategory> | undefined) => FixSize | null;

export function effectReport(context: ReportContext, code: CollectedCode, wholeBacklog: ReportContext): EffectReport {
  const {
    input: { now, projectId },
    histories,
  } = context;
  const statsWindow = statsPeriod(now);
  const projects = filterByProject(code.projects, projectId, (project) => project.projectId).filter((project) => project.repos.length > 0);
  const deferredByAgent = createdIn(histories, statsWindow).filter((history) => history.found === "incidental");
  const deferred = buildDeferred(deferredByAgent, retainedFixes(histories, now), code);
  const estimate = estimator(estimateSamples(retainedFixes(wholeBacklog.histories, now), code));
  const activity = projects.map((project) => projectActivity(project, histories, statsWindow));
  const periodUnits = activity.flatMap(({ units }) => units);
  const totals = totalsOf(
    deferred,
    activity.flatMap(({ adopted }) => adopted),
    estimate,
  );
  return {
    ...context.head,
    periods: grainPeriods(now),
    unavailableRepos: code.unavailableRepos,
    totals: projects.length > 0 ? totals : { ...totals, noiseShare: null, noiseMissing: "no-repos" },
    weeks: effectPeriodsOf(weekWindows(now), deferred, periodUnits, estimate),
    days: effectPeriodsOf(dayWindows(now), deferred, periodUnits, estimate),
    projects: activity.map(({ project, adopted }) =>
      projectEffect(
        project,
        totalsOf(
          deferred.filter((item) => item.history.projectId === project.projectId),
          adopted,
          estimate,
        ),
      ),
    ),
  };
}

function projectActivity(project: ProjectCode, histories: readonly TaskHistory[], statsWindow: Period) {
  const firstCreated = smallest(histories.filter((history) => history.projectId === project.projectId).map((history) => history.createdAt));
  const units = project.repos.flatMap((repo) => repo.units.map(({ date, lines }) => ({ at: Date.parse(date), lines }))).filter(({ at }) => statsWindow.contains(at));
  return { project, units, adopted: firstCreated === null ? units : units.filter(({ at }) => at >= firstCreated) };
}

function projectEffect({ projectId, name }: ProjectCode, { realLines, deferredTasks, fixedLines, estimatedLines, noiseShare }: EffectTotals): EffectProject {
  return { projectId, name, realLines, deferredTasks, fixedLines, estimatedLines, noiseShare };
}

function fixEntryOf(history: TaskHistory, code: CollectedCode): FixCommitEntry | undefined {
  return isFixedNow(history) ? fixCommitEntry(history, code.fixCommits) : undefined;
}

function buildDeferred(candidates: readonly TaskHistory[], commitSharers: readonly TaskHistory[], code: CollectedCode): Deferred[] {
  const sharersByCommit = countBy(
    commitSharers.flatMap((history) => fixEntryOf(history, code)?.key ?? []),
    (key) => key,
  );
  return candidates.flatMap((history): Deferred[] => {
    if (!isClosed(history.finalStatus)) return [{ kind: "open", history }];
    const entry = fixEntryOf(history, code);
    if (entry === undefined) return [];
    const sharers = sharersByCommit.get(entry.key) ?? 1;
    return [{ kind: "fixed", history, lines: entry.commit.lines / sharers, testLines: entry.commit.testLines / sharers, at: Date.parse(entry.commit.landedAt ?? entry.commit.date) }];
  });
}

function estimateSamples(histories: readonly TaskHistory[], code: CollectedCode): FixSample[] {
  const seen = new Map<string, FixSample>();
  for (const history of histories) {
    const entry = fixEntryOf(history, code);
    if (entry === undefined || seen.has(entry.key)) continue;
    seen.set(entry.key, { category: history.category, lines: entry.commit.lines, testLines: entry.commit.testLines });
  }
  return [...seen.values()];
}

function estimator(samples: readonly FixSample[]): Estimate {
  const overall = sizeOf(samples);
  if (overall === null) return () => null;
  const byCategory = new Map<TaskCategory, FixSize>();
  return (category) => {
    if (category === undefined || category === UNKNOWN) return overall;
    return remembered(byCategory, category, () => sizeOf(samples.filter((sample) => sample.category === category)) ?? overall);
  };
}

function sizeOf(samples: readonly FixSample[]): FixSize | null {
  const lines = samples.length < MIN_FIXES_FOR_ESTIMATE ? null : median(samples.map((sample) => sample.lines));
  if (lines === null) return null;
  const totalLines = sum(samples.map((sample) => sample.lines));
  const testShare = totalLines === 0 ? 0 : sum(samples.map((sample) => sample.testLines)) / totalLines;
  return { lines, testLines: lines * testShare };
}

function totalsOf(deferred: readonly Deferred[], units: readonly TimedUnit[], estimate: Estimate): EffectTotals {
  const { fixed, open } = byKind(deferred);
  const estimated = estimatedSizeOf(open, estimate);
  const estimatedLines = estimated?.lines ?? null;
  const realLines = sum(units.map((unit) => unit.lines));
  const fixedLines = sum(fixed.map((item) => item.lines));
  const deferredLines = fixedLines + (estimatedLines ?? 0);
  return {
    realLines,
    fixedTasks: fixed.length,
    fixedLines,
    openTasks: open.length,
    deferredTasks: fixed.length + open.length,
    estimatedLines,
    deferredLines,
    deferredTestLines: sum(fixed.map((item) => item.testLines)) + (estimated?.testLines ?? 0),
    ...noiseOf({ realLines, deferredTasks: deferred.length, deferredLines, estimatedLines }),
  };
}

function noiseOf({ realLines, deferredTasks, deferredLines, estimatedLines }: Pick<EffectTotals, "realLines" | "deferredTasks" | "deferredLines" | "estimatedLines">): EffectNoise {
  if (realLines === 0) return { noiseShare: null, noiseMissing: "no-lines" };
  if (deferredTasks === 0) return { noiseShare: null, noiseMissing: "no-deferred-tasks" };
  if (estimatedLines === null) return { noiseShare: null, noiseMissing: "estimate-pending" };
  return { noiseShare: Math.min(1, deferredLines / (realLines + estimatedLines)), noiseMissing: null };
}

function byKind(deferred: readonly Deferred[]): { fixed: FixedDeferred[]; open: OpenDeferred[] } {
  return { fixed: deferred.filter((item) => item.kind === "fixed"), open: deferred.filter((item) => item.kind === "open") };
}

function estimatedSizeOf(open: readonly OpenDeferred[], estimate: Estimate): FixSize | null {
  const estimates = open.map((item) => estimate(item.history.category));
  if (estimates.some((size) => size === null)) return null;
  const sizes = estimates.filter((size) => size !== null);
  return { lines: sum(sizes.map((size) => size.lines)), testLines: sum(sizes.map((size) => size.testLines)) };
}

function effectPeriodsOf(windows: readonly Period[], deferred: readonly Deferred[], periodUnits: readonly TimedUnit[], estimate: Estimate): EffectPeriod[] {
  const { fixed, open } = byKind(deferred);
  return windows.map((window) => {
    const rawRealLines = sum(periodUnits.filter((unit) => window.contains(unit.at)).map((unit) => unit.lines));
    const fixedInWindow = fixed.filter((item) => window.contains(item.at));
    const openInWindow = open.filter((item) => window.contains(item.history.createdAt));
    const fixedLinesInWindow = sum(fixedInWindow.map((item) => item.lines));
    const estimatedInWindow = estimatedSizeOf(openInWindow, estimate);
    const deferredLines = fixedLinesInWindow + (estimatedInWindow?.lines ?? 0);
    return {
      start: formatLocalIso(new Date(window.from)),
      onTopicLines: Math.max(0, rawRealLines - fixedLinesInWindow),
      deferredLines,
      deferredTestLines: sum(fixedInWindow.map((item) => item.testLines)) + (estimatedInWindow?.testLines ?? 0),
      estimatedLines: estimatedInWindow?.lines ?? null,
      deferredTasks: fixedInWindow.length + openInWindow.length,
    };
  });
}
