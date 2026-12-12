import type { CodeCacheSnapshot } from "./code-cache";
import { churnWindowStart } from "./code-window";
import type { FixChangesCache } from "./fix-changes";
import { repoOfFixKey, storedRepoFixKey, type RepoFixKey } from "./fix-key";
import type { MissingFixes } from "./missing-fixes";
import type { RepoScan } from "./repo-scan";
import type { FixCommit } from "./types";

export type CodeMemory = { repos: Map<string, RepoScan>; fixes: Map<RepoFixKey, FixCommit>; checkedAt: Map<RepoFixKey, string | null>; changes: FixChangesCache; missing: MissingFixes };

export function emptyCodeMemory(): CodeMemory {
  return { repos: new Map(), fixes: new Map(), checkedAt: new Map(), changes: new Map(), missing: new Map() };
}

export function snapshotOf({ repos, fixes, checkedAt, changes }: CodeMemory): CodeCacheSnapshot {
  return { repos: Object.fromEntries(repos), fixes: Object.fromEntries(fixes), checkedAt: Object.fromEntries(checkedAt), changes: Object.fromEntries(changes) };
}

export function fillMissing(memory: CodeMemory, snapshot: CodeCacheSnapshot): void {
  for (const [repo, entry] of Object.entries(snapshot.repos)) if (!memory.repos.has(repo)) memory.repos.set(repo, entry);
  for (const [storedKey, changes] of Object.entries(snapshot.changes)) {
    const key = storedRepoFixKey(storedKey);
    if (!memory.changes.has(key)) memory.changes.set(key, changes);
  }
  for (const [storedKey, commit] of Object.entries(snapshot.fixes)) {
    const key = storedRepoFixKey(storedKey);
    if (memory.fixes.has(key)) continue;
    const main = snapshot.checkedAt[key];
    if (main !== undefined) rememberFix(memory, key, main, commit);
  }
}

export function rememberFix({ fixes, checkedAt }: CodeMemory, key: RepoFixKey, main: string | null, commit: FixCommit): void {
  checkedAt.set(key, main);
  fixes.set(key, commit);
}

export function forgetStaleFixes(memory: CodeMemory, now: Date, requested: ReadonlySet<RepoFixKey>): void {
  for (const key of memory.changes.keys()) if (!memory.fixes.has(key) && !requested.has(key)) memory.changes.delete(key);
  const oldest = churnWindowStart(now).getTime();
  for (const [key, commit] of memory.fixes) {
    if (requested.has(key) || Date.parse(commit.date) >= oldest) continue;
    forgetFix(memory, key);
  }
}

export function retainRepos(memory: CodeMemory, kept: ReadonlySet<string>): void {
  for (const repo of memory.missing.keys()) if (!kept.has(repo)) memory.missing.delete(repo);
  for (const repo of memory.repos.keys()) if (!kept.has(repo)) memory.repos.delete(repo);
  for (const key of memory.changes.keys()) if (!kept.has(repoOfFixKey(key))) memory.changes.delete(key);
  for (const key of memory.fixes.keys()) if (!kept.has(repoOfFixKey(key))) forgetFix(memory, key);
}

export function forgetFix(memory: CodeMemory, key: RepoFixKey): void {
  memory.fixes.delete(key);
  memory.checkedAt.delete(key);
  memory.changes.delete(key);
}
