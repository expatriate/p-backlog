import { SECOND_MS } from "../model/dates";
import type { JournalEvent, TaskOrigin } from "../journal/events";
import type { Task } from "../model/types";

type VerifiedCommit = TaskOrigin & { at: string };

export type MarkCommits = { origins: ReadonlyMap<string, TaskOrigin>; verifications: ReadonlyMap<string, VerifiedCommit>; sourceRepos: ReadonlyMap<string, string> };

export const NO_MARK_COMMITS: MarkCommits = { origins: new Map(), verifications: new Map(), sourceRepos: new Map() };

export function markCommitsIn(events: readonly JournalEvent[]): MarkCommits {
  const verifications = new Map<string, VerifiedCommit>();
  for (const event of events) {
    if (event.kind !== "verified") continue;
    if (event.commit === undefined) verifications.delete(event.task);
    else verifications.set(event.task, { at: event.at, commit: event.commit, branch: event.branch, repo: event.repo });
  }
  return {
    origins: new Map(events.flatMap((event) => (event.kind === "created" && event.origin !== undefined ? [[event.task, event.origin] as const] : []))),
    verifications,
    sourceRepos: sourceReposIn(events),
  };
}

export function isReviewable(task: Task): boolean {
  return task.type === "task" && (task.status === "backlog" || task.status === "blocked");
}

export function reviewMark(task: Task): number {
  const verified = task.verified === undefined ? Number.NEGATIVE_INFINITY : Date.parse(task.verified);
  return Math.max(Date.parse(task.created), verified);
}

export function commitAtMark(task: Task, marks: MarkCommits): string | undefined {
  return recordedMark(task, marks)?.commit;
}

export function latestRecordedCommit(task: Task, marks: MarkCommits): string | undefined {
  return commitAtMark(task, marks) ?? marks.origins.get(task.id)?.commit;
}

export function recordedSourceRepo(task: Task, marks: MarkCommits): string | undefined {
  return marks.sourceRepos.get(task.id);
}

function sourceReposIn(events: readonly JournalEvent[]): Map<string, string> {
  const repos = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "created" && event.origin?.repo !== undefined) repos.set(event.task, event.origin.repo);
    if (event.kind === "verified") {
      if (event.repo !== undefined) repos.set(event.task, event.repo);
      else if (event.source !== undefined) repos.delete(event.task);
    }
  }
  return repos;
}

export function recordedMark({ id, verified }: Task, { origins, verifications }: MarkCommits): TaskOrigin | VerifiedCommit | undefined {
  if (verified === undefined) return origins.get(id);
  const verification = verifications.get(id);
  if (!verification) return undefined;
  const at = Date.parse(verification.at);
  const mark = Date.parse(verified);
  const atWholeSecond = Math.floor(at / SECOND_MS) * SECOND_MS;
  return mark === at || mark === atWholeSecond ? verification : undefined;
}
