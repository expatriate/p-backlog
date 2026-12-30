import { basename, dirname, join } from "node:path";
import type { Revision } from "../core/api/contract";
import { errorText } from "../core/errors";
import { tasksClosedInWeb } from "../core/journal/closed-in-web";
import type { ProjectJournal } from "../core/journal/events";
import type { Project } from "../core/model/types";
import type { BacklogIndex } from "../core/model/graph";
import { JOURNAL_FILE } from "../core/store/journal";
import { indexOfLoaded, isTaskFileName, loadBacklog, type LoadedBacklog, type BacklogCache } from "../core/store/load";
import type { JournalSources } from "./journal-sources";
import type { LocalizedWarn } from "./messages";
import type { Revisions } from "./revisions";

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
