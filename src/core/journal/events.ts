import { z } from "zod";
import { formatLocalIsoWithMilliseconds } from "../model/dates";
import { isClosed } from "../model/graph";
import { PRIORITIES, RESOLUTIONS, TASK_CATEGORIES, TASK_STATUSES, TASK_TYPES, taskFrontmatterSchema, type OptionalFields, type Task, type TaskStatus } from "../model/types";

const CHANGE_SOURCES = ["cli", "web", "check", "sweep"] as const;

export type ChangeSource = (typeof CHANGE_SOURCES)[number];

export const UNKNOWN = "unknown";

export type Recorded<T extends string> = T | typeof UNKNOWN;

function recordedEnum<const T extends readonly [string, ...string[]]>(values: T) {
  return z.enum([...values, UNKNOWN]).catch(UNKNOWN);
}

export const FOUND_HOW = ["review", "incidental", "manual"] as const;

export type FoundHow = (typeof FOUND_HOW)[number];

export type TaskOrigin = { branch?: string | undefined; commit: string; repo?: string | undefined };

export type VerificationMark = OptionalFields<TaskOrigin>;

export type Provenance = { found?: FoundHow | undefined; origin?: TaskOrigin | undefined };

export const CANDIDATE_EVIDENCE = ["source-changed", "source-missing", "duplicate", "no-source"] as const;

export type CandidateEvidence = (typeof CANDIDATE_EVIDENCE)[number];

const CHECK_MODES = ["full", "changed"] as const;

export type CheckMode = (typeof CHECK_MODES)[number];

const CHECK_METHODS = ["symbol", "anchor", "file"] as const;

export type CheckMethod = (typeof CHECK_METHODS)[number];

export const RECORDED_METHODS = [...CHECK_METHODS, UNKNOWN] as const;

export type RecordedMethod = (typeof RECORDED_METHODS)[number];

const DUPLICATE_MATCHES = ["source", "title", "symbol"] as const;

export type DuplicateMatch = (typeof DUPLICATE_MATCHES)[number];

export const RECORDED_MATCHES = [...DUPLICATE_MATCHES, UNKNOWN] as const;

export type RecordedMatch = (typeof RECORDED_MATCHES)[number];

export type TaskEvidence = { task: string; evidence: CandidateEvidence };

export type CandidateSighting = TaskEvidence & { method?: CheckMethod; match?: DuplicateMatch };

export type FilteredSighting = { task: string; symbol: string };

const legacyMethodFlagsSchema = z.object({ bySymbol: z.boolean().optional(), byAnchor: z.boolean().optional() });

type LegacyMethodFlags = z.infer<typeof legacyMethodFlagsSchema>;

export function recordedMethodOf(marks: { method?: RecordedMethod | undefined } & LegacyMethodFlags): RecordedMethod {
  return marks.method ?? methodOfLegacyFlags(marks);
}

function methodOfLegacyFlags({ bySymbol, byAnchor }: LegacyMethodFlags): RecordedMethod {
  if (bySymbol === true) return "symbol";
  return byAnchor === true ? "anchor" : UNKNOWN;
}

const eventBase = { at: z.iso.datetime({ offset: true }), task: z.string().min(1), via: recordedEnum(CHANGE_SOURCES), undo: z.literal(true).optional().catch(undefined) };

const taskSnapshotSchema = taskFrontmatterSchema.extend({
  priority: recordedEnum(PRIORITIES),
  category: recordedEnum(TASK_CATEGORIES).optional(),
  resolution: recordedEnum(RESOLUTIONS).optional(),
});

export const journalEventSchema = z.discriminatedUnion("kind", [
  z.object({
    ...eventBase,
    kind: z.literal("created"),
    type: z.enum(TASK_TYPES),
    priority: recordedEnum(PRIORITIES),
    tags: z.array(z.string()),
    source: z.string().optional(),
    epic: z.string().optional(),
    category: recordedEnum(TASK_CATEGORIES).optional(),
    found: recordedEnum(FOUND_HOW).optional(),
    origin: z.object({ branch: z.string().optional(), commit: z.string().min(1), repo: z.string().optional() }).optional(),
  }),
  z.object({ ...eventBase, kind: z.literal("status"), from: z.enum(TASK_STATUSES), to: z.enum(TASK_STATUSES), resolution: recordedEnum(RESOLUTIONS).optional() }),
  z.object({ ...eventBase, kind: z.literal("priority"), from: recordedEnum(PRIORITIES), to: recordedEnum(PRIORITIES) }),
  z.object({ ...eventBase, kind: z.literal("deleted"), snapshot: taskSnapshotSchema }),
  z.object({ ...eventBase, kind: z.literal("category"), from: recordedEnum(TASK_CATEGORIES).optional(), to: recordedEnum(TASK_CATEGORIES).optional() }),
  z.object({ ...eventBase, kind: z.literal("verified"), branch: z.string().optional(), source: z.string().optional(), commit: z.string().min(1).optional().catch(undefined), repo: z.string().optional() }),
  z.object({
    ...eventBase,
    kind: z.literal("candidate"),
    evidence: z.enum(CANDIDATE_EVIDENCE),
    mode: recordedEnum(CHECK_MODES),
    method: recordedEnum(CHECK_METHODS).optional(),
    ...legacyMethodFlagsSchema.shape,
    match: recordedEnum(DUPLICATE_MATCHES).optional(),
    model: z.string().trim().min(1).optional().catch(undefined),
  }),
  z.object({ ...eventBase, kind: z.literal("candidate-gone"), evidence: z.enum(CANDIDATE_EVIDENCE) }),
  z.object({ ...eventBase, kind: z.literal("candidate-filtered"), symbol: z.string() }),
]);

export type JournalEvent = z.output<typeof journalEventSchema>;

export type TaskSnapshot = z.output<typeof taskSnapshotSchema>;

const SNAPSHOT_FIELDS = Object.keys(taskSnapshotSchema.shape) as (keyof TaskSnapshot)[];

export type ProjectJournal = { projectId: string; events: readonly JournalEvent[]; invalidLines: number };

export function hasUnknownValue(event: JournalEvent): boolean {
  if (event.via === UNKNOWN) return true;
  switch (event.kind) {
    case "created":
      return event.priority === UNKNOWN || event.category === UNKNOWN || event.found === UNKNOWN;
    case "status":
      return event.resolution === UNKNOWN;
    case "priority":
      return event.from === UNKNOWN || event.to === UNKNOWN;
    case "category":
      return event.from === UNKNOWN || event.to === UNKNOWN;
    case "deleted":
      return event.snapshot.priority === UNKNOWN || event.snapshot.category === UNKNOWN || event.snapshot.resolution === UNKNOWN;
    case "candidate":
      return event.mode === UNKNOWN || event.method === UNKNOWN || event.match === UNKNOWN;
    case "verified":
    case "candidate-gone":
    case "candidate-filtered":
      return false;
  }
}

export function createdEvent(task: Task, now: Date, via: ChangeSource, provenance: Provenance = {}): JournalEvent {
  return {
    at: formatLocalIsoWithMilliseconds(now),
    task: task.id,
    via,
    kind: "created",
    type: task.type,
    priority: task.priority,
    tags: task.tags,
    source: task.source,
    epic: task.epic,
    category: task.category,
    found: provenance.found,
    origin: provenance.origin,
  };
}

export function changeEvents(before: Task, after: Task, { now, via, verification }: { now: Date; via: ChangeSource; verification?: VerificationMark | undefined }): JournalEvent[] {
  const at = formatLocalIsoWithMilliseconds(now);
  const events: JournalEvent[] = [];
  if (before.status !== after.status) {
    const resolution = isClosed(after.status) ? after.resolution : undefined;
    events.push({ at, task: after.id, via, kind: "status", from: before.status, to: after.status, resolution });
  }
  if (before.priority !== after.priority) events.push({ at, task: after.id, via, kind: "priority", from: before.priority, to: after.priority });
  if (before.category !== after.category) events.push({ at, task: after.id, via, kind: "category", from: before.category, to: after.category });
  if (verification) {
    events.push({ at, task: after.id, via, kind: "verified", source: before.source === after.source ? undefined : after.source, ...verification });
  }
  return events;
}

type StatusChange = { from?: TaskStatus | undefined; to: TaskStatus; undo?: true | undefined };

export function isClosingChange({ from, to }: StatusChange): boolean {
  return isClosed(to) && (from === undefined || !isClosed(from));
}

export function withoutUndoneClosings<T extends StatusChange>(ordered: readonly T[]): T[] {
  const kept: T[] = [];
  for (const change of ordered) {
    const lastKept = kept.at(-1);
    if (change.undo === true && lastKept !== undefined && isClosingChange(lastKept) && change.from === lastKept.to) kept.pop();
    else kept.push(change);
  }
  return kept;
}

export function chronologicalEvents<T extends { at: string }>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function statusBeforeAutoClose(journal: readonly JournalEvent[], epicId: string): TaskStatus {
  const autoCloses = journal.filter((event) => event.task === epicId && event.kind === "status" && event.resolution === "epic-done");
  const autoClose = chronologicalEvents(autoCloses).at(-1);
  return autoClose?.kind === "status" && !isClosed(autoClose.from) ? autoClose.from : "backlog";
}

export function deletedEvent(task: Task, now: Date, via: ChangeSource): JournalEvent {
  return { at: formatLocalIsoWithMilliseconds(now), task: task.id, via, kind: "deleted", snapshot: snapshotOf(task) };
}

function snapshotOf(task: Task): TaskSnapshot {
  return Object.fromEntries(SNAPSHOT_FIELDS.map((field) => [field, task[field]])) as TaskSnapshot;
}
