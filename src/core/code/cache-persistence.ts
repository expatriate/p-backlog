import { emptyCodeCache, type CodeCacheErrorKind, type CodeCacheSnapshot, type CodeCacheStore } from "./code-cache";
import { fillMissing, snapshotOf, type CodeMemory } from "./code-memory";

export type CachePersistence = { restore: () => Promise<void>; persist: () => Promise<void> };

export function cachePersistence(memory: CodeMemory, store: CodeCacheStore | undefined, onError: (kind: CodeCacheErrorKind, error: unknown) => void): CachePersistence {
  let stored: CodeCacheSnapshot | null = null;
  let restored: Promise<void> | null = null;
  let writing: Promise<void> = Promise.resolve();
  return {
    restore: () => {
      restored ??= readSnapshot(store, onError).then((snapshot) => {
        fillMissing(memory, snapshot);
        stored = snapshotOf(memory);
      });
      return restored;
    },
    persist: () => {
      if (store === undefined) return writing;
      if (stored && unchanged(memory, stored)) return writing;
      const snapshot = snapshotOf(memory);
      stored = snapshot;
      writing = writing.then(async () => {
        try {
          await store.write(snapshot);
        } catch (error) {
          if (stored === snapshot) stored = null;
          onError("write", error);
        }
      });
      return writing;
    },
  };
}

async function readSnapshot(store: CodeCacheStore | undefined, onError: (kind: CodeCacheErrorKind, error: unknown) => void): Promise<CodeCacheSnapshot> {
  try {
    return (await store?.read()) ?? emptyCodeCache();
  } catch (error) {
    onError("read", error);
    return emptyCodeCache();
  }
}

function unchanged(memory: CodeMemory, stored: CodeCacheSnapshot): boolean {
  return sameEntries(memory.repos, stored.repos) && sameEntries(memory.fixes, stored.fixes) && sameEntries(memory.checkedAt, stored.checkedAt) && sameEntries(memory.changes, stored.changes);
}

function sameEntries<T>(entries: ReadonlyMap<string, T>, stored: Record<string, T>): boolean {
  if (entries.size !== Object.keys(stored).length) return false;
  for (const [key, value] of entries) if (stored[key] !== value) return false;
  return true;
}
