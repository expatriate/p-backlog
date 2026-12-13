import { setImmediate } from "node:timers/promises";
import type { Project } from "../model/types";
import { recentFirstParents } from "../git/landing";
import { runGit, type GitRunner } from "../git/run";
import { contentVersion } from "../store/fs-utils";
import { expandHome } from "../store/paths";
import { remembered } from "../remembered";
import { cachePersistence } from "./cache-persistence";
import type { CodeCacheErrorKind, CodeCacheStore } from "./code-cache";
import { emptyCodeMemory, forgetFix, forgetStaleFixes, rememberFix, retainRepos, type CodeMemory } from "./code-memory";
import { projectFixKey, repoFixKey, type ProjectFixKey, type RepoFixKey } from "./fix-key";
import type { RepoRefs } from "./git-code";
import { cachedRefReader } from "./ref-cache";
import { readFixCommits } from "./git-fixes";
import { repoCodeOf, scanRepo, type RepoScan } from "./repo-scan";
import type { FixCommit, FixRequest, ProjectCode, ScannedCode } from "./types";

export type CodeSourceOptions = { home: string; git?: GitRunner; store?: CodeCacheStore; onError?: (kind: CodeCacheErrorKind, error: unknown) => void };

export type CodeSource = {
  startRead: (persistence?: "immediate" | "background") => CodeRead;
  drain: () => Promise<void>;
  retain: (backlogProjects: readonly Project[]) => void;
};

type CodeReportKind = "code" | "effect" | "activity";

export type CodeRead = {
  collect: (projects: readonly Project[], now: Date, kind: CodeReportKind) => Promise<ScannedCode>;
  fixCommits: (projects: readonly Project[], requests: readonly FixRequest[], now: Date) => Promise<ReadonlyMap<ProjectFixKey, FixCommit>>;
  stateKey: (projects: readonly Project[]) => Promise<string>;
};

type FixRepo = { repo: string; main: string | null; shallow: string };

export function createCodeSource({ home, git = runGit, store, onError = () => {} }: CodeSourceOptions): CodeSource {
  const memory = emptyCodeMemory();
  const cache = cachePersistence(memory, store, onError);
  const repoCode = repoReader(git, memory);
  let retainedRepos: ReadonlySet<string> | null = null;
  const retainAndPersist = () => {
    if (retainedRepos !== null) retainRepos(memory, retainedRepos);
    return cache.persist();
  };
  const { saveAfter, drain } = backgroundWrites(retainAndPersist, (error) => onError("read", error));
  const expanded = (projects: readonly Project[]) => [...new Set(projects.flatMap((project) => project.repos.map((repo) => expandHome(repo, home))))];

  const refReader = cachedRefReader(git);
  const requestRefs = batchedRefs(refReader.read);
  const startRead: CodeSource["startRead"] = (persistence = "immediate") => {
    const refs = new Map<string, Promise<RepoRefs>>();
    const refsOf = (repo: string) => remembered(refs, repo, () => requestRefs(repo));
    const statesOf = (projects: readonly Project[]) => Promise.all(expanded(projects).map(async (path) => [path, await refsOf(path)] as const));
    const readFixes: CodeRead["fixCommits"] = async (projects, requests, now) => {
      await cache.restore();
      const reposOf = await fixReposOf(refsOf, projects, home);
      const reposOfProject = (projectId: string) => reposOf.get(projectId) ?? [];
      const results = await Promise.all(requests.flatMap(({ projectId, hashes }) => reposOfProject(projectId).map((fixRepo) => readRepoFixes(git, memory, fixRepo, hashes))));
      const fixes = new Map(results.flat());
      const lookups = fixLookups(requests, reposOfProject);
      const found = new Map(lookups.flatMap(({ key, repoKeys }) => cachedFixEntries(fixes, key, repoKeys)));
      forgetStaleFixes(memory, now, new Set(lookups.flatMap(({ repoKeys }) => repoKeys)));
      return found;
    };
    return {
      stateKey: async (projects) => JSON.stringify(await statesOf(projects)),
      collect: async (projects, now, kind) => {
        await cache.restore();
        const states = await statesOf(projects);
        const scans = new Map(states.map(([path, refs]) => [path, repoCode(path, refs, now, kind)]));
        const completed = Promise.all([...scans.values()].map(({ effect }) => effect));
        if (kind === "effect") await completed.then(retainAndPersist);
        else saveAfter(completed);
        const ready = new Map(await Promise.all([...scans].map(async ([path, scan]) => [path, await scan[kind]] as const)));
        return scannedCode(projects, ready, { home, now, kind });
      },
      fixCommits: async (projects, requests, now) => {
        const fixes = readFixes(projects, requests, now);
        if (persistence === "background") saveAfter(fixes);
        else await fixes.then(retainAndPersist);
        return fixes;
      },
    };
  };
  return {
    startRead,
    drain,
    retain: (backlogProjects) => {
      retainedRepos = new Set(expanded(backlogProjects));
      refReader.retain(retainedRepos);
    },
  };
}

function backgroundWrites(persist: () => Promise<void>, onReadError: (error: unknown) => void) {
  const pending = new Set<Promise<void>>();
  let flushing = Promise.resolve();
  const saveAfter = (update: Promise<unknown>) => {
    const saving = update.catch(onReadError).then(async () => {
      await setImmediate();
      pending.delete(saving);
      if (pending.size === 0) flushing = persist();
    });
    pending.add(saving);
  };
  const drain = async () => {
    while (pending.size > 0) await Promise.allSettled(pending);
    await flushing;
  };
  return { saveAfter, drain };
}

function batchedRefs(read: (repo: string) => Promise<RepoRefs>) {
  const queuedRefs = new Map<string, Promise<RepoRefs>>();
  return (repo: string) =>
    remembered(queuedRefs, repo, async () => {
      await setImmediate();
      queuedRefs.delete(repo);
      return read(repo);
    });
}

function scannedCode(projects: readonly Project[], ready: ReadonlyMap<string, RepoScan | null>, { home, now, kind }: { home: string; now: Date; kind: CodeReportKind }): ScannedCode {
  const unavailable = new Set<string>();
  const projectCodes = projects.map(({ id, name, repos: paths }): ProjectCode => {
    const repos = [];
    for (const path of paths) {
      const scan = ready.get(expandHome(path, home));
      if (scan) repos.push(repoCodeOf(scan, now, kind === "activity"));
      else unavailable.add(path);
    }
    return { projectId: id, name, repos };
  });
  return { projects: projectCodes, unavailableRepos: [...unavailable] };
}

function repoReader(git: GitRunner, memory: CodeMemory) {
  const inFlight = new Map<string, ReturnType<typeof scanRepo> & { refs: RepoRefs; at: Date; activityOnly: boolean }>();
  const scannedAt = new WeakMap<RepoScan, Date>();
  return (repo: string, refs: RepoRefs, now: Date, kind: CodeReportKind) => {
    const current = inFlight.get(repo);
    const previous = memory.repos.get(repo);
    const cachedAt = previous && scannedAt.get(previous);
    const wantsActivity = kind === "activity";
    if ((current && current.at > now) || (cachedAt && cachedAt > now)) {
      return scanRepo(git, repo, { refs, now, previous: undefined, activityOnly: wantsActivity });
    }
    const sameRefs = current && current.refs.head === refs.head && current.refs.main === refs.main && current.refs.shallow === refs.shallow;
    if (sameRefs && (!current.activityOnly || wantsActivity)) return current;
    const activityOnly = wantsActivity && previous?.shallow === (refs.shallow ?? "") && previous.head !== refs.head;
    const scans = scanRepo(git, repo, { refs, now, previous, activityOnly, runningActivity: sameRefs ? current.activity : undefined });
    const stored = scans.effect
      .then((scan) => {
        if (scan !== null && inFlight.get(repo)?.effect === stored) {
          memory.repos.set(repo, scan);
          scannedAt.set(scan, now);
        }
        return scan;
      })
      .finally(() => {
        if (inFlight.get(repo)?.effect === stored) inFlight.delete(repo);
      });
    const reading = { ...scans, refs, at: now, activityOnly, effect: stored };
    inFlight.set(repo, reading);
    return reading;
  };
}

type FixLookup = { key: ProjectFixKey; repoKeys: RepoFixKey[] };

function fixLookups(requests: readonly FixRequest[], reposOfProject: (projectId: string) => readonly FixRepo[]): FixLookup[] {
  return requests.flatMap(({ projectId, hashes }) => hashes.map((hash) => ({ key: projectFixKey(projectId, hash), repoKeys: reposOfProject(projectId).map(({ repo }) => repoFixKey(repo, hash)) })));
}

function cachedFixEntries(fixes: ReadonlyMap<RepoFixKey, FixCommit>, key: ProjectFixKey, repoKeys: readonly RepoFixKey[]): [ProjectFixKey, FixCommit][] {
  const commit = repoKeys.map((repoKey) => fixes.get(repoKey)).find((cached) => cached !== undefined);
  return commit === undefined ? [] : [[key, commit]];
}

async function readRepoFixes(git: GitRunner, memory: CodeMemory, { repo, main, shallow }: FixRepo, hashes: readonly string[]): Promise<[RepoFixKey, FixCommit][]> {
  const result = new Map<RepoFixKey, FixCommit>();
  const checkedAt = shallow ? `${main}:${contentVersion(shallow)}` : main;
  let parents: ReadonlySet<string> | undefined;
  const unsettled = [];
  for (const hash of hashes) {
    const key = repoFixKey(repo, hash);
    const previous = memory.checkedAt.get(key);
    const commit = memory.fixes.get(key);
    if (!shallow && commit?.landedAt && previous && main && previous !== main) parents ??= await recentFirstParents(git, repo, main);
    const stillLanded = commit?.landedAt && previous && parents?.has(previous);
    if (commit && (previous === checkedAt || stillLanded)) result.set(key, commit);
    else unsettled.push(hash);
  }
  for (const [key, commit] of result) rememberFix(memory, key, checkedAt, commit);
  if (unsettled.length > 0) {
    const found = await readFixCommits(git, repo, { hashes: unsettled, mainCommit: main, shallow, changes: memory.changes, missing: memory.missing });
    for (const [hash, commit] of found ?? []) {
      const key = repoFixKey(repo, hash);
      result.set(key, commit);
      if (memory.changes.has(key)) rememberFix(memory, key, checkedAt, commit);
      else forgetFix(memory, key);
    }
  }
  return [...result];
}

async function fixReposOf(refsOf: (repo: string) => Promise<RepoRefs>, projects: readonly Project[], home: string): Promise<Map<string, FixRepo[]>> {
  const entries = await Promise.all(
    projects.map(async (project) => {
      const repos = await Promise.all(
        project.repos.map(async (repo) => {
          const expanded = expandHome(repo, home);
          const refs = await refsOf(expanded);
          return refs.head === null ? [] : [{ repo: expanded, main: refs.main, shallow: refs.shallow ?? "" }];
        }),
      );
      return [project.id, repos.flat()] as const;
    }),
  );
  return new Map(entries);
}
