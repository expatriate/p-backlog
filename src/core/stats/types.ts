import type { GraphState } from "../check/graph-health";
import type { CandidateEvidence, CheckMethod, FoundHow, Recorded, RecordedMatch, RecordedMethod } from "../journal/events";
import type { SignalKind } from "../model/signals-shown";
import type { Priority, TaskCategory } from "../model/types";

export type ClosingReason = "done" | "fixed" | "obsolete" | "duplicate" | "cancelled" | "unknown";
export type AgeBucket = "week" | "month" | "quarter" | "older";

export type FlowPeriod = { start: string; created: number; closed: number; openAtEnd: number };

export type PreviousTotals = { open: number; net: number; ageMedianDays: number | null; leadTimeMedianDays: number | null };

export type StatsTotals = {
  open: number;
  openWeight: number;
  createdLastWeek: number;
  closedLastWeek: number;
  ageMedianDays: number | null;
  leadTimeMedianDays: number | null;
  leadTimeP90Days: number | null;
  createdToday: number;
  closedToday: number;
  previous: PreviousTotals | null;
};

export type Hotspots = { folders: { label: string; count: number }[]; tags: { tag: string; count: number }[] };

export type AgeBreakdown = { buckets: { bucket: AgeBucket; byPriority: Record<Priority, number> }[]; urgentStale: number };

export type ClosingBreakdown = {
  byReason: Record<ClosingReason, number>;
  duplicateShare: number | null;
  withoutSourceShare: number | null;
  reopened: number;
};

export type ReportPeriod = { from: string; to: string };
export type GrainPeriods = { weeks: ReportPeriod; days: ReportPeriod };

export type ReportHead = { taskCount: number; backlogSince: string | null; journalSince: string | null; invalidJournalLines: number; unknownJournalLines: number; unparsedTasks: number };

export type StatsReport = ReportHead & {
  periods: GrainPeriods & { totals: ReportPeriod };
  totals: StatsTotals;
  weeks: FlowPeriod[];
  days: FlowPeriod[];
  hotspots: Hotspots;
  age: AgeBreakdown;
  closing: ClosingBreakdown;
};

export type FlowForecast = { closed: number; created: number; open: number; weeklyNet: number; weeks: number | null; until: string | null; windowDays: number };

export type ChurnRow = { label: string; commits: number; tasks: number; weight: number; score: number };
export type DensityRow = { lines: number; open: number; perKloc: number | null };
export type ProjectDensity = DensityRow & { projectId: string; name: string };
export type FolderDensity = DensityRow & { label: string };
export type CodeDensity = { projects: ProjectDensity[]; folders: FolderDensity[] };
export type CodeReport = ReportHead & {
  periods: { churn: ReportPeriod };
  unavailableRepos: string[];
  churn: ChurnRow[];
  density: CodeDensity;
};

export type AccuracyPeriod = { start: string; decided: number; precision: number | null };

export type OutcomeCounts = { candidates: number; closed: number; verified: number; open: number; precision: number | null };
export type AccuracyRow = { evidence: CandidateEvidence | "total" } & OutcomeCounts;
export type MethodAccuracyRow = { evidence: "source-changed"; by: RecordedMethod } & OutcomeCounts;
export type MatchAccuracyRow = { evidence: "duplicate"; by: RecordedMatch } & OutcomeCounts;
export type ModelAccuracyRow = { model: string } & OutcomeCounts;
export type GraphFilterEffect = { filtered: number; caught: number; missed: number; quiet: number };
export type ProjectGraphRow = { projectId: string; name: string; state: GraphState; pinned: number; resolved: number };
export type GraphReport = { projects: ProjectGraphRow[]; filter: GraphFilterEffect };
export type CategoryRow = { category: Recorded<TaskCategory> | "unset"; open: number; weight: number; created: number; closed: number };
export type FoundRow = { found: Recorded<FoundHow> | "unset"; created: number; open: number; fixed: number };
export type BranchRow = { label: string; created: number; open: number };
export type QualityReport = ReportHead & {
  periods: GrainPeriods;
  accuracy: AccuracyRow[];
  accuracyWeeks: AccuracyPeriod[];
  accuracyDays: AccuracyPeriod[];
  methodAccuracy: MethodAccuracyRow[];
  matchAccuracy: MatchAccuracyRow[];
  modelAccuracy: ModelAccuracyRow[];
  graph: GraphReport;
  categories: CategoryRow[];
  found: FoundRow[];
  branches: BranchRow[];
};

export type EffectTotals = {
  realLines: number;
  fixedTasks: number;
  fixedLines: number;
  openTasks: number;
  deferredTasks: number;
  estimatedLines: number | null;
  deferredLines: number;
  deferredTestLines: number;
} & EffectNoise;
export type NoiseMissing = "no-repos" | "no-lines" | "no-deferred-tasks" | "estimate-pending";
export type EffectNoise = { noiseShare: number; noiseMissing: null } | { noiseShare: null; noiseMissing: NoiseMissing };
export type EffectPeriod = { start: string; onTopicLines: number; deferredLines: number; deferredTestLines: number; estimatedLines: number | null; deferredTasks: number };
export type EffectProject = { projectId: string; name: string; realLines: number; deferredTasks: number; fixedLines: number; estimatedLines: number | null; noiseShare: number | null };
export type EffectReport = ReportHead & {
  periods: GrainPeriods;
  unavailableRepos: string[];
  totals: EffectTotals;
  weeks: EffectPeriod[];
  days: EffectPeriod[];
  projects: EffectProject[];
};

type SignalParams = {
  "debt-growing": { weeks: number; created: number; closed: number };
  "urgent-stale": { days: number; count: number };
  stuck: { count: number; id: string; days: number };
  "done-unclosed": { count: number; id: string };
  "noisy-check": { evidence: CandidateEvidence; method: CheckMethod | null; percent: number; decided: number; windowDays: number };
  "low-changed": { count: number };
  "stale-low": { days: number; count: number };
};

export type Signal = { [K in SignalKind]: { kind: K; params: SignalParams[K] } }[SignalKind];
export type SignalsReport = { signals: Signal[] };

export type ScanProgress = { listed: boolean; filesTotal: number; filesDone: number; bytesLeft: number };
export type CostNumbers = { hookTokens: number; cliTokens: number; cost: number | null; hasUnpricedTokens: boolean; hookTurns: number; cliRuns: number; hookRuns: number };
export type CostTotals = CostNumbers & { tokens: number };
export type CostDay = CostNumbers & { day: string };
export type CostPeriod = CostNumbers & { start: string };
export type CostModel = { model: string; fast: boolean; tokens: number; cost: number | null };
export type CostCommand = { command: string; runs: number; avgMs: number; avgRssMb: number; maxRssMb: number };
export type CostReport = {
  periods: GrainPeriods & { totals: ReportPeriod };
  scan: ScanProgress;
  since: string | null;
  totals: CostTotals;
  days: CostDay[];
  weeks: CostPeriod[];
  models: CostModel[];
  commands: CostCommand[];
};

export type MemorySample = { at: string; rssMb: number; heapUsedMb: number };
