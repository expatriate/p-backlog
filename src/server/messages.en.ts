import type { ServerMessages } from "./messages.ru";

export const serverEn: ServerMessages = {
  taskNotFound: (id) => `Task ${id} not found`,
  taskChangedOnDisk: "The task changed on disk",
  projectNotFound: (id) => `Project ${id} not found`,
  projectFileUnparsed: (path, problems) => `Project not loaded: ${path} could not be parsed (${problems})`,
  confirmMismatch: "Confirmation does not match the project id",
  bodyNotParsed: "Request body could not be parsed: JSON expected",
  bodyTooLarge: (mebibytes) => `Request body is larger than ${mebibytes} MiB`,
  batchSkipped: {
    changed: (id) => `${id} changed on disk`,
    "not-found": (id) => `${id} not found`,
    "already-closed": (id) => `${id} is already closed`,
    invalid: (id) => `${id}: the action doesn't apply to it`,
    busy: (id) => `${id} is busy in another process`,
  },
  batchFailed: (id, detail) => `${id} was not written: ${detail}`,
  unknownRoute: (path) => `Unknown API route: ${path}`,
  hostRejected: (host) => `Requests from host ${host} are not accepted`,
  jsonContentTypeExpected: "Content-Type: application/json is expected",

  serverStarted: (origin, root) => `p-backlog: ${origin}\nBacklog directory: ${root}`,

  closedEpics: (ids) => `Closed completed epics: ${ids}`,
  reopenedEpics: (ids) => `Reopened epics that got an open task again: ${ids}`,
  epicsBlockedByFiles: (paths) => `Epics will not close until these files are fixed: ${paths}`,
  deletedClosedTasks: (ids) => `Deleted closed tasks: ${ids}`,
  conflictedDuringSweep: (ids) => `Tasks changed during the sweep, will retry next time: ${ids}`,
  invalidAfterSweep: (detail) => `Could not update tasks, fix the files: ${detail}`,

  languageUnreadable: (detail) => `Could not read the language setting, messages follow the system language: ${detail}`,
  transcriptsScanFailed: (detail) => `Could not read Claude Code transcripts: ${detail}`,
  watcherError: (root, detail) => `Watcher for directory ${root}: ${detail}`,

  listenFailed: (reason) => `p-backlog failed to start: ${reason}`,
  portBusy: (port) => `port ${port} is already in use`,

  statsWarmupFailed: (path, detail) => `Could not prepare report ${path}: ${detail}`,
  codeCacheReadFailed: (detail) => `Could not read the git cache: ${detail}`,
  codeCacheWriteFailed: (detail) => `Could not save the git cache: ${detail}`,
  projectsListenerFailed: (detail) => `Could not pass the new project list to the caches, stale entries stay until the next load: ${detail}`,
  journalReadFailed: (path, detail) => `Could not read the journal ${path}, "Closed by agent" will also list this project's tasks closed in the web: ${detail}`,
};
