import { join } from "node:path";
import { MINUTE_MS } from "../core/model/dates";
import { remembered } from "../core/remembered";
import { costReport } from "../core/stats/cost/cost-report";
import type { CostReport } from "../core/stats/types";
import { createJsonlTail } from "../core/store/jsonl-tail";
import {
  cachedRepoRoots,
  lookupProjectForRecordedDir,
  unreadableDirHasNoRepo,
  type KnownProjects,
  type ProjectLookup,
  type ProjectLookupAt,
  type RecordedRepos,
  type RepoContext,
} from "../core/store/resolve-project";
import { cliRunSchema, RUNS_FILE, type CliRun } from "../core/store/runs";
import { usageBucketsOf } from "../core/usage/usage-cache";
import type { UsageSnapshot } from "./usage-scanner";

type CostRequest = { usage: UsageSnapshot; known: KnownProjects; projectId: string | undefined; now: Date };

type OwnerIndex = RecordedRepos & { known: KnownProjects; started: number; owners: Map<string, Promise<ProjectLookupAt>> };

type CostSource = {
  stateKey: (usage: UsageSnapshot) => Promise<string>;
  costReport: (request: CostRequest) => Promise<CostReport>;
};

export function createCostSource(root: string, home: string): CostSource {
  const runsTail = createJsonlTail<CliRun>(join(root, RUNS_FILE), cliRunSchema);
  const context: RepoContext = { home, onUnreadable: unreadableDirHasNoRepo };
  let index: OwnerIndex | undefined;
  const ownersFor = (known: KnownProjects, worktreeRepos: RecordedRepos["worktreeRepos"]) => {
    if (!index || Date.now() - index.started >= MINUTE_MS || index.worktreeRepos !== worktreeRepos) {
      index = { known, worktreeRepos, started: Date.now(), owners: new Map(), lookupRepoRoot: cachedRepoRoots(context) };
    } else if (index.known !== known) {
      index = { ...index, known, owners: new Map() };
    }
    return index;
  };

  return {
    stateKey: async (usage) => {
      const { length, generation } = await runsTail.read();
      return JSON.stringify([usage.revision, generation, length]);
    },
    costReport: async (request) => {
      const { values: runs } = await runsTail.read();
      const {
        usage: { cache, scan },
        known,
        projectId,
        now,
      } = request;
      const buckets = usageBucketsOf(cache);
      const ownersByCwd = new Map<string, ProjectLookupAt>();
      if (projectId !== undefined) {
        const current = ownersFor(known, cache.worktreeRepos);
        const cwds = new Set([...buckets, ...runs].map((entry) => entry.cwd));
        await Promise.all([...cwds].map(async (cwd) => ownersByCwd.set(cwd, await ownerOf(current, cwd, context))));
      }
      return costReport({ buckets, runs, projectOf: (cwd, at) => projectIdIn(ownersByCwd.get(cwd)?.(at)), projectId, now, scan });
    },
  };
}

function ownerOf(index: OwnerIndex, cwd: string, context: RepoContext): Promise<ProjectLookupAt> {
  return remembered(index.owners, cwd, () => lookupProjectForRecordedDir(index.known, cwd, index, context));
}

function projectIdIn(lookup: ProjectLookup | undefined): string | null {
  return lookup && "project" in lookup ? lookup.project.id : null;
}
