import { formatWhole } from "../../core/i18n/format";
import type { CostCommand, CostModel, CostTotals, ReportPeriod } from "../../core/api/contract";
import { useLanguage, useMessages } from "../i18n";
import { Figure, FigureGroup } from "./Figure";
import { Panel, PanelNote } from "./Panel";
import { usePeriodCaption } from "./period-caption";
import { StatsTable } from "./StatsTable";
import { costValue, pricedAmount, pricedCost, unpricedNoteFor, wholeFormatter } from "./value-format";

export function CostFigures({ totals, period }: { totals: CostTotals; period: ReportPeriod }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const caption = usePeriodCaption();
  const whole = wholeFormatter(language);
  const money = pricedCost(language, totals);
  return (
    <FigureGroup periodLabel={caption.of("lastWeek", period)}>
      <Figure label={stats.backlogTokens} value={whole(totals.tokens)} note={stats.backlogTokensNote(whole(totals.hookTokens), whole(totals.cliTokens))} />
      <Figure label={stats.apiPrice} value={pricedAmount(money)} note={unpricedNoteFor(money, stats.unpricedNote)} />
      <Figure label={stats.hookTurns} value={whole(totals.hookTurns)} note={stats.hookRunsNote(whole(totals.hookRuns))} />
      <Figure label={stats.cliCalls} value={whole(totals.cliRuns)} />
    </FigureGroup>
  );
}

export function ModelsPanel({ models, period }: { models: CostModel[]; period: ReportPeriod }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const caption = usePeriodCaption();
  return (
    <Panel title={stats.byModel} periodLabel={caption.of("days", period)}>
      {models.length === 0 ? (
        <PanelNote>{stats.noModels}</PanelNote>
      ) : (
        <StatsTable
          label={stats.byModel}
          head={stats.modelsHead}
          rows={models.map((row) => ({
            key: `${row.model}:${row.fast}`,
            cells: { label: row.fast ? stats.fastModel(row.model) : row.model, tokens: formatWhole(language, row.tokens), cost: costValue(language, row.cost) },
          }))}
        />
      )}
    </Panel>
  );
}

export function CommandsPanel({ commands, period }: { commands: CostCommand[]; period: ReportPeriod }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const caption = usePeriodCaption();
  return (
    <Panel title={stats.commandsTitle} periodLabel={caption.of("days", period)}>
      {commands.length === 0 ? (
        <PanelNote>{stats.noCommands}</PanelNote>
      ) : (
        <StatsTable
          label={stats.commandsTitle}
          head={stats.commandsHead}
          rows={commands.map((command) => ({
            key: command.command,
            cells: {
              label: command.command,
              runs: formatWhole(language, command.runs),
              avgMs: stats.milliseconds(command.avgMs),
              avgRssMb: stats.mebibytes(command.avgRssMb),
              maxRssMb: stats.mebibytes(command.maxRssMb),
            },
          }))}
        />
      )}
    </Panel>
  );
}
