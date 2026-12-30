import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createLimiter } from "../core/git/limit";
import { createJsonlTail } from "../core/store/jsonl-tail";
import { relativeInside } from "../core/store/paths";
import { cachedRepoRoots, unreadableDirHasNoRepo, type GitRoots } from "../core/store/resolve-project";
import { attemptReportingFailure, statOrNull } from "../core/store/fs-utils";
import { cliRunSchema, RUNS_FILE, type CliRun } from "../core/store/runs";
import { usageBucketsOf, type UsageCache } from "../core/usage/usage-cache";
import { retainedSince } from "../core/model/history-window";

const BACKGROUND_REPO_CONCURRENCY = 2;

type ObservedOwner = GitRoots & { createdAt: number | null };

type SettledCwd = { worktree: string; createdAt: number | null } | typeof IN_OWN_REPO;

const IN_OWN_REPO = "in-own-repo";

export function outsideWorktreeRecorder(root: string) {
  const runsTail = createJsonlTail<CliRun>(join(root, RUNS_FILE), cliRunSchema);
  const backgroundSlot = createLimiter(BACKGROUND_REPO_CONCURRENCY);
  const lookupNewCwd = cachedRepoRoots({ onUnreadable: unreadableDirHasNoRepo });
  const lookupChangedCwd = cachedRepoRoots({ onUnreadable: unreadableDirHasNoRepo, ttlMs: 0 });
  const settledCwds = new Map<string, SettledCwd>();
  const isStillSettled = async (cwd: string): Promise<boolean> => {
    const settled = settledCwds.get(cwd);
    if (settled === undefined) return false;
    return settled === IN_OWN_REPO || (await worktreeCreatedAt(settled.worktree)) === settled.createdAt;
  };
  const observeOutsideOwner = async (cwd: string): Promise<ObservedOwner | null> => {
    if ((await isStillSettled(cwd)) || !existsSync(cwd)) return null;
    const roots = await (settledCwds.has(cwd) ? lookupChangedCwd : lookupNewCwd)(cwd);
    if (typeof roots === "string") return null;
    const parent = dirname(roots.worktree);
    const nested = roots.worktree === roots.main && parent !== roots.worktree && typeof (await lookupNewCwd(parent)) !== "string";
    if (!nested && relativeInside(roots.main, roots.worktree) !== null) {
      settledCwds.set(cwd, IN_OWN_REPO);
      return null;
    }
    const createdAt = await worktreeCreatedAt(roots.worktree);
    settledCwds.set(cwd, { worktree: roots.worktree, createdAt });
    return { ...roots, createdAt };
  };
  return async (scanned: UsageCache, now: Date, complete: boolean) => {
    const { values: runs, invalidLines } = await runsTail.read();
    const cutoff = retainedSince(now);
    const cwds = new Set<string>();
    for (const { cwd } of usageBucketsOf(scanned)) {
      if (isAbsolute(cwd)) cwds.add(cwd);
    }
    for (const run of runs) {
      if (Date.parse(run.at) >= cutoff && isAbsolute(run.cwd)) cwds.add(run.cwd);
    }
    if (complete) {
      for (const cwd of settledCwds.keys()) if (!cwds.has(cwd)) settledCwds.delete(cwd);
    }
    const observed = await Promise.all([...cwds].map((cwd) => backgroundSlot(() => observeOutsideOwner(cwd))));
    const newOwners = observed.filter((owner) => owner !== null).filter((owner) => scanned.worktreeRepos[owner.worktree]?.at(-1)?.main !== owner.main);
    const history = newOwners.length ? withNewOwners(scanned.worktreeRepos, newOwners, now) : scanned.worktreeRepos;
    if (!complete || invalidLines > 0) return history;
    const entries = Object.entries(history);
    if (!entries.length) return history;
    const ancestors = new Set<string>();
    for (const cwd of cwds) {
      for (let path = pathKey(cwd); !ancestors.has(path); path = dirname(path)) ancestors.add(path);
    }
    const retained = entries.filter(([worktree]) => ancestors.has(pathKey(worktree)));
    return retained.length === entries.length ? history : Object.fromEntries(retained);
  };
}

async function worktreeCreatedAt(worktree: string): Promise<number | null> {
  const gitFile = await attemptReportingFailure(join(worktree, ".git"), statOrNull, unreadableDirHasNoRepo);
  return gitFile?.mtimeMs ?? null;
}

function withNewOwners(worktreeRepos: UsageCache["worktreeRepos"], owners: readonly ObservedOwner[], now: Date): UsageCache["worktreeRepos"] {
  const tenuresOf = ({ worktree, main, createdAt }: ObservedOwner) => [...(worktreeRepos[worktree] ?? []), { main, since: createdAt ?? now.getTime() }];
  return { ...worktreeRepos, ...Object.fromEntries(owners.map((owner) => [owner.worktree, tenuresOf(owner)])) };
}

function pathKey(path: string): string {
  const absolute = resolve(path);
  return sep === "\\" ? absolute.toLowerCase() : absolute;
}
