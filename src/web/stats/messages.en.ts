import { formatDay, formatDecimal, formatWhole } from "../../core/i18n/format";
import { countEn, NBSP, pluralEn } from "../../core/i18n/plural";
import type { ChartStep, Grain } from "./charts/chart-style";
import type { StatsMessages } from "./messages.ru";
import type { StatsConstants } from "./stats-constants";
import type { LinesAmount } from "./summaries";

const whole = formatWhole.bind(null, "en");
const dayCount = (n: number): string => countEn(n, "day", "days");
const CHART_STEPS: Record<ChartStep, string> = { day: "day", week: "week", sample: "sample" };

const PERIOD_FORMS: Record<Grain, [string, string]> = { week: ["week", "weeks"], day: ["day", "days"] };
const PER_PERIOD: Record<Grain, string> = { week: "a week", day: "a day" };
const AVERAGE_SINCE: Record<Grain, string> = { week: "since the week of", day: "since" };
const LAST_PERIOD: Record<Grain, string> = { week: "in the latest week with decisions", day: "on the last day with decisions" };

const periods = (grain: Grain, n: number): string => countEn(n, ...PERIOD_FORMS[grain]);
const tasks = (n: number): string => countEn(n, "task", "tasks");
const tokens = (n: number): string => countEn(n, "token", "tokens");

function linesText({ formatted, count }: LinesAmount): string {
  return `${formatted}${NBSP}${pluralEn(count, "line", "lines")}`;
}

export function createStatsEn(constants: StatsConstants): StatsMessages {
  const { week, month, quarter } = constants.ageDays;
  const fixes = countEn(constants.minFixesForEstimate, "fix", "fixes");
  const churnPeriod = dayCount(constants.churnDays);
  const statsPeriod = countEn(constants.statsWeeks, "week", "weeks");
  const memoryHistoryPeriod = countEn(constants.memoryHistoryHours, "hour", "hours");
  const effectWindow = `${statsPeriod} (since adoption, if later)`;
  const estimateLater = `the estimate appears after ${fixes}`;

  return {
    heading: (scopeName) => `Statistics · ${scopeName}`,
    alerts: "Alerts",
    tabsLabel: "Statistics sections",
    tabs: { overview: "Overview", code: "Code", quality: "Quality", effect: "Effect", cost: "Cost" },

    invalidJournalLines: (n) => `Could not parse journal lines: ${whole(n)}. They are left out of the statistics — check the line format in the project's journal.jsonl.`,
    unknownJournalLines: (n) => `Journal lines with an unknown value: ${whole(n)}. A renamed value (category, how found, resolution) is shown as "unknown", but is counted in the breakdowns.`,
    unparsedTasks: (n) => `Could not parse task files: ${whole(n)}. The statistics use their last status from the journal; fix the files — backlog check shows the errors.`,
    noTasks: "No tasks yet.",
    projectNotFound: "Project not found.",
    loading: "Calculating statistics…",
    journalEmpty: "The journal is still empty; everything is built from the dates in the task files.",
    journalSince: (date) => `The journal has been kept since ${date}; before that, dates come from the task files. Tasks deleted before then are not in the statistics.`,
    unavailableRepo: (repo) => `No access to the repository: ${repo}. Check the path in repos of project.md and that it is a git repository.`,
    tableLabel: (label) => `Table "${label}"`,
    noCodeData: "No code data: the projects have no accessible repositories",
    folders: "Folders",
    projects: "Projects",

    periodWindows: { weeks: statsPeriod, days: dayCount(constants.statsDays), lastWeek: dayCount(constants.costTotalsDays), churn: churnPeriod },
    periodCaption: (window, range) => `${window} · ${range}`,
    periodNow: "now",
    chartLabel: (name, step) => `${name}. Left and right arrows move by ${CHART_STEPS[step]}`,
    onRightScale: (label) => `${label} (right scale)`,
    periodOf: { week: (day: string) => `week of ${day}`, day: (day: string) => day } satisfies Record<Grain, (day: string) => string>,
    weekTrend: (arrow, size) => `${arrow}${NBSP}${size}${NBSP}vs${NBSP}last${NBSP}week`,
    weekTrendSpeech: {
      decline: (size) => `${size} less than a week ago — better`,
      growth: (size) => `${size} more than a week ago — worse`,
    },

    tasksToday: "Tasks today",
    createdAndClosed: "created and closed",
    rollingWeek: `Last ${dayCount(week)}`,
    weekNote: (created, closed) => `created ${whole(created)}, closed ${whole(closed)}`,
    debtBy: { week: "Debt by week", day: "Debt by day" },
    flowCreated: "created",
    flowClosed: "closed",
    flowOpen: "open",
    flowOpenAtEnd: { week: "open at week end", day: "open at day end" },
    flowSummary: ({ grain, periodCount, created, closed, openNow }) => `${periods(grain, periodCount)}: created ${whole(created)}, closed ${whole(closed)}, open now ${whole(openNow)}`,
    createdBy: { week: "Created by week", day: "Created by day" },
    createdTasks: "tasks created",
    intakeSummary: ({ grain, periodCount, created, average }) => {
      const period = periods(grain, periodCount);
      if (created === 0) return `${period}: no tasks created`;
      if (average === null) return `${period}: created ${whole(created)}`;
      const since = average.since === null ? "" : ` ${AVERAGE_SINCE[grain]} ${formatDay("en", average.since)}`;
      return `${period}: created ${whole(created)}, on average ${formatDecimal("en", average.perPeriod)} ${PER_PERIOD[grain]}${since}`;
    },
    hotspots: "Where it hurts",
    noSourceFolders: "Open tasks have no source",
    tags: "Tags",
    noTags: "Open tasks have no tags",
    openAge: "Age of open tasks",
    ageBuckets: { week: `under ${dayCount(week)}`, month: `${week}–${dayCount(month)}`, quarter: `${month}–${dayCount(quarter)}`, older: `${dayCount(quarter)} or more` },
    priorityCounts: { critical: "critical", high: "high", medium: "medium", low: "low" },
    urgentStale: (n) => `Critical and high at least ${dayCount(constants.staleUrgentDays)} old: ${whole(n)}`,
    closing: "How tasks close",
    noClosings: "No tasks were closed during this period.",
    closingReasons: { done: "done", cancelled: "cancelled", unknown: "resolution not recognized" },
    noiseAndReopens: "Noise and reopens",
    duplicatesAmongClosed: "Duplicates among closed",
    noSourceAmongCreated: "No source among created",
    reopened: "Reopened",

    codeNote: `Changes are commits over ${churnPeriod}; lines are at the latest commit.`,
    churnTitle: "Debt in frequently changed code",
    churnHint: `Rank is commits over ${churnPeriod} × weight of the folder's open tasks`,
    churnEmpty: `No debt lies in code changed over ${churnPeriod}`,
    commits: (n) => countEn(n, "commit", "commits"),
    churnTasks: (n, weight) => `${tasks(n)}, weight ${whole(weight)}`,
    densityTitle: "Debt density",
    perKloc: (value) => `${formatDecimal("en", value)} per 1000${NBSP}lines`,

    accuracyTitle: "Check precision",
    accuracyByEvidenceTitle: "Precision by candidate type",
    noCandidates: "The check has not found any candidates yet",
    accuracyHint: "Share of check candidates after which the task was closed; the rest were confirmed as still relevant",
    accuracyTable: (period) => `Check precision, ${period}`,
    accuracyHead: { label: "Evidence", candidates: "Candidates", closed: "Closed", verified: "Confirmed", open: "Undecided", precision: "Precision" },
    modelAccuracyTitle: "Precision by model",
    modelAccuracyTable: (period) => `Precision by model, ${period}`,
    modelAccuracyColumn: "Model",
    splitRow: (label) => `└ of them ${label}`,
    beforeMethodRecorded: "before the method was recorded",
    checkedBy: (method) => `checked ${method}`,
    beforeMatchRecorded: "before the match was recorded",
    matchedBy: (match) => `matched ${match}`,
    decidedCandidates: "candidates decided",
    precision: "precision",
    accuracySummary: ({ grain, periodCount, decided, latestPrecision }) =>
      latestPrecision === null ? `${periods(grain, periodCount)}: no decided candidates` : `${periods(grain, periodCount)}: decided ${whole(decided)}, precision ${LAST_PERIOD[grain]} ${latestPrecision}`,
    graphTitle: "Code graph",
    graphMissing: (code) => ["No code graph: the check compares source lines and the whole file. ", code("code-review-graph build"), " in the project repository enables the check by symbol"],
    graphHint: 'The graph drops the "code changed" candidate when an edit touched another symbol of the same file, so the agent does not have to re-read the task',
    filteredTitle: `Filtered out over ${statsPeriod}`,
    nothingFiltered: "The graph has not filtered out any candidates",
    filteredTable: "What happened to the filtered-out candidates",
    filteredHead: { label: "Outcome", candidates: "Candidates" },
    filteredByGraph: "Filtered out by the graph",
    filteredCaught: "└ later became a candidate anyway",
    filteredMissed: "└ closed without a check signal — a possible miss",
    filteredQuiet: "└ no consequences",
    graphByProject: "Code graph by project",
    graphHead: { label: "Project", state: "Graph", pinned: "Tasks with source lines", resolved: "Symbol found" },
    categoriesTitle: "Categories",
    categoriesEmpty: `No tasks over ${statsPeriod}`,
    categoriesHead: { label: "Category", open: "Open", weight: "Weight", created: "Created", closed: "Closed" },
    originTitle: "Origin",
    foundTitle: "How found",
    foundHead: { label: "How found", created: "Created", open: "Open", fixed: "Fixed" },
    branchesTitle: "Branches",
    branchesEmpty: "Branches appear for tasks recorded with backlog new inside a repository",
    branchesHead: { label: "Branch", created: "Created", open: "Open" },

    linesText,
    codeAndTests: ({ code, tests }) => `code ${code}, tests ${tests}`,
    keptOut: "Unrelated edits deferred",
    keptOutPending: (fixed) => `fixed ${fixed}; the pending estimate appears after ${fixes}`,
    keptOutEstimated: (fixed, pending) => `fixed ${fixed} + pending ${pending}`,
    noiseWithoutBacklog: "Noise without backlog",
    noiseNote: "share of unrelated edits in pull requests",
    deferredToBacklog: "Deferred to backlog",
    deferredNote: (fixed, pending) => `fixed ${whole(fixed)}, pending ${whole(pending)}`,
    pullRequestLines: "Lines in pull requests",
    effectWindow: `over ${effectWindow}`,
    chartScale: (chart) => `Scale of the "${chart}" chart`,
    chartNames: { flow: "Debt", intake: "Created", accuracy: "Check precision", effect: "Effectiveness", spend: "Usage" },
    grainNames: { week: "week", day: "day" },
    byProject: "By project",
    projectsHead: { label: "Project", deferredTasks: "Tasks deferred", fixedLines: "Lines fixed", estimatedLines: "Pending estimate", realLines: "Lines in pull requests", noiseShare: "Noise without backlog" },
    onTopicSeries: "on topic in pull requests",
    deferredSeries: "deferred to backlog",
    codeLines: "code",
    testLines: "tests",
    deferredTasks: "tasks deferred",
    effectSummary: (realLines, deferred, noise) => `Over ${effectWindow}: ${countEn(realLines, "line", "lines")} in pull requests, deferred ${deferred}, noise without backlog ${noise}`,
    effectDaysSummary: (days, onTopicLines, deferred) => `Over ${periods("day", days)}: ${countEn(onTopicLines, "line", "lines")} on topic in pull requests, deferred ${deferred}`,
    noDeferredTasks:
      "No tasks moved out by the agent in passing yet, so there is no gain to measure. The agent records problems outside the current work that it notices itself (backlog new --found incidental); review and audit findings and tasks recorded at the user's request don't count here.",
    explainerTitle: "How the gain is calculated",
    explainerTask:
      "Every task the agent moved out of its work in passing is an edit it would have made in the current pull request without the backlog. The gain is the lines that did not get there. Review and audit findings and tasks recorded at the user's request are not counted — they are shown on the Quality tab under Origin.",
    explainerFixed:
      "Fixed ones are exact: lines of the commit from the close reason, without lock files, docs and images; a commit for several tasks is split evenly. Tasks closed without a fix and fixed ones without a found commit are not counted.",
    explainerPending: `Pending ones are estimated: the median of fixes in the same category (if there are at least ${constants.minFixesForEstimate}), otherwise of all fixes.`,
    explainerTests: `Code and tests: test files are ${constants.testFileGlobs.join(", ")} and the ${constants.testDirectories.join(", ")} folders. For pending ones, the share of tests in the same fixes.`,
    explainerNoise: `Noise without backlog = deferred ÷ (lines in pull requests + pending estimate); fixes are already inside pull requests and are not counted twice. The window starts when the backlog was adopted in the project, no earlier than ${statsPeriod} ago.`,
    now: "Now:",
    fixedNow: (fixedTasks, fixedLines) => `${tasks(fixedTasks)} — ${linesText(fixedLines)}`,
    noPending: "nothing pending",
    pendingWithoutEstimate: (openTasks) => `${tasks(openTasks)}, ${estimateLater}`,
    pendingEstimated: ({ openTasks, estimated, perTask }) => `${tasks(openTasks)} ${linesText(estimated)}, on average ${perTask} per task`,
    noiseMissing: {
      "no-repos": "the project has no repositories — add repos to project.md",
      "no-lines": "no code lines in pull requests since adoption",
      "no-deferred-tasks": "no tasks deferred yet — nothing to measure",
      "estimate-pending": estimateLater,
    },
    noiseFormula: (deferred, real, estimated, share) => `${deferred} ÷ (${real} + ${estimated}) ${share}`,

    scanStarting: "Counting usage from Claude Code and Codex transcripts…",
    noTranscripts: "No Claude Code or Codex transcripts found.",
    scanProgress: (done, total) => `Counting usage from Claude Code and Codex transcripts: read ${whole(done)} of ${countEn(total, "file", "files")}`,
    costNote:
      "Backlog usage comes from Claude Code and Codex transcripts. Tokens for turns started by the Stop hook come from the logs. Command and skill output is estimated from text length. Cost uses standard Anthropic and OpenAI API prices. Your subscription may cost differently.",
    backlogTokens: "Tokens due to the backlog",
    backlogTokensNote: (hook, cli) => `hook turns ${hook}, CLI output and skill ${cli}`,
    apiPrice: "At API prices",
    unpricedNote: "excluding models with unknown prices",
    hookTurns: "Turns due to the hook",
    hookRunsNote: (runs) => `hook runs ${runs}`,
    cliCalls: "CLI calls",
    costSince: (date) => `Usage data since ${date}`,
    byModel: "By model",
    noModels: "No models yet",
    modelsHead: { label: "Model", tokens: "Tokens", cost: "At API prices" },
    fastModel: (model) => `${model} (fast mode)`,
    commandsTitle: "Commands",
    noCommands: "No commands yet",
    commandsHead: { label: "Command", runs: "Runs", avgMs: "Average time", avgRssMb: "Average memory", maxRssMb: "Peak memory" },
    mebibytes: (value) => `${formatDecimal("en", value)}${NBSP}MiB`,
    milliseconds: (value) => `${whole(value)}${NBSP}ms`,
    spendBy: { week: "Usage by week", day: "Usage by day" },
    hookTurnTokens: "hook turn tokens",
    cliOutputTokens: "CLI output and skill tokens",
    hookRuns: "hook runs",
    otherCommands: "other commands",
    hookTurnsTooltip: "hook turns",
    cliOutput: "CLI output and skill",
    apiPriceTooltip: "at API prices",
    tokens,
    spendSummary: ({ grain, periodCount, hookTokens, cliTokens, money, hookRuns, cliRuns }) =>
      `Over ${periods(grain, periodCount)}: due to the hook ${tokens(hookTokens)}, CLI output and skill ${whole(cliTokens)}, at API prices ${money}; hook runs ${whole(hookRuns)}, other commands ${whole(cliRuns)}`,
    serverMemory: "Server memory",
    memoryRestartNote: "The history starts over after the server restarts",
    memorySummary: (current, max) => `Now ${current}, peak over ${memoryHistoryPeriod} ${max}`,
    processMemory: "process memory",
    jsHeap: "JavaScript heap",
  };
}
