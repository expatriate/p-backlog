import { DAYS_PER_MONTH } from "../model/dates";
import { flowOver } from "./flow/flow-over";
import type { TaskHistory } from "./history";
import { consecutivePeriods, dayStart, type Period } from "./period";
import type { FlowPeriod } from "./types";

export const STATS_DAYS = DAYS_PER_MONTH;

export function dailyFlow(histories: readonly TaskHistory[], now: Date): FlowPeriod[] {
  return flowOver(dayWindows(now), histories);
}

export function dayWindows(now: Date): Period[] {
  return consecutivePeriods(now, STATS_DAYS, dayStart);
}
