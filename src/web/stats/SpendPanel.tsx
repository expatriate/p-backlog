import { useMemo } from "react";
import type { CostDay, CostPeriod, GrainPeriods } from "../../core/api/contract";
import { useLanguage, useMessages } from "../i18n";
import { COUNT_AXIS } from "./charts/chart-style";
import { PeriodChart } from "./charts/PeriodChart";
import type { SeriesEntry } from "./charts/series";
import { summarizeSpend } from "./summaries";
import { GrainPanel } from "./GrainPanel";
import { pricedCost, pricedCostText, wholeFormatter } from "./value-format";

const HOOK_TOKENS = "var(--chart-bar-warm)";
const CLI_TOKENS = "var(--chart-bar-neutral)";
const HOOK_RUNS = "var(--chart-line-green)";
const OTHER_RUNS = "var(--chart-line-yellow)";

function dayPeriod({ day, ...numbers }: CostDay): CostPeriod {
  return { start: day, ...numbers };
}

export function SpendPanel({ weeks, days, windows }: { weeks: CostPeriod[]; days: CostDay[]; windows: GrainPeriods }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const dayPeriods = useMemo(() => days.map(dayPeriod), [days]);
  const whole = wholeFormatter(language);
  const series: SeriesEntry<CostPeriod>[] = [
    { key: "hookTokens", label: stats.hookTurnTokens, tooltipLabel: stats.hookTurnsTooltip, shape: "bar", color: HOOK_TOKENS, stack: "tokens", format: stats.tokens },
    { key: "cliTokens", label: stats.cliOutputTokens, tooltipLabel: stats.cliOutput, shape: "bar", color: CLI_TOKENS, stack: "tokens", format: stats.tokens },
    { label: stats.apiPriceTooltip, format: (row) => pricedCostText(pricedCost(language, row), stats.unpricedNote) },
    { key: "hookRuns", label: stats.hookRuns, shape: "line", color: HOOK_RUNS, axis: "right", format: whole },
    { key: "cliRuns", label: stats.otherCommands, shape: "dashed", color: OTHER_RUNS, axis: "right", format: whole },
  ];
  return (
    <GrainPanel title={stats.spendBy} chart="spend" defaultGrain="day" weeks={weeks} days={dayPeriods} windows={windows}>
      {({ grain, periods, title }) => (
        <PeriodChart name={title} grain={grain} summary={stats.spendSummary(summarizeSpend(language, grain, periods, stats.unpricedNote))} data={periods} series={series} axes={{ right: COUNT_AXIS }} />
      )}
    </GrainPanel>
  );
}
