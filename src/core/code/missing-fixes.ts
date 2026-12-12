import { access, constants } from "node:fs/promises";
import { join } from "node:path";
import { groupBy } from "../collections";
import { errorCode } from "../errors";
import { resolveCommits, type CommitHash, type GitRunner } from "../git/run";
import { HOUR_MS } from "../model/dates";
import { listDir, lstatOrNull } from "../store/fs-utils";

const MAX_MISSING_HASHES = 64;
const ABBREVIATED_HASH = /^[0-9a-f]{7,39}$/u;
const REPOSITORY_PATHS = ["config", "HEAD", "FETCH_HEAD", "shallow", "packed-refs", "refs", "refs/heads", "refs/tags", "refs/remotes", "objects/pack"];

export type MissingFixes = Map<string, { stamp: string; checkedAt: number }>;

export async function resolveFixCommits(git: GitRunner, repo: string, hashes: readonly string[], missing?: MissingFixes) {
  if (!missing || hashes.length > MAX_MISSING_HASHES || !hashes.every((hash) => ABBREVIATED_HASH.test(hash))) return resolveCommits(git, repo, hashes);
  const stamp = await objectStoreStamp(repo, hashes);
  const cached = missing.get(repo);
  const checkedAt = Date.now();
  if (cached && cached.stamp === stamp && checkedAt >= cached.checkedAt && checkedAt - cached.checkedAt < HOUR_MS) return new Map<string, CommitHash>();
  missing.delete(repo);
  const found = await resolveCommits(git, repo, hashes);
  if (found?.size === 0 && stamp !== null && (await canConfirmAbsence(repo, hashes)) && stamp === (await objectStoreStamp(repo, hashes))) missing.set(repo, { stamp, checkedAt });
  return found;
}

async function objectStoreStamp(repo: string, hashes: readonly string[]): Promise<string | null> {
  if (repo.split(/[\\/]/u).includes("..")) return null;
  const dir = join(repo, ".git");
  const objectDirs = new Set(hashes.map((hash) => `objects/${hash.slice(0, 2)}`));
  const paths = ["", "commondir", "reftable", "objects/info/alternates", ...REPOSITORY_PATHS, ...objectDirs];
  try {
    const [root, common, table, alternates, ...entries] = await Promise.all(paths.map((path) => lstatOrNull(join(dir, path))));
    if (!root?.isDirectory() || common || table || alternates || entries.some((stat) => stat?.isSymbolicLink())) return null;
    return JSON.stringify([hashes, entries.map((stat) => stat && [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size])]);
  } catch (error) {
    if (errorCode(error)) return null;
    throw error;
  }
}

async function canConfirmAbsence(repo: string, hashes: readonly string[]): Promise<boolean> {
  const objects = join(repo, ".git", "objects");
  const prefixes = groupBy(hashes, (hash) => hash.slice(0, 2));
  try {
    const matches = await Promise.all(
      [...prefixes].map(async ([prefix, candidates]) => {
        const files = await listDir(join(objects, prefix));
        return files.some(({ name }) => candidates.some((hash) => name.startsWith(hash.slice(2))));
      }),
    );
    if (matches.some(Boolean)) return false;
    const packs = await listDir(join(objects, "pack"));
    await Promise.all(packs.map(({ name }) => access(join(objects, "pack", name), constants.R_OK)));
    return true;
  } catch (error) {
    if (errorCode(error)) return false;
    throw error;
  }
}
