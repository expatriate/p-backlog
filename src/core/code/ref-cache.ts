import { join } from "node:path";
import { errorCode } from "../errors";
import { commitHashOf, type GitRunner } from "../git/run";
import { BYTES_PER_MEBIBYTE } from "../numbers";
import { lstatOrNull, readTextOrNull } from "../store/fs-utils";
import { MAIN_REFS, readRefs, type RepoRefs } from "./git-code";

const MAX_REF_BYTES = 4096;
const SYMBOLIC_REF = /^ref: (refs\/(?:heads|remotes)\/[\w./-]+)$/u;
const REF_PATHS = ["HEAD", ...MAIN_REFS.flatMap((name) => [name, `refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`])];

type RefSnapshot = { stamp: string; shallow: string; head: string; main: string };
type CachedRefs = { stamp: string; refs: RepoRefs };

export function cachedRefReader(git: GitRunner) {
  const cached = new Map<string, CachedRefs>();
  const read = async (repo: string): Promise<RepoRefs> => {
    const current = await refSnapshot(repo);
    const previous = cached.get(repo);
    if (previous && previous.stamp === current?.stamp) return previous.refs;
    cached.delete(repo);
    const refs = await readRefs(git, repo, current?.shallow);
    if (current && current.head === refs.head && current.main === refs.main) cached.set(repo, { stamp: current.stamp, refs });
    return refs;
  };
  const retain = (repos: ReadonlySet<string>) => {
    for (const repo of cached.keys()) if (!repos.has(repo)) cached.delete(repo);
  };
  return { read, retain };
}

async function refSnapshot(repo: string): Promise<RefSnapshot | null> {
  if (repo.split(/[\\/]/u).includes("..")) return null;
  const dir = join(repo, ".git");
  try {
    if (!(await lstatOrNull(dir))?.isDirectory()) return null;
    const [packed, config, common, table, refs, objects] = await Promise.all(["packed-refs", "config", "commondir", "reftable", "refs", "objects"].map((name) => lstatOrNull(join(dir, name))));
    if (common || table || !refs?.isDirectory() || !objects?.isDirectory() || !config?.isFile()) return null;
    if (packed && (!packed.isFile() || packed.size > BYTES_PER_MEBIBYTE)) return null;
    const names = packed ? await packedRefs(dir) : new Map<string, string>();
    const [head, ...branches] = await Promise.all(REF_PATHS.map((name) => refValue(dir, name, names)));
    if (!head || branches.includes(null)) return null;
    const main = branches.find(Boolean) || head;
    const objectState = await objectStamp(dir, new Set([head, main]));
    if (objectState === null) return null;
    const shallow = (await readTextOrNull(join(dir, "shallow"))) ?? "";
    const stamp = JSON.stringify([config.ino, config.ctimeMs, head, branches, objectState, shallow]);
    return { stamp, head, main, shallow };
  } catch (error) {
    if (errorCode(error)) return null;
    throw error;
  }
}

async function objectStamp(dir: string, hashes: ReadonlySet<string>) {
  const paths = ["info/alternates", "pack", ...Array.from(hashes, (hash) => join(hash.slice(0, 2), hash.slice(2)))];
  const [alternates, ...objects] = await Promise.all(paths.map((path) => lstatOrNull(join(dir, "objects", path))));
  if (alternates) return null;
  return objects.map((stat) => [stat?.ino, stat?.ctimeMs, stat?.size]);
}

async function packedRefs(dir: string): Promise<Map<string, string>> {
  const text = await readTextOrNull(join(dir, "packed-refs"));
  const names = new Map<string, string>();
  for (const line of text?.split("\n") ?? []) {
    const [hash, name] = line.split(" ");
    if (name && hash) names.set(name, hash);
  }
  return names;
}

async function refValue(dir: string, name: string, packed: ReadonlyMap<string, string>): Promise<string | null> {
  const value = await refText(dir, name);
  if (value === null) return null;
  const target = SYMBOLIC_REF.exec(value)?.[1];
  if (target?.includes("..")) return null;
  const direct = target ? await refText(dir, target) : value;
  const hash = direct === "" ? packed.get(target ?? name) : direct;
  return hash === undefined ? "" : commitHashOf(hash);
}

async function refText(dir: string, name: string): Promise<string | null> {
  const path = join(dir, name);
  const stat = await lstatOrNull(path);
  if (stat === null || stat.isDirectory()) return "";
  if (!stat.isFile() || stat.size > MAX_REF_BYTES) return null;
  return (await readTextOrNull(path))?.trim() || null;
}
