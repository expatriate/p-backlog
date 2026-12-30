import { asGitRunner, commitHashOf, objectIds, runGitOutcome, type CommitHash, type GitOutcomeRunner, type RepoGit } from "../git/run";
import type { Task } from "../model/types";
import { sourcePath } from "../model/source";
import { namesCommitsSinceMark, type AnchorStates, type KnownCommits } from "./candidates";
import { isInsideRepo, mainlineCommitsOff, type Commit, type CommitLookup, type RepoFacts } from "./repo-facts";
import { reviewMark, type MarkCommits } from "./reviewed-task";
import { changesSinceMark, commitsTouching, type LateCommits } from "./source-commits";
import { taskBases, type TaskBases } from "./task-base";

export type LateCommitsQuestion = {
  repo: string;
  tasks: readonly Task[];
  facts: RepoFacts;
  anchors: AnchorStates;
  marks: MarkCommits;
  knownCommits: KnownCommits;
  git?: GitOutcomeRunner;
  bases?: TaskBases;
};

export type LateArrivals = { late: LateCommits; unknown: ReadonlySet<string> };

type MarkedSource = { task: Task; path: string; mark: number; markCommit: string };

type LookedUpSource = Omit<MarkedSource, "markCommit"> & { lookup: CommitLookup };

type EditedSource = MarkedSource & { markCommit: CommitHash };

type Arrival = { taskId: string; commits: Commit[] | null };

type RepoHistory = RepoGit & { bases: TaskBases };

const NO_LATE_COMMITS: LateCommits = new Map();

const NO_LATE_ARRIVALS: LateArrivals = { late: NO_LATE_COMMITS, unknown: new Set() };

export async function commitsArrivedLate(question: LateCommitsQuestion): Promise<LateArrivals> {
  if (question.facts.history !== "read") return NO_LATE_ARRIVALS;
  const { repo, git = runGitOutcome, bases = taskBases(repo, question.marks, git) } = question;
  const history: RepoHistory = { repo, git: asGitRunner(git), bases };
  const sources = await lookedUpSources(question, bases);
  const marked = sources.flatMap(({ lookup, ...source }) => (lookup.kind === "found" ? [{ ...source, markCommit: lookup.commit }] : []));
  const markUnknown = sources.flatMap(({ task, lookup }) => (lookup.kind === "unknown" ? [{ taskId: task.id, commits: null }] : []));
  const arrivals = [...markUnknown, ...(await arrivalsOf(history, marked))];
  return {
    late: new Map(arrivals.flatMap(({ taskId, commits }) => (commits === null ? [] : [[taskId, commits] as const]))),
    unknown: new Set(arrivals.filter(({ commits }) => commits === null).map(({ taskId }) => taskId)),
  };
}

async function arrivalsOf(history: RepoHistory, marked: readonly MarkedSource[]): Promise<Arrival[]> {
  const edited = await editedSinceMarkCommit(history, marked);
  if (edited === null) return marked.map(({ task }) => ({ taskId: task.id, commits: null }));
  const judged = await Promise.all(edited.map(async (source) => ({ source, base: await history.bases.baseOf(source.task) })));
  const unknown = judged.flatMap(({ source, base }) => (base.kind === "unknown" ? [{ taskId: source.task.id, commits: null }] : []));
  const onLine = judged.flatMap(({ source, base }) => (base.kind === "exact" ? [source] : []));
  const markCommits = [...new Set(onLine.map(({ markCommit }) => markCommit))];
  const byMarkCommit = await Promise.all(
    markCommits.map((markCommit) =>
      arrivedAfter(
        history,
        markCommit,
        onLine.filter((source) => source.markCommit === markCommit),
      ),
    ),
  );
  return [...unknown, ...byMarkCommit.flat()];
}

async function lookedUpSources({ tasks, facts, anchors, knownCommits }: LateCommitsQuestion, bases: TaskBases): Promise<LookedUpSource[]> {
  const sourcesByTask = await Promise.all(
    tasks.map(async (task) => {
      if (task.source === undefined || !namesCommitsSinceMark(task, anchors)) return [];
      const path = sourcePath(task.source);
      if (facts.unreadable.has(path) || !facts.existing.has(path) || !isInsideRepo(path) || changedByDate(task, path, facts, knownCommits)) return [];
      const found = await bases.markCommit(task);
      const lookup: CommitLookup = found.kind === "found" && path.includes("\n") ? { kind: "unknown" } : found;
      const mark = reviewMark(task);
      if (lookup.kind !== "none") return [{ task, path, mark, lookup }];
      const boundary = facts.shallowUntil?.get(path);
      return boundary !== undefined && boundary > mark ? [{ task, path, mark, lookup: { kind: "unknown" as const } }] : [];
    }),
  );
  return sourcesByTask.flat();
}

function changedByDate(task: Task, path: string, facts: RepoFacts, knownCommits: KnownCommits): boolean {
  const { commits, uncommitted } = changesSinceMark({ facts, late: NO_LATE_COMMITS }, task, path);
  return uncommitted || commits.some((commit) => knownCommits.get(task.id)?.has(commit.sha) !== true);
}

async function editedSinceMarkCommit({ repo, git }: RepoHistory, sources: readonly MarkedSource[]): Promise<EditedSource[] | null> {
  const objects = ({ markCommit, path }: MarkedSource) => ({ commit: `${markCommit}^{commit}`, atMark: `${markCommit}^{commit}:./${path}`, atHead: `HEAD:./${path}` });
  const ids = await objectIds(
    git,
    repo,
    sources.flatMap((source) => Object.values(objects(source))),
  );
  if (ids === null) return null;
  return sources.flatMap((source) => {
    const { commit, atMark, atHead } = objects(source);
    const markCommit = commitHashOf(ids.get(commit) ?? null);
    return markCommit === null || ids.get(atMark) === ids.get(atHead) ? [] : [{ ...source, markCommit }];
  });
}

async function arrivedAfter(view: RepoHistory, markCommit: CommitHash, sources: readonly EditedSource[]): Promise<Arrival[]> {
  const arrived = await mainlineCommitsOff(view, markCommit, [...new Set(sources.map(({ path }) => path))]);
  return sources.map(({ task, path, mark }) => ({ taskId: task.id, commits: arrived === null ? null : commitsTouching(arrived, path, { until: mark }) }));
}
