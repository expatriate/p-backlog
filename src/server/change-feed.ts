import { setMaxListeners } from "node:events";
import { join, relative, sep } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { errorText } from "../core/errors";
import { listDir } from "../core/store/fs-utils";
import type { LocalizedWarn } from "./messages";

export type ChangeListener = (paths: readonly string[]) => void | Promise<void>;

export type ChangeFeed = {
  subscribe: (listener: ChangeListener) => () => void;
  closed: AbortSignal;
  close: () => Promise<void>;
};

export type Debouncer = { schedule: () => void; cancel: () => void };

export const CHANGE_DEBOUNCE_MS = 100;

const MAX_DEBOUNCE_INTERVALS = 5;

export function createDebouncer(delayMs: number, run: () => void): Debouncer {
  let timer: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  const cancel = () => {
    clearTimeout(timer);
    clearTimeout(deadline);
    deadline = undefined;
  };
  const flush = () => {
    cancel();
    run();
  };
  return {
    schedule: () => {
      deadline ??= setTimeout(flush, delayMs * MAX_DEBOUNCE_INTERVALS);
      clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    cancel,
  };
}

export function isHiddenPath(root: string, path: string): boolean {
  return relative(root, path)
    .split(sep)
    .some((segment) => segment.startsWith("."));
}

async function watchDirectoriesMissedAtStart(watcher: FSWatcher, root: string): Promise<void> {
  const directories = (await listDir(root)).filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
  const watched = watcher.getWatched();
  const missed = directories.filter((path) => !isHiddenPath(root, path) && !(path in watched));
  if (missed.length > 0 && !watcher.closed) watcher.add(missed);
}

export type ChangeFeedOptions = { root: string; debounceMs: number; warn: LocalizedWarn };

export function createChangeFeed({ root, debounceMs, warn }: ChangeFeedOptions): ChangeFeed {
  const listeners = new Set<ChangeListener>();
  const closing = new AbortController();
  // Every open SSE client listens for closing; Node 22 warns about a leak past 10 listeners on one AbortSignal.
  setMaxListeners(0, closing.signal);
  const changedPaths = new Set<string>();
  const debouncer = createDebouncer(debounceMs, () => {
    const paths = [...changedPaths];
    changedPaths.clear();
    for (const listener of listeners) void listener(paths);
  });

  const reportChange = (path: string) => {
    changedPaths.add(path);
    debouncer.schedule();
  };

  const watcher = watch(root, { ignoreInitial: true, ignored: (path) => isHiddenPath(root, path) });
  watcher.on("all", (_event, path) => reportChange(path));
  const warnWatcherError = (error: unknown) => {
    void warn((messages) => messages.watcherError(root, errorText(error)));
  };
  // chokidar reads a directory before watching it, so whatever appears in between is neither listed nor reported; the root path makes the hub reload everything
  watcher.on("ready", () => {
    void watchDirectoriesMissedAtStart(watcher, root)
      .catch(warnWatcherError)
      .finally(() => {
        if (!watcher.closed) reportChange(root);
      });
  });
  watcher.on("error", warnWatcherError);

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    closed: closing.signal,
    close: async () => {
      debouncer.cancel();
      listeners.clear();
      closing.abort();
      await watcher.close();
    },
  };
}
