import type { CoreMessages } from "../messages";
import type { BacklogIndex } from "../model/graph";
import { parseId } from "../model/ids";
import { epicDoneClosure, planEpicClosing, planEpicReopening, type Closure } from "../model/lifecycle";
import type { Task, TaskStatus } from "../model/types";
import { indexOfLoaded, type LoadedBacklog } from "../store/load";
import { referenceCleanup } from "../store/references";
import { readStatusToReopen, updateTaskInIndex, type TaskChanges } from "../store/update";
import type { WriteContext } from "../store/write-context";
import type { UpdateTaskFailure } from "../store/write-result";
import type { AnchorPlan } from "./candidates";
import type { CheckFix, CheckProblem } from "./findings";

type FixTexts = Pick<CoreMessages, "epicDoneReason">;

export type FixOutcome = { fixed: CheckFix[]; failed: CheckProblem[] };

type Fix = { changes: TaskChanges; closure?: Closure | undefined; done: CheckFix[] };
type PlannedFix = Fix & { task: Task };
type EpicStatusFix = { status: TaskStatus; closure?: Closure | undefined; done: CheckFix };

export async function applyFixes(loaded: LoadedBacklog, inScope: (projectId: string) => boolean, { messages, ...writes }: WriteContext & { messages: FixTexts }): Promise<FixOutcome> {
  const index = indexOfLoaded(loaded);
  const isGone = goneTaskCheck(loaded, index);
  const epicFixes = await epicStatusFixes(loaded, inScope, messages);
  const planned = loaded.tasks
    .filter((task) => inScope(task.projectId))
    .flatMap((task): PlannedFix[] => {
      const fix = planFix(task, isGone, epicFixes.get(task.id));
      return fix === null ? [] : [{ task, ...fix }];
    });
  return applyPlanned(index, planned, writes);
}

export async function applyAnchorPlans(loaded: Pick<LoadedBacklog, "tasks" | "errors">, plans: readonly AnchorPlan[], writes: WriteContext): Promise<FixOutcome> {
  const index = indexOfLoaded(loaded);
  const planned = plans.flatMap((plan): PlannedFix[] => {
    const task = index.byId.get(plan.id);
    return task === undefined ? [] : [{ task, changes: plan.changes, done: plan.moved === undefined ? [] : [plan.moved] }];
  });
  return applyPlanned(index, planned, writes);
}

async function applyPlanned(index: BacklogIndex, planned: readonly PlannedFix[], writes: WriteContext): Promise<FixOutcome> {
  const fixed: CheckFix[] = [];
  const failed: CheckProblem[] = [];
  for (const { task, changes, closure, done } of planned) {
    const result = await updateTaskInIndex(index, { id: task.id, changes, expectedVersion: task.version, closure, ...writes, via: "check" });
    if (result.ok) fixed.push(...done);
    else failed.push(fixFailure(task.id, result));
  }
  return { fixed, failed };
}

function fixFailure(taskId: string, failure: UpdateTaskFailure): CheckProblem {
  switch (failure.reason) {
    case "invalid":
      return { kind: "fix-failed", taskId, cause: "invalid", problems: failure.problems };
    case "conflict":
      return { kind: "fix-failed", taskId, cause: "changed-during-check" };
    case "not-found":
      return { kind: "fix-failed", taskId, cause: "gone-during-check" };
    case "busy":
      return { kind: "fix-failed", taskId, cause: "busy-during-check" };
  }
}

async function epicStatusFixes(loaded: LoadedBacklog, inScope: (projectId: string) => boolean, messages: FixTexts): Promise<Map<string, EpicStatusFix>> {
  const closing = planEpicClosing(loaded.tasks, loaded.errors).close.map(({ epic, childIds }): [string, EpicStatusFix] => [
    epic.id,
    { status: "done", closure: epicDoneClosure(childIds, messages), done: { kind: "epic-closed", taskId: epic.id, childIds } },
  ]);
  const reopenable = planEpicReopening(loaded.tasks).filter(({ epic }) => inScope(epic.projectId));
  const reopening = await Promise.all(
    reopenable.map(async ({ epic, childIds }): Promise<[string, EpicStatusFix]> => [epic.id, { status: await readStatusToReopen(epic), done: { kind: "epic-reopened", taskId: epic.id, childIds } }]),
  );
  return new Map([...closing, ...reopening]);
}

function planFix(task: Task, isGone: (id: string) => boolean, epicFix: EpicStatusFix | undefined): Fix | null {
  const cleanup = referenceCleanup(task, isGone);
  if (cleanup === null && epicFix === undefined) return null;

  const done: CheckFix[] = [];
  if (cleanup !== null) done.push({ kind: "references-removed", taskId: task.id, ids: goneReferences(task, isGone) });
  if (epicFix === undefined) return { changes: cleanup ?? {}, done };
  return { changes: { ...cleanup, status: epicFix.status }, closure: epicFix.closure, done: [...done, epicFix.done] };
}

function goneReferences(task: Task, isGone: (id: string) => boolean): string[] {
  const references = [...task.blockedBy, ...task.related, ...(task.epic === undefined ? [] : [task.epic])];
  return [...new Set(references.filter(isGone))];
}

function goneTaskCheck({ projects }: Pick<LoadedBacklog, "projects">, index: BacklogIndex): (id: string) => boolean {
  const loadedPrefixes = new Set(projects.map((project) => project.prefix));
  return (id) => {
    const prefix = parseId(id)?.prefix;
    return prefix !== undefined && loadedPrefixes.has(prefix) && !index.byId.has(id) && !index.notLoaded.has(id);
  };
}
