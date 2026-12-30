import type { FlowPeriod, GrainPeriods } from "../../core/api/contract";
import { useMessages } from "../i18n";
import { COUNT_AXIS } from "./charts/chart-style";
import { PeriodChart } from "./charts/PeriodChart";
import type { SeriesEntry } from "./charts/series";
import { summarizeIntake } from "./summaries";
import { GrainPanel } from "./GrainPanel";

const CREATED = "var(--chart-bar-warm)";

export function IntakePanel({ weeks, days, windows, backlogSince }: { weeks: FlowPeriod[]; days: FlowPeriod[]; windows: GrainPeriods; backlogSince: string | null }) {
  const { stats, core } = useMessages();
  const series: SeriesEntry<FlowPeriod>[] = [{ key: "created", label: stats.createdTasks, tooltipLabel: stats.flowCreated, shape: "bar", color: CREATED, format: (created) => core.count(created, "task") }];
  return (
    <GrainPanel title={stats.createdBy} chart="intake" defaultGrain="day" weeks={weeks} days={days} windows={windows}>
      {({ grain, periods, title, range }) => (
        <PeriodChart name={title} grain={grain} summary={stats.intakeSummary(summarizeIntake(grain, periods, { now: range.to, backlogSince }))} data={periods} series={series} axes={{ left: COUNT_AXIS }} />
      )}
    </GrainPanel>
  );
}
