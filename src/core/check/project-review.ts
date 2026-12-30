import { join } from "node:path";
import type { PathErrorHandler } from "../errors";
import { openCodeGraph, type CodeGraph } from "../code-review-graph/graph-db";
import type { CandidateEvidence, CheckMode, FilteredSighting, TaskEvidence } from "../journal/events";
import type { Project, Task } from "../model/types";
import { attemptReportingFailure, readTextIfFile } from "../store/fs-utils";
import { readJournal } from "../store/journal";
import { runGitOutcome, type GitOutcomeRunner } from "../git/run";
import { codeStateOf, snippetOf } from "./anchor";
import { commitsKnownAtMark } from "./known-commits";
import type { LandingCache } from "./landed-content";
import { commitsArrivedLate } from "./late-commits";
import {
  CODE_STATE,
  anchorStates,
  codeReview,
  judgedByCommits,
  relocationPlan,
  renamePlan,
  resolveRename,
  type AnchorPlan,
  type AnchorStates,
  type Candidate,
  type ChangeContext,
  type CodeReview,
  type ReportedCandidate,
} from "./candidates";
import { isReviewable, markCommitsIn, reviewMark, type MarkCommits } from "./reviewed-task";
import { duplicateCandidates, type SymbolOf } from "./duplicates";
import { currentSourcesOf, traceSources, type SourceTraces } from "./current-source";
import type { CheckProblem } from "./findings";
import { awaitingMerge } from "./awaiting-merge";
import { branchesOf, collectRepoFacts, locateRepo, type DiffExcerpt, type RepoFacts } from "./repo-facts";
import { markLineOf, taskBases, type TaskBases } from "./task-base";
import { lineSuffix, sourcePath } from "../model/source";
import { recordedSourceRepos, settledSourceRepos, tasksByCheckout, type ProjectCheckout } from "./project-repo";
import type { LateCommits } from "./source-commits";
import { fileHashes, filterBySymbol, symbolLookup, symbolNames, type SymbolFilterContext } from "./symbol-filter";

const PROBLEM_LIMIT = 400;

export type ProjectReview = {
  projectId: string;
  candidates: ReportedCandidate[];
  filtered: FilteredSighting[];
  plans: AnchorPlan[];
  problems: CheckProblem[];
  unchecked: TaskEvidence[];
  awaitingMerge: string[];
  skipped: string[];
};

export type ReviewScope = {
  checkouts: readonly ProjectCheckout[];
  marks: MarkCommits;
  mode: CheckMode;
  onUnreadable: PathErrorHandler;
  git?: GitOutcomeRunner | undefined;
  landingCache?: LandingCache | undefined;
};

type RepoReviewScope = Pick<ReviewScope, "marks" | "mode" | "onUnreadable" | "landingCache"> & { repo: string; git: GitOutcomeRunner; graph: CodeGraph | null; readText: typeof readTextIfFile };

type RepoReview = Omit<ProjectReview, "projectId"> & { symbolOf: SymbolOf };

type ProjectContext = SymbolFilterContext & { facts: RepoFacts; traces: SourceTraces; bases: TaskBases };

type Verdict =
  | { kind: "keep"; candidate: Candidate }
  | { kind: "drop"; reason: "other-branch" | "unchanged" | "renamed" | "intact"; plan?: AnchorPlan | undefined }
  | { kind: "drop"; reason: "symbol"; filtered: FilteredSighting; plan: AnchorPlan | undefined };

type RepoScope = RepoReviewScope & { facts: RepoFacts; late: LateCommits; bases: TaskBases };

type MergeScope = Pick<RepoScope, "repo" | "marks" | "git" | "bases"> & { projectId: string };

type MergeJudgement = Pick<ProjectReview, "candidates" | "filtered" | "plans" | "awaitingMerge" | "problems">;

export async function readMarkCommits(root: string, projectId: string, onJournalUnreadable: (error: unknown) => void): Promise<MarkCommits> {
  const journal = await readJournal(join(root, projectId), projectId).catch((error: unknown) => {
    onJournalUnreadable(error);
    return null;
  });
  return markCommitsIn(journal?.events ?? []);
}

export async function projectReview(project: Project, allTasks: readonly Task[], { checkouts, git = runGitOutcome, ...scope }: ReviewScope): Promise<ProjectReview> {
  const tasks = allTasks.filter((task) => task.projectId === project.id && isReviewable(task));
  const result: ProjectReview = { projectId: project.id, candidates: [], filtered: [], plans: [], problems: [], unchecked: [], awaitingMerge: [], skipped: [] };
  const full = scope.mode === "full";
  const multiRepo = project.repos.length > 1;
  if (checkouts.length === 0)
    return {
      ...result,
      candidates: full ? duplicateCandidates(tasks, undefined, multiRepo ? new Map() : undefined) : [],
      unchecked: [...evidenceOf(tasks, "source-changed"), ...evidenceOf(tasks, "source-missing")],
    };

  const assigned = await tasksByCheckout(checkouts, tasks, scope.marks);
  const skipped = new Set(tasks.map(({ id }) => id));
  const symbols = new Map<string, SymbolOf>();
  const graphs: CodeGraph[] = [];
  const reviews = assigned.map(async ({ checkout, tasks: own, unsettled, marks }) => {
    const repo = checkout.path;
    if (own.length === 0) {
      const problems = full ? historyProblems(project, repo, await locateRepo(repo, git)) : [];
      return { problems };
    }
    const graph = openCodeGraph(repo);
    if (graph) graphs.push(graph);
    const review = await repoReview(project, own, { ...scope, marks, repo, git, graph, readText: checkout.readText });
    for (const { id } of own) {
      skipped.delete(id);
      symbols.set(id, review.symbolOf);
    }
    const plans = checkout.kind === "linked" ? [] : review.plans.filter((plan) => !unsettled.has(plan.id));
    return { ...review, plans };
  });
  try {
    for (const review of await Promise.all(reviews)) {
      result.problems.push(...review.problems);
      if (!("candidates" in review)) continue;
      result.candidates.push(...review.candidates);
      result.filtered.push(...review.filtered);
      result.plans.push(...review.plans);
      result.unchecked.push(...review.unchecked);
      result.awaitingMerge.push(...review.awaitingMerge);
      for (const id of review.skipped) skipped.add(id);
    }
    result.skipped = [...skipped];
    if (full) {
      const availableOwners = () => (checkouts.length < project.repos.length ? recordedSourceRepos(checkouts, tasks, scope.marks) : settledSourceRepos(assigned));
      const repos = multiRepo ? availableOwners() : undefined;
      const symbolOf = (task: Task) => (repos?.has(task.id) === false ? null : (symbols.get(task.id)?.(task) ?? null));
      const duplicates = duplicateCandidates(tasks, symbolOf, repos);
      for (const candidate of duplicates) if (!skipped.has(candidate.task.id)) result.candidates.push(candidate);
    }
    return result;
  } finally {
    await Promise.allSettled(reviews);
    for (const graph of graphs) graph.close();
  }
}

async function repoReview(project: Project, tasks: readonly Task[], scope: RepoReviewScope): Promise<RepoReview> {
  const { repo, marks, onUnreadable, git, landingCache, readText } = scope;
  const facts = await collectRepoFacts(repo, earliestMarks(tasks), { git, readText });
  for (const [path, error] of facts.unreadable) onUnreadable(join(repo, path), error);
  const anchors = anchorStates(tasks, facts);
  const skipped = new Set(tasks.filter((task) => task.source !== undefined && facts.unreadable.has(sourcePath(task.source)) && judgedByCommits(task, anchors)).map((task) => task.id));
  const readable = tasks
    .filter((task) => !skipped.has(task.id))
    .map((task) => {
      if (task.source === undefined) return task;
      const tracked = facts.trackedPaths?.get(sourcePath(task.source));
      return tracked === undefined ? task : { ...task, source: tracked + lineSuffix(task.source) };
    });
  const bases = taskBases(repo, marks, git, landingCache);
  const question = { repo, tasks: readable, facts, anchors, marks, bases, git };
  const knownCommits = await commitsKnownAtMark(question);
  const { late, unknown: lateUnknown } = await commitsArrivedLate({ ...question, knownCommits });
  const repoScope: RepoScope = { ...scope, facts, late, bases };
  const review = codeReview(readable, { facts, late, knownCommits }, anchors);
  const context = await projectContext(readable, review, repoScope);
  const decisions = await Promise.all(review.map(async (entry) => ({ task: entry.task, verdict: await verdictFor(entry, context, scope) })));
  const { problems: mergeProblems, ...judged } = await judgedAgainstMerges(decisions, context, { repo, marks, projectId: project.id, git, bases });
  return {
    ...judged,
    skipped: [...skipped],
    problems: [...historyProblems(project, repo, facts), ...lateCommitsProblems(project, repo, lateUnknown), ...mergeProblems],
    unchecked: uncheckedEvidence(tasks, anchors, facts, lateUnknown),
    symbolOf: symbolNames(context.symbolAt, context.located),
  };
}

async function projectContext(tasks: readonly Task[], review: readonly CodeReview[], { repo, facts, late, mode, onUnreadable, graph, bases }: RepoScope): Promise<ProjectContext> {
  const symbolAt = symbolLookup(graph, fileHashes(repo, onUnreadable));
  const locating = mode === "full" && graph !== null ? tasks : review.flatMap(({ task, candidate }) => (candidate?.kind === "source-changed" ? [task] : []));
  const traces = await traceSources(locating, { facts, late }, bases);
  return { tasksById: new Map(tasks.map((task) => [task.id, task])), located: currentSourcesOf(traces), traces, facts, diffOf: bases.diffSinceBase, bases, symbolAt };
}

async function verdictFor({ task, candidate, plan }: CodeReview, context: ProjectContext, { repo, onUnreadable }: RepoReviewScope): Promise<Verdict> {
  const { facts, bases, traces, located } = context;
  if (candidate?.kind === "source-missing") {
    const missing = await resolveRename(task, candidate, bases, facts);
    if (missing.renamedTo !== undefined) {
      const text = await attemptReportingFailure(join(repo, missing.renamedTo), readTextIfFile, onUnreadable);
      const moved = text === null ? null : renamePlan(task, missing.renamedTo, text);
      if (moved) return { kind: "drop", reason: "renamed", plan: moved };
    }
    return { kind: "keep", candidate: missing };
  }
  const trace = candidate?.kind === "source-changed" && candidate.method === "anchor" ? traces.get(task.id) : undefined;
  if (trace?.kind === "other-branch") return { kind: "drop", reason: "other-branch" };
  const intact = trace?.kind === "traced" && !trace.linesChanged;
  const symbol = candidate && !intact ? await filterBySymbol(candidate, context) : undefined;
  if (symbol && "kept" in symbol) return { kind: "keep", candidate: symbol.kept };
  const current = located.get(task.id);
  const moved = current && (intact || symbol) ? relocationPlan(task, current, facts) : null;
  const canAnchor = !plan || task.anchor !== undefined || markLineOf(await bases.baseOf(task)) === "this-line";
  const settled = moved ?? (canAnchor ? plan : undefined);
  return symbol ? { kind: "drop", reason: "symbol", filtered: symbol.filtered, plan: settled } : { kind: "drop", reason: intact ? "intact" : "unchanged", plan: settled };
}

type Decision = { task: Task; verdict: Verdict };

async function judgedAgainstMerges(decisions: readonly Decision[], context: ProjectContext, { repo, marks, projectId, git, bases }: MergeScope): Promise<MergeJudgement> {
  const involved = decisions.filter(({ verdict }) => verdict.kind === "keep" || verdict.reason === "symbol" || verdict.plan);
  const { pending, unknownBranches } = await awaitingMerge({ repo, tasks: involved.map(({ task }) => task), marks, git, bases });
  const judged = involved.flatMap(({ task, verdict }) => (pending.has(task.id) ? [] : [verdict]));
  return {
    candidates: await Promise.all(judged.flatMap((verdict) => (verdict.kind === "keep" ? [withContext(verdict.candidate, context)] : []))),
    filtered: judged.flatMap((verdict) => (verdict.kind === "drop" && verdict.reason === "symbol" ? [verdict.filtered] : [])),
    plans: judged.flatMap((verdict) => (verdict.kind === "drop" && verdict.plan ? [verdict.plan] : [])),
    awaitingMerge: [...pending],
    problems: unknownBranches.length === 0 ? [] : [{ kind: "merge-state-unknown", projectId, repo, branches: unknownBranches }],
  };
}

function uncheckedEvidence(tasks: readonly Task[], anchors: AnchorStates, facts: RepoFacts, lateUnknown: ReadonlySet<string>): TaskEvidence[] {
  const { history, existing } = facts;
  const branches = branchesOf(facts);
  const changeUnchecked = tasks.filter((task) => judgedByCommits(task, anchors) && (history !== "read" || lateUnknown.has(task.id)));
  const missingUnchecked = branches.kind === "unreadable" ? tasks.filter((task) => task.source !== undefined && !existing.has(sourcePath(task.source))) : [];
  return [...evidenceOf(changeUnchecked, "source-changed"), ...evidenceOf(missingUnchecked, "source-missing")];
}

function evidenceOf(tasks: readonly Task[], evidence: CandidateEvidence): TaskEvidence[] {
  return tasks.map((task) => ({ task: task.id, evidence }));
}

function historyProblems(project: Project, repo: string, facts: RepoFacts | Awaited<ReturnType<typeof locateRepo>>): CheckProblem[] {
  switch (facts.history) {
    case "read":
      return "branches" in facts && facts.branches.kind === "unreadable" ? [{ kind: "project-branches-unreadable", projectId: project.id, repo }] : [];
    case "not-a-repo":
      return [{ kind: "project-repo-not-git", projectId: project.id, repo }];
    case "unsafe-repo":
      return [{ kind: "project-repo-unsafe", projectId: project.id, repo, trustCommand: facts.trustCommand }];
    case "unreadable":
      return [{ kind: "project-history-unreadable", projectId: project.id, repo }];
  }
}

function lateCommitsProblems(project: Project, repo: string, lateUnknown: ReadonlySet<string>): CheckProblem[] {
  return lateUnknown.size === 0 ? [] : [{ kind: "late-commits-unknown", projectId: project.id, repo, taskIds: [...lateUnknown] }];
}

function earliestMarks(tasks: readonly Task[]): Map<string, number> {
  const marks = new Map<string, number>();
  for (const task of tasks) {
    if (task.source === undefined) continue;
    const path = sourcePath(task.source);
    marks.set(path, Math.min(marks.get(path) ?? Number.POSITIVE_INFINITY, reviewMark(task)));
  }
  return marks;
}

async function withContext(candidate: Candidate, { tasksById, located, facts, diffOf }: ProjectContext): Promise<ReportedCandidate> {
  if (candidate.kind !== "source-changed") return candidate;
  const task = tasksById.get(candidate.task.id);
  if (task === undefined) return candidate;
  const text = facts.texts.get(candidate.path);
  const current = located.get(task.id) ?? undefined;
  const source = current ?? task.source;
  const snippet = text === undefined || source === undefined ? undefined : snippetOf(text, source);
  const codeState = text === undefined || source === undefined ? undefined : codeStateOf(text, source);
  const excerpt = (await diffOf(task, candidate.path))?.excerpt;
  const problem = firstParagraph(task.body);
  const moved = current === undefined || current === task.source ? {} : { source: current };
  const code = { ...(snippet === undefined ? {} : { snippet }), ...(codeState === undefined ? {} : { [CODE_STATE]: codeState }) };
  return { ...candidate, ...moved, ...(problem === undefined ? {} : { problem }), ...code, ...diffFields(excerpt) };
}

function diffFields(excerpt: DiffExcerpt | undefined): Pick<ChangeContext, "diff" | "diffOmittedLines"> {
  if (excerpt === undefined) return {};
  return excerpt.omittedLines === 0 ? { diff: excerpt.text } : { diff: excerpt.text, diffOmittedLines: excerpt.omittedLines };
}

function firstParagraph(body: string): string | undefined {
  const paragraph =
    body
      .trim()
      .split(/\n\s*\n/)[0]
      ?.trim() ?? "";
  if (paragraph === "") return undefined;
  return paragraph.length <= PROBLEM_LIMIT ? paragraph : `${paragraph.slice(0, PROBLEM_LIMIT)}…`;
}
