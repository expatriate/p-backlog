import { join } from "node:path";
import { z } from "zod";
import type { FixChanges } from "./fix-changes";
import type { FixCommit } from "./types";
import { readJsonFile } from "../store/json-file";
import { writeRecomputableFileAtomic } from "../store/atomic-write";
import type { RepoScan } from "./repo-scan";

export const CODE_CACHE_FILE = ".code-cache.json";
const CODE_CACHE_VERSION = 4;

export type CodeCacheSnapshot = { repos: Record<string, RepoScan>; fixes: Record<string, FixCommit>; checkedAt: Record<string, string | null>; changes: Record<string, FixChanges> };

export type CodeCacheErrorKind = "read" | "write";

export type CodeCacheStore = { read: () => Promise<CodeCacheSnapshot>; write: (snapshot: CodeCacheSnapshot) => Promise<void> };

const repoScanSchema: z.ZodType<RepoScan> = z.object({
  head: z.string(),
  shallow: z.string().nullable().default(null),
  main: z.string().nullable(),
  commits: z.array(z.object({ date: z.string(), paths: z.array(z.string()) })),
  units: z.array(z.object({ date: z.string(), lines: z.number() })),
  lines: z.array(z.object({ path: z.string(), lines: z.number() })),
});

const fixCommitSchema = z.object({ date: z.string(), landedAt: z.string().optional(), byAgent: z.boolean(), lines: z.number(), testLines: z.number() });

const changesSchema = z.object({ full: z.string(), lines: z.number(), testLines: z.number(), paths: z.array(z.string()) });

const checkedAtSchema = z.record(z.string(), z.string().nullable()).optional();

const snapshotSchema = z.object({
  version: z.literal([3, CODE_CACHE_VERSION]),
  repos: z.record(z.string(), repoScanSchema),
  fixes: z.record(z.string(), fixCommitSchema),
  changes: z
    .record(z.string(), changesSchema.optional().catch(undefined))
    .catch({})
    .transform((entries) => Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, FixChanges] => entry[1] !== undefined))),
  checkedAt: checkedAtSchema,
});

export function emptyCodeCache(): CodeCacheSnapshot {
  return { repos: {}, fixes: {}, checkedAt: {}, changes: {} };
}

export function createCodeCacheFile(root: string): CodeCacheStore {
  const path = join(root, CODE_CACHE_FILE);
  return {
    read: async () => {
      const snapshot = await readJsonFile(path, snapshotSchema);
      if (snapshot === null) return emptyCodeCache();
      const { repos, fixes, changes, checkedAt } = snapshot;
      if (snapshot.version !== CODE_CACHE_VERSION) return { repos, changes, fixes: {}, checkedAt: {} };
      return { repos, changes, fixes, checkedAt: checkedAt ?? {} };
    },
    write: (snapshot) => writeRecomputableFileAtomic(path, JSON.stringify({ version: CODE_CACHE_VERSION, ...snapshot })),
  };
}
