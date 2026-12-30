import type { CheckMethod, DuplicateMatch } from "../journal/events";
import type { Task } from "../model/types";
import { anchorOf, findIntactLines, findMoved, isAnchorFor, windowMatches } from "./anchor";
import type { CheckFix } from "./findings";
import { branchesOf, type BranchHistory, type Commit, type RepoFacts } from "./repo-facts";
import type { TaskBases } from "./task-base";
import { reviewMark } from "./reviewed-task";
import { changesSinceMark, type SourceHistory } from "./source-commits";
import { hasLines, isWithin, lineSuffix, sourcePath } from "../model/source";

export type TaskRef = { id: string; title: string };

type CommitRef = { sha: string; subject: string };

type SourceChange = { kind: "source-changed"; task: TaskRef; path: string; commits: CommitRef[]; uncommitted: boolean; method: CheckMethod };

export type MissingSource = { kind: "source-missing"; task: TaskRef; path: string; renamedTo?: string | undefined };

export type Candidate = MissingSource | SourceChange | { kind: "duplicate"; task: TaskRef; other: TaskRef; match: DuplicateMatch };

export type ChangeContext = { source?: string; problem?: string; snippet?: string; diff?: string; diffOmittedLines?: number };

export const CODE_STATE = Symbol("codeState");

export type ReportedCandidate = (Candidate | (SourceChange & ChangeContext)) & { [CODE_STATE]?: string };

export type AnchorPlan = { id: string; changes: { source?: string; anchor: string }; moved?: CheckFix };

export type CodeReview = { task: Task; candidate: Candidate | undefined; plan: AnchorPlan | undefined };

export type KnownCommits = ReadonlyMap<string, ReadonlySet<string>>;

type AnchoredSource = { source: string; anchor: string };

type AnchorState = { kind: "none" } | ({ kind: "same" | "moved" } & AnchoredSource) | { kind: "changed" };

export type AnchorStates = ReadonlyMap<string, AnchorState>;

export type AnchoredTask = Pick<Task, "source" | "anchor">;

const MAX_COMMITS = 3;

export function anchorStates(tasks: readonly Task[], facts: RepoFacts): AnchorStates {
  return new Map(tasks.map((task) => [task.id, anchorState(task, facts)]));
}

export function codeReview(tasks: readonly Task[], history: SourceHistory, anchors: AnchorStates): CodeReview[] {
  return tasks.map((task) => {
    const anchor = anchors.get(task.id) ?? anchorState(task, history.facts);
    return { task, candidate: codeCandidate(task, anchor, history), plan: anchorPlan(task, anchor, history.facts) };
  });
}

function codeCandidate(task: Task, anchor: AnchorState, history: SourceHistory): Candidate | undefined {
  if (task.source === undefined) return;
  const { facts, knownCommits } = history;
  const path = sourcePath(task.source);
  if (!facts.existing.has(path)) return missingSourceCandidate(task, path, facts);
  if (anchor.kind === "same" || anchor.kind === "moved") return;
  const { commits: changed, uncommitted } = changesSinceMark(history, task, path);
  const known = knownCommits?.get(task.id);
  const commits = changed.filter((commit) => !known?.has(commit.sha));
  if (anchor.kind === "none" && commits.length === 0 && !uncommitted) return;
  const method: CheckMethod = anchor.kind === "changed" ? "anchor" : "file";
  return { kind: "source-changed", task: taskRef(task), path, commits: commits.slice(0, MAX_COMMITS).map(commitRef), uncommitted, method };
}

export function missingSourceCandidate(task: Task, path: string, facts: RepoFacts): MissingSource | undefined {
  if (facts.existing.has(path) || presenceOffDisk(path, branchesOf(facts)) !== "missing") return undefined;
  return { kind: "source-missing", task: taskRef(task), path, renamedTo: followRenames(path, facts.renames, reviewMark(task)) };
}

export async function resolveRename(task: Task, candidate: MissingSource, bases: TaskBases, facts: RepoFacts): Promise<MissingSource> {
  const branches = branchesOf(facts);
  if (candidate.renamedTo || branches.kind !== "read" || !branches.committedHere.has(candidate.path)) return candidate;
  const renamedTo = await bases.renamedSinceBase(task, candidate.path);
  return { ...candidate, renamedTo };
}

function anchorPlan(task: Task, anchor: AnchorState, facts: RepoFacts): AnchorPlan | undefined {
  if (task.source === undefined) return;
  if (anchor.kind === "moved") return anchor.source === task.source ? { id: task.id, changes: { anchor: anchor.anchor } } : movedPlan(task.id, task.source, anchor);
  const text = facts.texts.get(sourcePath(task.source));
  const fresh = text === undefined ? null : anchorOf(text, task.source);
  return fresh === null || fresh === task.anchor ? undefined : { id: task.id, changes: { anchor: fresh } };
}

export function renamePlan(task: Task, renamedTo: string, text: string): AnchorPlan | null {
  if (task.source === undefined) return null;
  const anchor = anchorStateIn({ ...task, source: `${renamedTo}${lineSuffix(task.source)}` }, text);
  return anchor.kind === "same" || anchor.kind === "moved" ? movedPlan(task.id, task.source, anchor) : null;
}

export function relocationPlan(task: Task, current: string, facts: RepoFacts): AnchorPlan | null {
  if (task.source === undefined || current === task.source) return null;
  const text = facts.texts.get(sourcePath(current));
  const anchor = text === undefined ? null : anchorOf(text, current);
  return anchor === null ? null : movedPlan(task.id, task.source, { source: current, anchor });
}

function movedPlan(id: string, from: string, to: AnchoredSource): AnchorPlan {
  return { id, changes: { source: to.source, anchor: to.anchor }, moved: { kind: "source-moved", taskId: id, from, to: to.source } };
}

export function judgedByCommits(task: Task, anchors: AnchorStates): boolean {
  return task.source !== undefined && anchors.get(task.id)?.kind === "none";
}

export function namesCommitsSinceMark(task: Task, anchors: AnchorStates): boolean {
  return judgedByCommits(task, anchors) || anchors.get(task.id)?.kind === "changed";
}

function anchorState(task: Task, facts: RepoFacts): AnchorState {
  return anchorStateIn(task, task.source === undefined ? undefined : facts.texts.get(sourcePath(task.source)));
}

export function anchorHolds(task: AnchoredTask, text: string | null): boolean {
  const state = anchorStateIn(task, text);
  return state.kind === "same" || state.kind === "moved";
}

function anchorStateIn(task: AnchoredTask, text: string | null | undefined): AnchorState {
  if (task.anchor === undefined || task.source === undefined || !hasLines(task.source) || !isAnchorFor(task.anchor, task.source)) return { kind: "none" };
  if (text === null || text === undefined) return { kind: "none" };
  if (windowMatches(text, task.source, task.anchor)) return { kind: "same", source: task.source, anchor: task.anchor };
  const moved = findMoved(text, task.source, task.anchor) ?? findIntactLines(text, task.source, task.anchor);
  const movedAnchor = moved === null ? null : anchorOf(text, moved);
  return moved === null || movedAnchor === null ? { kind: "changed" } : { kind: "moved", source: moved, anchor: movedAnchor };
}

export type PresenceOffDisk = "present" | "missing" | "unchecked";

export function presenceOffDisk(path: string, branches: BranchHistory): PresenceOffDisk {
  switch (branches.kind) {
    case "no-repo":
      return "missing";
    case "unreadable":
      return "unchecked";
    case "read":
      return livesOnAnotherBranch(path, branches) ? "present" : "missing";
  }
}

function livesOnAnotherBranch(path: string, facts: Extract<BranchHistory, { kind: "read" }>): boolean {
  return !committedIn(facts.committedHere, path) && committedIn(facts.onBranchTips, path);
}

export function committedIn(files: ReadonlySet<string>, path: string): boolean {
  return [...files].some((file) => isWithin(file, path));
}

function followRenames(path: string, commits: readonly Commit[], mark: number): string | undefined {
  let current = path;
  for (const commit of commits.toReversed()) {
    if (Date.parse(commit.date) <= mark) continue;
    const move = commit.files.find((file) => file.renamedFrom === current);
    if (move) current = move.path;
  }
  return current === path ? undefined : current;
}

function commitRef(commit: Commit): CommitRef {
  return { sha: commit.shortSha, subject: commit.subject };
}

export function taskRef(task: Task): TaskRef {
  return { id: task.id, title: task.title };
}
