import { RECORD, type GitRunner } from "../git/run";
import { repoFixKey, type RepoFixKey } from "./fix-key";
import { CHURN_EXCLUDES, numstatLines, records } from "./git-code";
import { isTestPath } from "./test-paths";

const RENAME_ARROW = " => ";
const COMMITS_PER_DIFF = 192;

export type FixChanges = { full: string; lines: number; testLines: number; paths: string[] };
export type FixChangesCache = Map<RepoFixKey, FixChanges>;

type ChangeRequest = { hashes: ReadonlyMap<string, string>; cache: FixChangesCache; boundaries: ReadonlySet<string> };

export async function readFixChanges(git: GitRunner, repo: string, { hashes, cache, boundaries }: ChangeRequest): Promise<Map<string, FixChanges> | null> {
  const changes = new Map<string, FixChanges>();
  for (const [hash, full] of hashes) {
    if (boundaries.has(full)) continue;
    const cached = cache.get(repoFixKey(repo, hash));
    if (cached?.full === full) changes.set(full, cached);
  }
  const missing = [...new Set(hashes.values())].filter((full) => !boundaries.has(full) && !changes.has(full));
  const batches = [];
  for (let i = 0; i < missing.length; i += COMMITS_PER_DIFF) batches.push(readDiff(git, repo, missing.slice(i, i + COMMITS_PER_DIFF)));
  for (const batch of await Promise.all(batches)) {
    if (batch === null) return null;
    for (const entry of batch) changes.set(entry.full, entry);
  }
  for (const [hash, full] of hashes) {
    const entry = changes.get(full) ?? { full, lines: 0, testLines: 0, paths: [] };
    const key = repoFixKey(repo, hash);
    if (boundaries.has(full)) cache.delete(key);
    else cache.set(key, entry);
  }
  return changes;
}

async function readDiff(git: GitRunner, repo: string, commits: string[]): Promise<FixChanges[] | null> {
  const output = await git(
    repo,
    ["log", "--no-walk=unsorted", "--stdin", `--format=tformat:${RECORD}%H`, "--numstat", "--diff-merges=first-parent", "--relative", "--", ".", ...CHURN_EXCLUDES],
    commits.join("\n") + "\n",
  );
  if (output === null) return null;
  return records(output).map((record) => {
    const [full = "", ...rows] = record.split("\n");
    const paths = [];
    const testRows = [];
    for (const row of rows) {
      const path = row.split("\t")[2];
      if (!path) continue;
      if (!path.includes(RENAME_ARROW)) paths.push(path);
      if (isTestPath(path)) testRows.push(row);
    }
    return { full: full.trim(), lines: numstatLines(rows), testLines: numstatLines(testRows), paths };
  });
}
