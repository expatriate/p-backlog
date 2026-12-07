import { dirname, join, normalize, resolve } from "node:path";
import { z } from "zod";
import { gitEnvironmentOptions, type GitRunner } from "../git/run";
import { remembered } from "../remembered";
import { contentVersion, lstatOrNull } from "../store/fs-utils";
import { readJsonFile } from "../store/json-file";
import { updateJsonUnderLock } from "../store/json-under-lock";
import type { LandingCache, LandingState } from "./landed-content";

const CACHE_FILE = ".check-landing-cache.json";
const MAX_ENTRIES = 512;
const CACHE_LOCK_WAIT_MS = 50;
const pendingKeys = z.object({ version: z.literal(1), keys: z.array(z.string()) });

export function createCheckLandingCache(root: string) {
  const path = join(root, CACHE_FILE);
  const added = new Set<string>();
  const comparisons = new Map<string, Promise<LandingState>>();
  let cacheRead: Promise<Set<string>> | undefined;
  const read = () =>
    (cacheRead ??= readJsonFile(path, pendingKeys)
      .then((value) => new Set(value?.keys))
      .catch(() => new Set<string>()));

  const compare: LandingCache = async (view, changed, compute) => {
    const first = await comparisonSnapshot(view, changed);
    if (first === null) return compute();
    return remembered(comparisons, first.key, async () => {
      if ((await read()).has(first.key)) return "pending";
      const state = await compute();
      const last = state === "pending" ? await comparisonSnapshot(view, changed) : null;
      if (last?.key === first.key && last.stamp === first.stamp) added.add(first.key);
      else comparisons.delete(first.key);
      return state;
    });
  };

  const save = async (): Promise<void> => {
    if (added.size === 0) return;
    await updateJsonUnderLock<z.output<typeof pendingKeys>>(path, pendingKeys, { version: 1, keys: [] }, ({ keys }) => ({ version: 1, keys: [...new Set([...keys, ...added])].slice(-MAX_ENTRIES) }), {
      waitLimitMs: CACHE_LOCK_WAIT_MS,
      onErrorAfterPublish: ignoreCacheError,
    }).catch(ignoreCacheError);
  };

  return { compare, save };
}

type ComparisonSnapshot = { key: string; stamp: string };
type RepoInputs = { version: string; root: string; gitPaths: string[] };

async function comparisonSnapshot({ repo, git, head, tip, base }: Parameters<LandingCache>[0], changed: Parameters<LandingCache>[1]): Promise<ComparisonSnapshot | null> {
  const inputs = await readRepoInputs(git, repo);
  if (inputs === null) return null;
  const paths = changed.map(({ path }) => path);
  const stamp = await inputFileStamp(inputs, paths);
  if (stamp === null) return null;
  const attributes = await git(repo, ["check-attr", "-z", "--stdin", "--all"], paths.map((name) => name + "\0").join(""));
  if (attributes === null) return null;
  return { stamp, key: contentVersion(JSON.stringify([repo, inputs.version, head, tip, base, changed, attributes])) };
}

async function inputFileStamp({ root, gitPaths }: RepoInputs, paths: readonly string[]): Promise<string | null> {
  const directories = new Set([root]);
  for (const path of paths) {
    for (let dir = dirname(join(root, path)); !directories.has(dir); dir = dirname(dir)) directories.add(dir);
  }
  const watched = new Set([...gitPaths, ...gitPaths.map(dirname), ...directories, ...[...directories].map((dir) => join(dir, ".gitattributes"))]);
  const stats = await Promise.all([...watched].map((file) => lstatOrNull(file).catch(ignoreCacheError)));
  return stats.includes(undefined) ? null : JSON.stringify(stats.map((stat) => [stat?.ino, stat?.ctimeMs]));
}

async function readRepoInputs(git: GitRunner, repo: string): Promise<RepoInputs | null> {
  const [historyFiles, replacements, config, version, variables] = await Promise.all([
    git(repo, [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-path",
      "shallow",
      "--git-path",
      "info/grafts",
      "--git-path",
      "info/attributes",
      "--git-path",
      "config",
      "--git-path",
      "refs/replace",
      "--git-path",
      "packed-refs",
    ]),
    git(repo, ["for-each-ref", "--format=%(objectname)", "refs/replace"]),
    git(repo, ["config", "--show-origin", "--null", "--list"]),
    git(repo, ["version"]),
    git(repo, ["var", "-l"]),
  ]);
  if (historyFiles === null || replacements !== "" || config === null || version === null || variables === null) return null;
  const [root, shallow, grafts, ...files] = historyFiles.trimEnd().split("\n");
  if (root === undefined || shallow === undefined || grafts === undefined || files.length !== 4) return null;
  const flags = await Promise.all([shallow, grafts].map((file) => lstatOrNull(file).catch(ignoreCacheError)));
  if (!flags.every((stat) => stat === null)) return null;
  const externalAttributes = variables.split("\n").flatMap((line) => /^(?:GIT_ATTR_SYSTEM|GIT_ATTR_GLOBAL)=(.+)$/u.exec(line)?.slice(1) ?? []);
  const configs = config.split("\0").flatMap((line, index) => (index % 2 === 0 && line.startsWith("file:") ? [line.slice("file:".length)] : []));
  return {
    root: normalize(root),
    gitPaths: [shallow, grafts, ...files, ...[...configs, ...externalAttributes].map((file) => resolve(repo, file))],
    version: contentVersion(JSON.stringify([config, version, externalAttributes, gitEnvironmentOptions()])),
  };
}

function ignoreCacheError(): void {}
