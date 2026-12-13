import { basename, dirname, join } from "node:path";
import type { BacklogChange, Revision } from "../core/api/contract";
import { errorText } from "../core/errors";
import { tasksClosedInWeb } from "../core/journal/closed-in-web";
import type { ProjectJournal } from "../core/journal/events";
import type { Project } from "../core/model/types";
import type { BacklogIndex } from "../core/model/graph";
import { JOURNAL_FILE } from "../core/store/journal";
import { indexOfLoaded, isTaskFileName, loadBacklog, type LoadedBacklog, type BacklogCache } from "../core/store/load";
import type { ChangeFeed } from "./change-feed";
import type { JournalSources } from "./journal-sources";
import type { LocalizedWarn } from "./messages";
import type { OwnWrite, Revisions } from "./revisions";

export type IndexedBacklog = LoadedBacklog & { index: BacklogIndex; closedInWeb: string[]; revision: Revision };

type ProjectsListener = (projects: readonly Project[]) => void;

export type SnapshotCache = { read: () => Promise<IndexedBacklog>; forget: (paths?: readonly string[]) => void; onProjects: (listener: ProjectsListener) => void };

type SnapshotCacheOptions = { root: string; revisions: Revisions; journalSources: JournalSources; warn: LocalizedWarn };

export function createSnapshotCache({ root, revisions, journalSources, warn }: SnapshotCacheOptions): SnapshotCache {
  let snapshot: Promise<IndexedBacklog> | null = null;
  let previous: BacklogCache["next"] = new Map();
  let loadsStarted = 0;
  const projectsListeners: ProjectsListener[] = [];
  const announceProjects = (projects: readonly Project[]) => {
    for (const listener of projectsListeners) {
      try {
        listener(projects);
      } catch (error) {
        void warn((messages) => messages.projectsListenerFailed(errorText(error)));
      }
    }
  };
  return {
    read: () => {
      if (snapshot !== null) return snapshot;
      loadsStarted += 1;
      const load = loadsStarted;
      const cache: BacklogCache = { previous, next: new Map() };
      const loading = loadSnapshot({ root, revisions, journalSources, warn }, cache).then((loaded) => {
        if (load === loadsStarted) {
          if (snapshot === loading) previous = cache.next;
          announceProjects(loaded.projects);
        }
        return loaded;
      });
      snapshot = loading;
      loading.catch(() => {
        if (snapshot === loading) snapshot = null;
      });
      return loading;
    },
    forget: (paths) => {
      snapshot = null;
      if (!paths?.length) return previous.clear();
      for (const path of paths) {
        const dir = dirname(path);
        const name = basename(path);
        const projectId = basename(dir);
        const cached = previous.get(projectId);
        if (!cached || dirname(dir) !== root || (!isTaskFileName(name) && name !== JOURNAL_FILE)) return previous.clear();
        cached.files.delete(path);
        previous.set(projectId, { files: cached.files });
      }
    },
    onProjects: (listener) => {
      projectsListeners.push(listener);
    },
  };
}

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

async function loadSnapshot({ root, revisions, journalSources, warn }: SnapshotCacheOptions, cache: BacklogCache): Promise<IndexedBacklog> {
  const revision = revisions.current();
  const loaded = await loadBacklog(root, cache);
  const projectIds = loaded.projects.map((project) => project.id);
  const readableJournal = (projectId: string): Promise<ProjectJournal> =>
    journalSources.journal(projectId).catch(async (error: unknown) => {
      await warn((messages) => messages.journalReadFailed(join(root, projectId, JOURNAL_FILE), errorText(error)));
      return { projectId, events: [], invalidLines: 0 };
    });
  const journals = await Promise.all(projectIds.map(readableJournal));
  return { ...loaded, index: indexOfLoaded(loaded), closedInWeb: tasksClosedInWeb(loaded.tasks, journals), revision };
}
