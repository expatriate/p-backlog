import { join } from "node:path";
import { remembered } from "../remembered";
import type { TaskOrigin } from "../journal/events";
import type { PathErrorHandler } from "../errors";
import { resolveCommits, runGit } from "../git/run";
import type { Project, Task } from "../model/types";
import { fileExists, attemptReportingFailure, readTextIfFile, realpathOrNull } from "../store/fs-utils";
import { expandHome } from "../store/paths";
import type { GitRoots, RepoContext } from "../store/resolve-project";
import { anchorOf } from "./anchor";
import { sourcePath } from "../model/source";
import { anchorHolds, committedIn, presenceOffDisk, type AnchoredTask, type PresenceOffDisk } from "./candidates";
import { latestRecordedCommit, recordedSourceRepo, type MarkCommits } from "./reviewed-task";
import { branchHistoryOf, locateRepo, pathsEverCommitted } from "./repo-facts";

export type SourcePresence = { kind: PresenceOffDisk } | { kind: "unsafe-repo"; trustCommand: string };

export type SourceAnchor = { kind: "no-file" } | { kind: "uncomputable" } | { kind: "anchor"; anchor: string };

export type RepoLookup = RepoContext & { workingRoots: GitRoots | null };

export async function sourceAnchor(repo: string | undefined, source: string, onUnreadable: PathErrorHandler): Promise<SourceAnchor> {
  const text = repo === undefined ? null : await attemptReportingFailure(join(repo, sourcePath(source)), readTextIfFile, onUnreadable);
  if (text === null) return { kind: "no-file" };
  const anchor = anchorOf(text, source);
  return anchor === null ? { kind: "uncomputable" } : { kind: "anchor", anchor };
}

export async function sourcePresence(repo: string, source: string, onUnreadable: PathErrorHandler): Promise<SourcePresence> {
  const path = sourcePath(source);
  const onDisk = await attemptReportingFailure(join(repo, path), fileExists, onUnreadable);
  const presentOrUnreadable = onDisk !== false;
  if (presentOrUnreadable) return { kind: "present" };
  const location = await locateRepo(repo);
  if (location.history === "unsafe-repo") return { kind: "unsafe-repo", trustCommand: location.trustCommand };
  return { kind: presenceOffDisk(path, await branchHistoryOf(repo, location, [path])) };
}

export type ProjectCheckout = {
  path: string;
  key: string;
  kind: "linked" | "cwd" | "other";
  multiRepo: boolean;
  readText: typeof readTextIfFile;
  onUnreadable: PathErrorHandler;
};

export type RepoChoice = { checkout: ProjectCheckout; recordIn: string | undefined; recordRepo: string | undefined };

type CheckoutTasks = { checkout: ProjectCheckout; tasks: Task[]; unsettled: Set<string>; knownOwners: Set<string>; marks: MarkCommits };

type OwnedSource = AnchoredTask & { explicit?: true; ownerCommit?: string | undefined; ownerRepo?: string | undefined };

type PathTrace = "committed" | "unknown" | "none";
type Histories = Map<ProjectCheckout, Map<string, PathTrace>>;
type Question = { checkout: ProjectCheckout; path: string };

type SourceEvidence = {
  task: OwnedSource;
  path: string | undefined;
  onDisk: ProjectCheckout[];
  owner: ProjectCheckout | undefined;
};

export async function projectCheckouts(project: Project, { workingRoots, home, onUnreadable }: RepoLookup): Promise<ProjectCheckout[]> {
  const multiRepo = project.repos.length > 1;
  const texts = new Map<string, Promise<string | null>>();
  const readText = (file: string) => remembered(texts, file, () => readTextIfFile(file));
  const repos = await Promise.all(
    project.repos.map(async (key): Promise<ProjectCheckout | undefined> => {
      const path = expandHome(key, home);
      if (!(await attemptReportingFailure(path, fileExists, onUnreadable))) return;
      if (workingRoots === null || realpathOrNull(path) !== workingRoots.main) return { key, path, kind: "other", multiRepo, readText, onUnreadable };
      return { key, path: workingRoots.worktree, kind: workingRoots.worktree === workingRoots.main ? "cwd" : "linked", multiRepo, readText, onUnreadable };
    }),
  );
  return repos.filter((repo) => repo !== undefined).sort((a, b) => Number(a.kind === "other") - Number(b.kind === "other"));
}

function repoChoice(checkout: ProjectCheckout, certainty: "owner" | "file" | "unsettled"): RepoChoice {
  return { checkout, recordIn: certainty === "unsettled" ? undefined : checkout.path, recordRepo: certainty === "owner" ? checkout.key : undefined };
}

export async function explicitSourceRepo(project: Project, lookup: RepoLookup, source: string, knownCheckouts?: readonly ProjectCheckout[]): Promise<RepoChoice | undefined> {
  const checkouts = knownCheckouts ?? (await projectCheckouts(project, lookup));
  const draft: OwnedSource = { source, explicit: true };
  const choices = await sourceChoices(checkouts, [draft]);
  const choice = choices.get(draft);
  return choice && choice.checkout.kind !== "other" ? repoChoice(choice.checkout, "owner") : choice;
}

export async function taskRepo(project: Project, lookup: RepoLookup, task: Task, readMarks: () => Promise<MarkCommits>): Promise<RepoChoice | undefined> {
  const checkouts = await projectCheckouts(project, lookup);
  const source = project.repos.length > 1 ? ownedSource(task, await readMarks()) : task;
  return (await sourceChoices(checkouts, [source])).get(source);
}

export async function tasksByCheckout(checkouts: readonly ProjectCheckout[], tasks: readonly Task[], marks: MarkCommits): Promise<CheckoutTasks[]> {
  const sources = tasks.map((task) => ({ task, ...ownedSource(task, marks) }));
  const owners = await commitOwners(checkouts, sources);
  const choices = await sourceChoices(checkouts, sources, owners);
  const assigned = new Map<ProjectCheckout, CheckoutTasks>();
  for (const checkout of checkouts) {
    const localMarks = checkout.multiRepo ? marksForCheckout(marks, checkout, owners) : marks;
    assigned.set(checkout, { checkout, tasks: [], unsettled: new Set(), knownOwners: new Set(), marks: localMarks });
  }
  for (const source of sources) {
    const choice = choices.get(source);
    if (!choice) continue;
    const group = assigned.get(choice.checkout);
    if (!group) continue;
    group.tasks.push(source.task);
    if (choice.recordIn === undefined) group.unsettled.add(source.task.id);
    if (choice.recordRepo !== undefined) group.knownOwners.add(source.task.id);
  }
  return [...assigned.values()];
}

type CommitHolders = { owner: ProjectCheckout | undefined; holders: ProjectCheckout[] };
type CommitOwners = ReadonlyMap<string, CommitHolders>;

function marksForCheckout(marks: MarkCommits, checkout: ProjectCheckout, owners: CommitOwners): MarkCommits {
  const local = <T extends TaskOrigin>(entries: ReadonlyMap<string, T>) => {
    const kept = new Map<string, T>();
    for (const [id, mark] of entries) {
      const match = owners.get(mark.commit);
      if (mark.repo !== undefined) {
        if (mark.repo === checkout.key) kept.set(id, mark);
      } else if (!match || match.owner === checkout) kept.set(id, mark);
      else if (match.holders.includes(checkout)) kept.set(id, { ...mark, branch: undefined });
    }
    return kept;
  };
  return { origins: local(marks.origins), verifications: local(marks.verifications), sourceRepos: marks.sourceRepos };
}

export function settledSourceRepos(assigned: readonly CheckoutTasks[]): Map<string, string> {
  return new Map(assigned.flatMap(({ checkout, knownOwners }) => [...knownOwners].map((id) => [id, checkout.path])));
}

export function recordedSourceRepos(checkouts: readonly ProjectCheckout[], tasks: readonly Task[], marks: MarkCommits): Map<string, string> {
  const paths = new Map(checkouts.map(({ key, path }) => [key, path]));
  return new Map(
    tasks.flatMap((task): [string, string][] => {
      const key = recordedSourceRepo(task, marks);
      const path = key === undefined ? undefined : paths.get(key);
      return path === undefined ? [] : [[task.id, path]];
    }),
  );
}

function ownedSource(task: Task, marks: MarkCommits): OwnedSource {
  return { source: task.source, anchor: task.anchor, ownerCommit: latestRecordedCommit(task, marks), ownerRepo: recordedSourceRepo(task, marks) };
}

async function sourceChoices<T extends OwnedSource>(checkouts: readonly ProjectCheckout[], tasks: readonly T[], knownOwners?: CommitOwners): Promise<Map<T, RepoChoice>> {
  const choices = new Map<T, RepoChoice>();
  const [first] = checkouts;
  if (!first) return choices;
  if (checkouts.length === 1) {
    for (const task of tasks) {
      if (task.ownerRepo === undefined || task.ownerRepo === first.key) choices.set(task, repoChoice(first, "owner"));
    }
    return choices;
  }
  const owners = knownOwners ?? (await commitOwners(checkouts, tasks));
  const evidence = await Promise.all(
    tasks.map(async (task) => {
      const path = task.source === undefined ? undefined : sourcePath(task.source);
      const byCommit = task.ownerCommit === undefined ? undefined : owners.get(task.ownerCommit)?.owner;
      const owner = task.ownerRepo === undefined ? byCommit : checkouts.find(({ key }) => key === task.ownerRepo);
      const onDisk = path === undefined ? [] : await checkoutsWithSource(checkouts, path);
      return { task, path, owner, onDisk };
    }),
  );
  const histories = await sourceHistories(checkouts, evidence);
  await Promise.all(
    evidence.map(async (item) => {
      const choice = await sourceChoice(checkouts, item, histories);
      if (choice) choices.set(item.task, choice);
    }),
  );
  return choices;
}

async function sourceChoice(checkouts: readonly ProjectCheckout[], evidence: SourceEvidence, histories: Histories): Promise<RepoChoice | undefined> {
  const { task, path, onDisk, owner } = evidence;
  const [first] = checkouts;
  if (!first) return;
  if (path === undefined) return repoChoice(first, "owner");
  const trace = (checkout: ProjectCheckout) => histories.get(checkout)?.get(path) ?? "none";
  if (owner && onDisk.includes(owner)) return repoChoice(owner, "owner");
  if (task.ownerRepo !== undefined) return owner && repoChoice(owner, trace(owner) === "committed" ? "owner" : "unsettled");
  if (owner && trace(owner) !== "none") {
    if (onDisk.length === 0) return repoChoice(owner, trace(owner) === "committed" ? "owner" : "unsettled");
    const anchored = await uniquelyAnchored(evidence);
    return anchored ? repoChoice(anchored, "owner") : repoChoice(owner, "unsettled");
  }
  const [preferred] = onDisk;
  if (preferred) {
    const anchored = await uniquelyAnchored(evidence);
    if (onDisk.length > 1) return anchored ? repoChoice(anchored, "owner") : repoChoice(preferred, "unsettled");
    if (!task.explicit && first.kind === "linked" && trace(first) === "committed" && !anchored) return repoChoice(first, "unsettled");
    const anotherRepoMayOwnSource = checkouts.some((checkout) => checkout !== preferred && trace(checkout) !== "none");
    if (anotherRepoMayOwnSource || (task.anchor !== undefined && !anchored)) return repoChoice(preferred, "file");
    return repoChoice(preferred, "owner");
  }
  const committed = checkouts.filter((checkout) => trace(checkout) === "committed");
  const unknown = checkouts.find((checkout) => trace(checkout) === "unknown");
  if (committed[0]) return repoChoice(committed[0], committed.length === 1 && !unknown ? "owner" : "unsettled");
  if (unknown) return repoChoice(unknown, "unsettled");
  return repoChoice(first, "file");
}

async function uniquelyAnchored({ task, path, onDisk }: SourceEvidence): Promise<ProjectCheckout | undefined> {
  if (task.anchor === undefined || path === undefined) return;
  const matches = await Promise.all(
    onDisk.map(async (checkout) => {
      const text = await attemptReportingFailure(join(checkout.path, path), checkout.readText, checkout.onUnreadable);
      return anchorHolds(task, text) ? checkout : undefined;
    }),
  );
  const anchored = matches.filter((checkout) => checkout !== undefined);
  return anchored.length === 1 ? anchored[0] : undefined;
}

async function checkoutsWithSource(checkouts: readonly ProjectCheckout[], path: string): Promise<ProjectCheckout[]> {
  const present = await Promise.all(
    checkouts.map(async (checkout) => {
      const exists = await attemptReportingFailure(join(checkout.path, path), fileExists, checkout.onUnreadable);
      return exists === false ? undefined : checkout;
    }),
  );
  return present.filter((checkout) => checkout !== undefined);
}

async function commitOwners(checkouts: readonly ProjectCheckout[], tasks: readonly OwnedSource[]): Promise<CommitOwners> {
  const owners = new Map<string, CommitHolders>();
  if (!checkouts[0]?.multiRepo) return owners;
  const commits = [...new Set(tasks.flatMap(({ source, ownerRepo, ownerCommit }) => (source !== undefined && ownerRepo === undefined && ownerCommit !== undefined ? [ownerCommit] : [])))];
  if (commits.length === 0) return owners;
  const answers = await Promise.all(checkouts.map(async (checkout) => ({ checkout, found: await resolveCommits(runGit, checkout.path, commits) })));
  for (const commit of commits) {
    const resolved = answers.flatMap(({ checkout, found }) => {
      const hash = found?.get(commit);
      return hash === undefined ? [] : [{ checkout, hash }];
    });
    const consistent = answers.every(({ found }) => found !== null) && new Set(resolved.map(({ hash }) => hash)).size === 1;
    const holders = consistent ? resolved.map(({ checkout }) => checkout) : [];
    owners.set(commit, { owner: holders.length === 1 && checkouts.length > 1 ? holders[0] : undefined, holders });
  }
  return owners;
}

async function sourceHistories(checkouts: readonly ProjectCheckout[], evidence: readonly SourceEvidence[]): Promise<Histories> {
  const histories: Histories = new Map();
  await askHistories(
    histories,
    evidence.flatMap(({ path, owner, onDisk }) => (path !== undefined && owner && !onDisk.includes(owner) ? [{ checkout: owner, path }] : [])),
  );
  await askHistories(
    histories,
    evidence.flatMap(({ task, path, owner, onDisk }) => {
      if (path === undefined || task.ownerRepo !== undefined || onDisk.length > 1) return [];
      if (owner && (onDisk.includes(owner) || histories.get(owner)?.get(path) !== "none")) return [];
      return checkouts.filter((checkout) => checkout !== owner && !onDisk.includes(checkout)).map((checkout) => ({ checkout, path }));
    }),
  );
  return histories;
}

async function askHistories(histories: Histories, questions: readonly Question[]): Promise<void> {
  const grouped = new Map<ProjectCheckout, Set<string>>();
  for (const { checkout, path } of questions) {
    if (!histories.get(checkout)?.has(path)) remembered(grouped, checkout, () => new Set()).add(path);
  }
  await Promise.all(
    [...grouped].map(async ([checkout, paths]) => {
      const answer = await pathsEverCommitted(checkout.path, [...paths]);
      const known = remembered(histories, checkout, () => new Map());
      for (const path of paths) {
        if (answer.kind === "unreadable") known.set(path, "unknown");
        else known.set(path, answer.kind === "read" && committedIn(answer.committed, path) ? "committed" : "none");
      }
    }),
  );
}

export async function hasCommit(repo: string, sha: string): Promise<boolean> {
  return (await runGit(repo, ["cat-file", "-e", `${sha}^{commit}`])) !== null;
}
