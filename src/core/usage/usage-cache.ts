import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { transcriptStateSchema, usageBucketSchema, type UsageBucket } from "../stats/cost/usage-state";
import { readJsonFile } from "../store/json-file";
import { writeFileAtomic } from "../store/atomic-write";
import type { PathErrorHandler } from "../errors";

const USAGE_CACHE_FILE = ".usage-cache.json";

export const USAGE_CACHE_VERSION = 10;
const RETAIN_HISTORY_FROM_VERSION = 1;

const bucketsSchema = z.array(usageBucketSchema);

const worktreeTenureSchema = z.object({ main: z.string(), since: z.number() });

const SINCE_EVER = 0;

const worktreeTenuresSchema = z.union([z.array(worktreeTenureSchema), z.string().transform((main) => [{ main, since: SINCE_EVER }])]);

const worktreeReposSchema = z.record(z.string(), worktreeTenuresSchema);

const usageCacheEntrySchema = z.object({
  size: z.number(),
  mtimeMs: z.number().optional(),
  offset: z.number(),
  fingerprint: z.string(),
  state: transcriptStateSchema,
  buckets: bucketsSchema,
});

const usageCacheSchema = z.object({
  version: z.literal(USAGE_CACHE_VERSION),
  files: z.record(z.string(), usageCacheEntrySchema),
  carried: z.record(z.string(), bucketsSchema).default({}),
  worktreeRepos: worktreeReposSchema.default({}),
});

const salvagedEntrySchema = z.object({ buckets: bucketsSchema }).transform((entry) => entry.buckets);

const salvagedCacheSchema = z
  .object({
    version: z.number().catch(0),
    files: z.record(z.string(), salvagedEntrySchema.nullable().catch(null)).catch({}),
    carried: z.record(z.string(), bucketsSchema.nullable().catch(null)).catch({}),
    worktreeRepos: worktreeReposSchema.catch({}),
  })
  .transform(({ version, files, carried, worktreeRepos }): UsageCache => {
    if (version < RETAIN_HISTORY_FROM_VERSION) return { ...emptyUsageCache(), worktreeRepos };
    const salvaged = [...Object.entries(files), ...Object.entries(carried)].flatMap(([path, buckets]) => (buckets === null ? [] : [[path, buckets] as const]));
    return { ...emptyUsageCache(), carried: Object.fromEntries(salvaged), worktreeRepos };
  });

const storedCacheSchema = z.union([usageCacheSchema, salvagedCacheSchema]);

export type UsageCacheEntry = z.infer<typeof usageCacheEntrySchema>;
export type UsageCache = z.infer<typeof usageCacheSchema>;

export function emptyUsageCache(): UsageCache {
  return { version: USAGE_CACHE_VERSION, files: {}, carried: {}, worktreeRepos: {} };
}

function reportedBucketGroups(cache: UsageCache): UsageBucket[][] {
  const active = Object.entries(cache.files).flatMap(([path, entry]) => (Object.hasOwn(cache.carried, path) ? [] : [entry.buckets]));
  return [...active, ...Object.values(cache.carried)];
}

export function usageBucketsOf(cache: UsageCache): UsageBucket[] {
  const buckets = reportedBucketGroups(cache).flat();
  const parentPrefixes = new Map<string, Set<string>>();
  for (const { history } of buckets) {
    const parent = history?.forkedFrom;
    if (parent && !parentPrefixes.has(parent)) parentPrefixes.set(parent, new Set());
  }
  if (!parentPrefixes.size) return buckets;
  for (const { history } of buckets) {
    if (history) parentPrefixes.get(history.id)?.add(history.prefix);
  }
  return buckets.filter(({ history }) => {
    if (!history?.forkedFrom) return true;
    const seen = parentPrefixes.get(history.forkedFrom);
    if (seen?.has(history.prefix)) return false;
    seen?.add(history.prefix);
    return true;
  });
}

export async function readUsageCache(root: string): Promise<UsageCache> {
  return (await readJsonFile(join(root, USAGE_CACHE_FILE), storedCacheSchema)) ?? emptyUsageCache();
}

export async function writeUsageCache(root: string, cache: UsageCache, onErrorAfterPublish: PathErrorHandler): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFileAtomic(join(root, USAGE_CACHE_FILE), JSON.stringify(cache), { onErrorAfterPublish });
}
