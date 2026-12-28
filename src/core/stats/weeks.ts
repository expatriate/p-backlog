import { DAYS_PER_WEEK } from "../model/dates";
import { flowOver } from "./flow/flow-over";
import type { TaskHistory } from "./history";
import { consecutivePeriods, dayStart, period, type Period } from "./period";
import type { FlowPeriod } from "./types";
import { STATS_WEEKS } from "../model/history-window";

const MONDAY = 1;

function weekStart(now: Date, weeksAgo: number): number {
  const daysSinceMonday = (now.getDay() + DAYS_PER_WEEK - MONDAY) % DAYS_PER_WEEK;
  return dayStart(now, daysSinceMonday + weeksAgo * DAYS_PER_WEEK);
}

export function statsPeriod(now: Date): Period {
  return period(weekStart(now, STATS_WEEKS - 1), now.getTime());
}

export function weekWindows(now: Date): Period[] {
  return consecutivePeriods(now, STATS_WEEKS, weekStart);
}

export function weeklyFlow(histories: readonly TaskHistory[], now: Date): FlowPeriod[] {
  return flowOver(weekWindows(now), histories);
}
