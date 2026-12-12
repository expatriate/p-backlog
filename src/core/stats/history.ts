import {
  isClosingChange,
  recordedMethodOf,
  withoutUndoneClosings,
  UNKNOWN,
  type Recorded,
  type CandidateEvidence,
  type ChangeSource,
  type RecordedMatch,
  type RecordedMethod,
  type FoundHow,
  type JournalEvent,
  type ProjectJournal,
  type TaskSnapshot,
} from "../journal/events";
import { taskCreation } from "../journal/creation";
import { isClosed } from "../model/graph";
import type { Priority, Resolution, Task, TaskCategory, TaskStatus, TaskType } from "../model/types";
import { remembered } from "../remembered";
import type { Span } from "./period";

const CREATED_STATUS: TaskStatus = "backlog";
const VANISHED_STATUS: TaskStatus = "cancelled";

export type Transition = { at: number; from?: TaskStatus | undefined; to: TaskStatus; resolution?: Recorded<Resolution> | undefined; via: Recorded<ChangeSource>; undo?: true | undefined };

export type TaskHistory = {
  id: string;
  projectId: string;
  type: TaskType;
  createdAt: number;
  source?: string | undefined;
  reason?: string | undefined;
  finalStatus: TaskStatus;
  transitions: Transition[];
  priority?: Recorded<Priority> | undefined;
  category?: Recorded<TaskCategory> | undefined;
  found?: Recorded<FoundHow> | undefined;
  branch?: string | undefined;
  candidates: CandidateSeen[];
  verifications: number[];
  filtered: number[];
};

export type CandidateSeen = { at: number; evidence: CandidateEvidence; method: RecordedMethod; match: RecordedMatch; model?: string | undefined };

type CategoryEvent = { at: number; to?: Recorded<TaskCategory> | undefined };

type PriorityEvent = { at: number; to: Recorded<Priority> };

type Known = {
  projectId: string;
  final?: Task | TaskSnapshot;
  created?: Extract<JournalEvent, { kind: "created" }>;
  categoryEvents: CategoryEvent[];
  priorityEvents: PriorityEvent[];
  transitions: Transition[];
  candidates: CandidateSeen[];
  verifications: number[];
  filtered: number[];
};

export function taskHistories(tasks: readonly Task[], journals: readonly ProjectJournal[], unparsedIds: ReadonlySet<string> = new Set()): TaskHistory[] {
  const known = new Map<string, Known>();
  const entry = (id: string, projectId: string): Known => remembered(known, id, () => ({ projectId, categoryEvents: [], priorityEvents: [], transitions: [], candidates: [], verifications: [], filtered: [] }));
  for (const task of tasks) entry(task.id, task.projectId).final = task;
  for (const { projectId, events } of journals) {
    for (const event of events) {
      collectEvent(entry(event.task, projectId), event);
    }
  }
  return [...known.entries()].flatMap(([id, item]) => historyOf(id, item, unparsedIds.has(id)));
}

function collectEvent(item: Known, event: JournalEvent): void {
  const at = Date.parse(event.at);
  switch (event.kind) {
    case "created":
      item.created = event;
      return;
    case "deleted":
      item.final ??= event.snapshot;
      return;
    case "category":
      item.categoryEvents.push({ at, to: event.to });
      return;
    case "priority":
      item.priorityEvents.push({ at, to: event.to });
      return;
    case "status":
      item.transitions.push({ at, from: event.from, to: event.to, resolution: event.resolution, via: event.via, undo: event.undo });
      return;
    case "candidate":
      item.candidates.push({ at, evidence: event.evidence, method: recordedMethodOf(event), match: event.match ?? UNKNOWN, model: event.model });
      return;
    case "candidate-filtered":
      item.filtered.push(at);
      return;
    case "verified":
      item.verifications.push(at);
      return;
    case "candidate-gone":
      return;
  }
}

export function isOpenAt(history: TaskHistory, moment: number): boolean {
  if (history.createdAt > moment) return false;
  const last = history.transitions.findLast((transition) => transition.at <= moment);
  if (last !== undefined) return !isClosed(last.to);
  const first = history.transitions[0];
  return first?.from === undefined || !isClosed(first.from);
}

export function allClosingsOf(history: TaskHistory): Transition[] {
  return history.transitions.filter(isClosingChange);
}

export function lastingClosingOfIn(history: TaskHistory, span: Span): Transition | undefined {
  const closing = lastingClosingOf(history);
  return closing !== undefined && span.contains(closing.at) ? closing : undefined;
}

export function lastingClosingsIn(histories: readonly TaskHistory[], span: Span): Transition[] {
  return histories.flatMap((history) => lastingClosingOfIn(history, span) ?? []);
}

function lastingClosingOf({ transitions }: TaskHistory): Transition | undefined {
  const lastChange = transitions.findLast((transition) => isClosingChange(transition) || isReopening(transition));
  return lastChange !== undefined && isClosingChange(lastChange) ? lastChange : undefined;
}

export function createdIn(histories: readonly TaskHistory[], span: Span): TaskHistory[] {
  return histories.filter((history) => span.contains(history.createdAt));
}

export function isFixedNow(history: TaskHistory): boolean {
  return isClosed(history.finalStatus) && allClosingsOf(history).at(-1)?.resolution === "fixed";
}

export function reopeningsOf(history: TaskHistory): Transition[] {
  return history.transitions.filter(isReopening);
}

function isReopening(transition: Transition): boolean {
  return transition.from !== undefined && isClosed(transition.from) && !isClosed(transition.to);
}

function historyOf(id: string, { projectId, final, created, categoryEvents, priorityEvents, transitions, candidates, verifications, filtered }: Known, unparsed: boolean): TaskHistory[] {
  const creation = taskCreation(final, created);
  if (creation === undefined) return [];
  const ordered = withoutUndoneClosings(chronological(transitions));
  const fateUnknown = final === undefined && unparsed;
  return [
    {
      id,
      projectId,
      type: creation.type,
      createdAt: creation.createdAt,
      source: final?.source ?? created?.source,
      reason: final?.reason,
      finalStatus: final?.status ?? (fateUnknown ? (ordered.at(-1)?.to ?? CREATED_STATUS) : VANISHED_STATUS),
      transitions: fateUnknown ? ordered : withResolutionOf(final, [...ordered, ...restoredTransitions(final, ordered, creation.createdAt)]),
      priority: final?.priority ?? chronological(priorityEvents).at(-1)?.to ?? created?.priority,
      category: categoryOf(final, created, categoryEvents),
      found: created?.found,
      branch: created?.origin?.branch,
      candidates: chronological(candidates),
      verifications: [...verifications].sort((a, b) => a - b),
      filtered: [...filtered].sort((a, b) => a - b),
    },
  ];
}

function chronological<T extends { at: number }>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => a.at - b.at);
}

function categoryOf(final: Task | TaskSnapshot | undefined, created: Extract<JournalEvent, { kind: "created" }> | undefined, categoryEvents: readonly CategoryEvent[]): Recorded<TaskCategory> | undefined {
  if (final !== undefined) return final.category;
  const lastCategoryEvent = chronological(categoryEvents).at(-1);
  return lastCategoryEvent !== undefined ? lastCategoryEvent.to : created?.category;
}

function withResolutionOf(final: Task | TaskSnapshot | undefined, transitions: Transition[]): Transition[] {
  const last = transitions.at(-1);
  if (last === undefined || final?.resolution === undefined) return transitions;
  const closedWithoutResolution = isClosingChange(last) && last.resolution === undefined && last.to === final.status;
  return closedWithoutResolution ? transitions.with(-1, { ...last, resolution: final.resolution }) : transitions;
}

function restoredTransitions(final: Task | TaskSnapshot | undefined, ordered: readonly Transition[], createdAt: number): Transition[] {
  const last = ordered.at(-1);
  const lastClosed = last !== undefined && isClosed(last.to);
  if (final === undefined) return lastClosed ? [] : [{ at: last?.at ?? createdAt, to: VANISHED_STATUS, via: UNKNOWN }];
  if (isClosed(final.status)) {
    if (lastClosed) return [];
    const at = final.closed === undefined ? (last?.at ?? createdAt) : Date.parse(final.closed);
    return [{ at, to: final.status, resolution: final.resolution, via: UNKNOWN }];
  }
  if (!lastClosed || last === undefined) return [];
  return [{ at: last.at + 1, from: last.to, to: final.status, via: UNKNOWN }];
}
