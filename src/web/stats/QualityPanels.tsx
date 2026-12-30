import { formatShare } from "../../core/stats/format";
import type { AccuracyRow, BranchRow, CategoryRow, FoundRow, GraphReport, MatchAccuracyRow, MethodAccuracyRow, OutcomeCounts, ProjectGraphRow, QualityReport, ReportPeriod } from "../../core/api/contract";
import { wholeFormatter } from "./value-format";
import { useLanguage, useMessages } from "../i18n";
import { AccuracyChart } from "./AccuracyChart";
import type { StatsMessages } from "./messages.ru";
import rowStyles from "./PanelRows.module.css";
import { Panel, PanelNote } from "./Panel";
import { usePeriodCaption } from "./period-caption";
import { StatsTable, type StatsTableRow } from "./StatsTable";
import { GrainPanel } from "./GrainPanel";
import { NO_VALUE } from "../labels";

type AccuracyTableRow = StatsTableRow<keyof StatsMessages["accuracyHead"]>;
type AccuracySplitRow = MethodAccuracyRow | MatchAccuracyRow;

type AccuracyReport = Pick<QualityReport, "accuracy" | "accuracyWeeks" | "accuracyDays" | "periods" | "methodAccuracy" | "matchAccuracy" | "modelAccuracy">;

export function AccuracyPanels({ report }: { report: AccuracyReport }) {
  const { accuracy: rows, accuracyWeeks: weeks, accuracyDays: days, periods: windows, methodAccuracy, matchAccuracy, modelAccuracy } = report;
  const { stats, core } = useMessages();
  const caption = usePeriodCaption();
  if (rows.length === 0) {
    return (
      <Panel title={stats.accuracyTitle} periodLabel={caption.of("weeks", windows.weeks)}>
        <PanelNote>{stats.noCandidates}</PanelNote>
      </Panel>
    );
  }

  const tablePeriod = caption.of("weeks", windows.weeks);
  const splits = [...methodAccuracy, ...matchAccuracy];
  const splitLabel = (split: AccuracySplitRow): string => {
    switch (split.evidence) {
      case "source-changed":
        return split.by === "unknown" ? stats.beforeMethodRecorded : stats.checkedBy(core.checkMethodLabel(split.by));
      case "duplicate":
        return split.by === "unknown" ? stats.beforeMatchRecorded : stats.matchedBy(core.duplicateMatchLabel(split.by));
    }
  };
  const splitOf = (evidence: AccuracyRow["evidence"]): AccuracyTableRow[] => splits.filter((split) => split.evidence === evidence).map((split) => splitRow(stats, split, splitLabel(split)));
  return (
    <>
      <GrainPanel title={stats.accuracyTitle} chart="accuracy" defaultGrain="week" weeks={weeks} days={days} windows={windows}>
        {({ grain, periods }) => (
          <>
            <AccuracyChart periods={periods} grain={grain} />
            <PanelNote>{stats.accuracyHint}</PanelNote>
          </>
        )}
      </GrainPanel>
      <Panel title={stats.accuracyByEvidenceTitle} periodLabel={tablePeriod}>
        <StatsTable
          label={stats.accuracyTable(tablePeriod)}
          head={stats.accuracyHead}
          rows={rows.flatMap((row): AccuracyTableRow[] => [
            {
              key: row.evidence,
              tone: row.evidence === "total" ? "total" : undefined,
              cells: { label: core.evidenceLabel(row.evidence), ...outcomeCells(row) },
            },
            ...splitOf(row.evidence).map((split) => ({ ...split, key: `${row.evidence}-${split.key}` })),
          ])}
        />
      </Panel>
      {modelAccuracy.length > 0 && (
        <Panel title={stats.modelAccuracyTitle} periodLabel={tablePeriod}>
          <StatsTable
            label={stats.modelAccuracyTable(tablePeriod)}
            head={{ ...stats.accuracyHead, label: stats.modelAccuracyColumn }}
            rows={modelAccuracy.map((row) => ({ key: row.model, cells: { label: row.model, ...outcomeCells(row) } }))}
          />
        </Panel>
      )}
    </>
  );
}

function splitRow(stats: StatsMessages, split: AccuracySplitRow, label: string): AccuracyTableRow {
  return { key: split.by, tone: "child", cells: { label: stats.splitRow(label), ...outcomeCells(split) } };
}

function outcomeCells({ candidates, closed, verified, open, precision }: OutcomeCounts) {
  return { candidates, closed, verified, open, precision: formatShare(precision) };
}

export function GraphPanel({ graph, period }: { graph: GraphReport; period: ReportPeriod }) {
  const { stats, core } = useMessages();
  const caption = usePeriodCaption();
  const { projects, filter } = graph;
  const whole = wholeFormatter(useLanguage());
  if (filter.filtered === 0 && projects.every((project) => project.state === "none")) {
    return (
      <Panel title={stats.graphTitle}>
        <PanelNote>
          {stats.graphMissing((text) => (
            <code key={text}>{text}</code>
          ))}
        </PanelNote>
      </Panel>
    );
  }
  return (
    <Panel title={stats.graphTitle}>
      <PanelNote>{stats.graphHint}</PanelNote>
      <div>
        <h3 className={rowStyles.subTitle}>{caption.labelled(stats.filteredTitle, period)}</h3>
        {filter.filtered === 0 ? (
          <PanelNote>{stats.nothingFiltered}</PanelNote>
        ) : (
          <StatsTable
            label={stats.filteredTable}
            head={stats.filteredHead}
            rows={[
              { key: "filtered", cells: { label: stats.filteredByGraph, candidates: filter.filtered } },
              { key: "caught", cells: { label: stats.filteredCaught, candidates: filter.caught } },
              { key: "missed", cells: { label: stats.filteredMissed, candidates: filter.missed } },
              { key: "quiet", cells: { label: stats.filteredQuiet, candidates: filter.quiet } },
            ]}
          />
        )}
      </div>
      <div>
        <h3 className={rowStyles.subTitle}>{stats.periodCaption(stats.projects, stats.periodNow)}</h3>
        <StatsTable
          label={stats.graphByProject}
          head={stats.graphHead}
          rows={projects.map((project) => ({
            key: project.projectId,
            cells: { label: project.name, state: core.graphStateLabel(project.state), pinned: project.pinned, resolved: resolvedCell(project, whole) },
          }))}
        />
      </div>
    </Panel>
  );
}

function resolvedCell({ state, pinned, resolved }: ProjectGraphRow, whole: (n: number) => string): string {
  if (state === "none" || state === "unreadable") return NO_VALUE;
  return `${whole(resolved)} (${formatShare(pinned === 0 ? null : resolved / pinned)})`;
}

export function CategoriesPanel({ rows, period }: { rows: CategoryRow[]; period: ReportPeriod }) {
  const { stats, core } = useMessages();
  const caption = usePeriodCaption();
  return (
    <Panel title={stats.categoriesTitle} periodLabel={caption.of("weeks", period)}>
      {rows.length === 0 ? (
        <PanelNote>{stats.categoriesEmpty}</PanelNote>
      ) : (
        <StatsTable
          label={stats.categoriesTitle}
          head={stats.categoriesHead}
          rows={rows.map((row) => ({ key: row.category, cells: { label: core.categoryRowLabel(row.category), open: row.open, weight: row.weight, created: row.created, closed: row.closed } }))}
        />
      )}
    </Panel>
  );
}

export function OriginPanel({ found, branches, period }: { found: FoundRow[]; branches: BranchRow[]; period: ReportPeriod }) {
  const { stats, core } = useMessages();
  const caption = usePeriodCaption();
  return (
    <Panel title={stats.originTitle} periodLabel={caption.of("weeks", period)}>
      <div>
        <h3 className={rowStyles.subTitle}>{stats.foundTitle}</h3>
        <StatsTable
          label={stats.foundTitle}
          head={stats.foundHead}
          rows={found.map((row) => ({ key: row.found, cells: { label: core.foundRowLabel(row.found), created: row.created, open: row.open, fixed: row.fixed } }))}
        />
      </div>
      <div>
        <h3 className={rowStyles.subTitle}>{stats.branchesTitle}</h3>
        {branches.length === 0 ? (
          <PanelNote>{stats.branchesEmpty}</PanelNote>
        ) : (
          <StatsTable
            label={stats.branchesTitle}
            head={stats.branchesHead}
            rows={branches.map((row) => ({ key: row.label, cells: { label: <code>{row.label}</code>, created: row.created, open: row.open } }))}
          />
        )}
      </div>
    </Panel>
  );
}
