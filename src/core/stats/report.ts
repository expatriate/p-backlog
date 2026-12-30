import { UNKNOWN } from "../journal/events";
import { ageBreakdown, closingBreakdown, hotspots } from "./breakdowns";
import { scopeLabel } from "./format";
import { createdIn, isOpenAt, lastingClosingOfIn, lastingClosingsIn, type TaskHistory } from "./history";
import { median, nearestRank, sum } from "../numbers";
import { trailingSpan, type Period, type Span } from "./period";
import { grainPeriods, lastDaysPeriod, reportPeriod } from "./report-periods";
import type { ReportContext } from "./scope";
import { PRIORITY_WEIGHT } from "./weights";
import type { PreviousTotals, StatsReport, StatsTotals } from "./types";
import { dailyFlow } from "./days";
import { daysBetween, WEEK_MS } from "../model/dates";
import { statsPeriod, weeklyFlow } from "./weeks";

const TAIL_FRACTION = 0.9;

export function statsReport(context: ReportContext): StatsReport {
  const {
    input: { now, projectId },
    histories,
    openTasks,
  } = context;
  const period = statsPeriod(now);
  const lastWeek = trailingSpan(now.getTime(), WEEK_MS);

  return {
    ...context.head,
    periods: { ...grainPeriods(now), totals: reportPeriod(lastWeek) },
    totals: totals(context, { period, lastWeek }),
    weeks: weeklyFlow(histories, now),
    days: dailyFlow(histories, now),
    hotspots: hotspots(openTasks, scopeLabel(projectId)),
    age: ageBreakdown(openTasks, now),
    closing: closingBreakdown(histories, period),
  };
}

function totals({ histories, input: { now }, scope: { journalStart } }: ReportContext, { period, lastWeek }: { period: Period; lastWeek: Span }): StatsTotals {
  const nowMs = now.getTime();
  const openNow = histories.filter((history) => isOpenAt(history, nowMs));
  const ages = openNow.map((history) => daysBetween(history.createdAt, nowMs));
  const leadTimes = leadTimesIn(histories, period);
  const today = lastDaysPeriod(now, 1);
  return {
    open: ages.length,
    createdToday: createdIn(histories, today).length,
    closedToday: lastingClosingsIn(histories, today).length,
    openWeight: sum(openNow.map(priorityWeight)),
    createdLastWeek: createdIn(histories, lastWeek).length,
    closedLastWeek: lastingClosingsIn(histories, lastWeek).length,
    ageMedianDays: median(ages),
    leadTimeMedianDays: median(leadTimes),
    leadTimeP90Days: nearestRank(leadTimes, TAIL_FRACTION),
    previous: previousTotals(histories, nowMs, journalStart),
  };
}

function priorityWeight({ priority }: TaskHistory): number {
  return priority === undefined || priority === UNKNOWN ? 0 : PRIORITY_WEIGHT[priority];
}

function previousTotals(histories: readonly TaskHistory[], nowMs: number, journalStart: number | null): PreviousTotals | null {
  const weekAgo = nowMs - WEEK_MS;
  if (journalStart === null || journalStart > weekAgo) return null;
  const weekBefore = trailingSpan(weekAgo, WEEK_MS);
  const openThen = histories.filter((history) => isOpenAt(history, weekAgo));
  return {
    open: openThen.length,
    net: createdIn(histories, weekBefore).length - lastingClosingsIn(histories, weekBefore).length,
    ageMedianDays: median(openThen.map((history) => daysBetween(history.createdAt, weekAgo))),
    leadTimeMedianDays: median(leadTimesIn(histories, weekBefore)),
  };
}

function leadTimesIn(histories: readonly TaskHistory[], span: Span): number[] {
  return histories.flatMap((history) => {
    const closing = lastingClosingOfIn(history, span);
    return closing === undefined ? [] : [daysBetween(history.createdAt, closing.at)];
  });
}
