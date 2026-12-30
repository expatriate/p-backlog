import { dirname, join } from "node:path";
import type { BacklogChange } from "../core/api/contract";
import { JOURNAL_FILE } from "../core/store/journal";
import type { ChangeFeed } from "./change-feed";
import type { OwnWrite, Revisions } from "./revisions";
import type { SnapshotCache } from "./snapshot-cache";

type DerivedCaches = { forgetAll: () => void; forgetChanged: (paths: readonly string[]) => readonly string[] | undefined };

type RevisionListener = (event: "ready" | "change", revision: BacklogChange) => void;

export type ChangeHub = {
  forgetAll: () => void;
  ownWrite: <T>(write: Promise<T>, writtenBy: (result: T) => readonly OwnWrite[]) => Promise<T>;
  onRevision: (listener: RevisionListener) => () => void;
};

type ChangeHubOptions = { revisions: Revisions; snapshots: SnapshotCache; derived: DerivedCaches; changes: ChangeFeed };

export function createChangeHub({ revisions, snapshots, derived, changes }: ChangeHubOptions): ChangeHub {
  const listeners = new Set<RevisionListener>();
  const forgetAll = () => {
    snapshots.forget();
    derived.forgetAll();
  };
  changes.subscribe(async (paths) => {
    if ((await revisions.settle(paths)) === "foreign") snapshots.forget(paths);
    const projectIds = derived.forgetChanged(paths);
    const revision = revisions.current();
    const change = projectIds ? { ...revision, projectIds } : revision;
    for (const listener of listeners) listener("change", change);
  });
  const recordOwnWrites = async (writes: readonly OwnWrite[]): Promise<void> => {
    if (writes.length === 0) return snapshots.forget();
    await revisions.recordOwnWrites(writes, [...new Set(writes.map((write) => join(dirname(write.path), JOURNAL_FILE)))]);
    const paths = writes.map((write) => write.path);
    snapshots.forget(paths);
    derived.forgetChanged(paths);
  };
  return {
    forgetAll,
    ownWrite: async (write, writtenBy) => {
      const result = await write.catch((error: unknown) => {
        forgetAll();
        throw error;
      });
      await recordOwnWrites(writtenBy(result));
      return result;
    },
    onRevision: (listener) => {
      listeners.add(listener);
      listener("ready", revisions.current());
      return () => listeners.delete(listener);
    },
  };
}
