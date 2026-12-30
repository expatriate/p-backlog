import { formatWhole } from "../../core/i18n/format";
import type { Language } from "../../core/i18n/language";
import type { EffectPeriod, EffectProject, EffectTotals, GrainPeriods, ReportPeriod } from "../../core/api/contract";
import { useLanguage, useMessages } from "../i18n";
import { EffectChart } from "./EffectChart";
import { linePrecision, formatEstimate, formatNoiseShare } from "./effect-format";
import type { StatsMessages } from "./messages.ru";
import { Figure, FigureGroup } from "./Figure";
import { Panel, PanelNote } from "./Panel";
import { usePeriodCaption } from "./period-caption";
import { StatsTable } from "./StatsTable";
import { codeAndTestsLines, linesAmount } from "./summaries";
import { GrainPanel } from "./GrainPanel";
import { NO_VALUE } from "../labels";

export function EffectFigures({ totals, period }: { totals: EffectTotals; period: ReportPeriod }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const caption = usePeriodCaption();
  const precision = linePrecision(totals);
  return (
    <FigureGroup periodLabel={caption.labelled(stats.effectWindow, period)}>
      <Figure
        label={stats.keptOut}
        value={stats.linesText(linesAmount(language, totals.deferredLines, precision))}
        note={`${keptOutNote(stats, language, totals)} · ${stats.codeAndTests(codeAndTestsLines(language, totals))}`}
      />
      <Figure label={stats.noiseWithoutBacklog} value={formatNoiseShare(totals.noiseShare, precision)} note={stats.noiseNote} />
      <Figure label={stats.deferredToBacklog} value={formatWhole(language, totals.deferredTasks)} note={stats.deferredNote(totals.fixedTasks, totals.openTasks)} />
      <Figure label={stats.pullRequestLines} value={formatWhole(language, totals.realLines)} />
    </FigureGroup>
  );
}

function keptOutNote(stats: StatsMessages, language: Language, totals: EffectTotals): string {
  const fixed = formatWhole(language, totals.fixedLines);
  if (totals.estimatedLines === null) return stats.keptOutPending(fixed);
  return stats.keptOutEstimated(fixed, formatEstimate(language, totals.estimatedLines));
}

export function EffectChartPanel({ weeks, days, windows, totals }: { weeks: EffectPeriod[]; days: EffectPeriod[]; windows: GrainPeriods; totals: EffectTotals }) {
  const { stats } = useMessages();
  return (
    <GrainPanel title={stats.chartNames.effect} chart="effect" defaultGrain="week" weeks={weeks} days={days} windows={windows}>
      {({ grain, periods }) => <EffectChart periods={periods} totals={totals} grain={grain} />}
    </GrainPanel>
  );
}

export function ProjectsPanel({ projects, period }: { projects: EffectProject[]; period: ReportPeriod }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const caption = usePeriodCaption();
  return (
    <Panel title={stats.byProject} periodLabel={caption.labelled(stats.effectWindow, period)}>
      {projects.length === 0 ? (
        <PanelNote>{stats.noCodeData}</PanelNote>
      ) : (
        <StatsTable
          label={stats.byProject}
          head={stats.projectsHead}
          rows={projects.map((project) => ({
            key: project.projectId,
            cells: {
              label: project.name,
              deferredTasks: project.deferredTasks,
              fixedLines: formatWhole(language, project.fixedLines),
              estimatedLines: project.estimatedLines === null ? NO_VALUE : formatEstimate(language, project.estimatedLines),
              realLines: formatWhole(language, project.realLines),
              noiseShare: formatNoiseShare(project.noiseShare, linePrecision(project)),
            },
          }))}
        />
      )}
    </Panel>
  );
}
