import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { coreMessages } from "../core/messages";
import { isClosed, openBlockers } from "../core/model/graph";
import { compareIds } from "../core/model/ids";
import { activeProjects } from "../core/model/project-scope";
import { filterTasks, OPEN_STATUSES } from "../core/model/query";
import { PRIORITIES, type Project, type Task } from "../core/model/types";
import { browserOrigin, DEFAULT_PORT } from "../core/server-address";
import { contentVersion } from "../core/store/fs-utils";
import { indexOfLoaded, loadBacklog, type BacklogCache } from "../core/store/load";
import { expandHome } from "../core/store/paths";
import { localeLanguage, readLanguageOrLocale } from "../core/store/settings";
import { en } from "./messages.en";
import { ru } from "./messages.ru";

const PAGE_SIZE = 100;
const LIMITS = {
  filterOptions: 100,
  optionLabel: 128,
  body: 512 * 1024,
  workspaceName: 128,
  projectPath: 4096,
  reason: 256,
  title: 512,
  labels: 16,
  label: 64,
  url: 2048,
};
const TONES = { backlog: "open", "in-progress": "active", blocked: "blocked", done: "done", cancelled: "closed" } as const;

type Settings = { backlogDir?: string; port?: number };
type RequestContext = { signal: AbortSignal };
type ListParams = { query: string; filters: Record<string, string>; cursor?: string };
type SettingsApi = { get: () => Promise<Settings> };
export type TaskSource = ReturnType<typeof taskSource>;
type Orca = {
  settings: SettingsApi;
  tasks: { registerSource: (id: string, handlers: TaskSource) => void };
};

function clip(text: string, limit: number) {
  return text.length > limit ? text.slice(0, limit - 1).replace(/\p{Surrogate}$/u, "") + "…" : text;
}

async function snapshot(root: string, cache: BacklogCache) {
  const [loaded, language] = await Promise.all([
    loadBacklog(root, cache),
    readLanguageOrLocale(root, {}, (error) => {
      throw error;
    }),
  ]);
  const messages = language === "ru" ? ru : en;
  const index = indexOfLoaded(loaded);
  if (index.byId.size !== loaded.tasks.length) throw new Error(messages.duplicate);
  const projects = new Map(activeProjects(loaded.projects).map((project) => [project.id, project]));
  const canFilterByProject = projects.size < LIMITS.filterOptions;
  return { root, projects, canFilterByProject, tasks: loaded.tasks, index, messages, core: coreMessages(language), incomplete: loaded.errors.length > 0 };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>> & { home: string; origin: string };

function directoryReader(root: string) {
  let previous: BacklogCache["previous"] = new Map();
  let pending: ReturnType<typeof snapshot> | undefined;
  async function refresh() {
    const cache: BacklogCache = { previous, next: new Map(), revalidateFiles: true };
    try {
      const result = await snapshot(root, cache);
      previous = cache.next;
      return result;
    } finally {
      pending = undefined;
    }
  }
  return { root, read: () => (pending ??= refresh()) };
}

function startFor(task: Task, project: Project, { messages, index, root, home }: Snapshot) {
  if (isClosed(task.status)) return { startBlockedReason: messages.closed };
  if (task.type === "epic") return { startBlockedReason: messages.epic };
  const blockers = openBlockers(task, index);
  if (blockers.length) return { startBlockedReason: clip(messages.blockers(blockers.map(({ id }) => id).join(", ")), LIMITS.reason) };
  if (task.status === "blocked") return { startBlockedReason: messages.blocked };
  const [repo] = project.repos;
  const projectPath = repo && expandHome(repo, home);
  if (project.repos.length !== 1 || !projectPath || !isAbsolute(projectPath) || projectPath.length > LIMITS.projectPath) return { startBlockedReason: messages.repo };
  return { start: { projectPath, workspaceName: clip(`${task.id} · ${task.title}`, LIMITS.workspaceName), agentPrompt: messages.prompt(task.id, JSON.stringify(root)) } };
}

function itemIdOf(task: Task) {
  return `${task.id}:${contentVersion(task.path)}`;
}

function itemOf(task: Task, data: Snapshot) {
  const project = data.projects.get(task.projectId);
  if (!project) throw new Error(data.messages.unavailable);
  const action = startFor(task, project, data);
  const url = `${data.origin}/p/${encodeURIComponent(task.projectId)}/t/${encodeURIComponent(task.id)}`;
  return {
    id: itemIdOf(task),
    title: clip(`${task.id} · ${task.title}`, LIMITS.title),
    status: { label: data.core.statusLabel(task.status), tone: TONES[task.status] },
    priority: data.core.priorityLabel(task.priority),
    labels: [project.name, data.core.typeLabel(task.type), ...task.tags].slice(0, LIMITS.labels).map((label) => clip(label, LIMITS.label)),
    ...(url.length <= LIMITS.url ? { url } : {}),
    ...action,
  };
}

function filtersOf({ messages, core, projects, canFilterByProject }: Snapshot) {
  const all = { value: "", label: messages.all };
  const filters = [
    { id: "status", label: messages.status, options: [all, ...OPEN_STATUSES.map((value) => ({ value, label: core.statusLabel(value) }))] },
    { id: "priority", label: messages.priority, options: [all, ...PRIORITIES.toReversed().map((value) => ({ value, label: core.priorityLabel(value) }))] },
  ];
  if (canFilterByProject) {
    const options = [...projects.values()].map(({ id, name }) => ({ value: id, label: clip(name, LIMITS.optionLabel) }));
    filters.unshift({ id: "project", label: messages.project, options: [all, ...options] });
  }
  return filters;
}

type Position = Pick<Task, "priority" | "id">;

function comparePositions(a: Position, b: Position) {
  return PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || compareIds(a.id, b.id);
}

function remainingTasks(tasks: Task[], cursor: string | undefined, data: Snapshot) {
  if (!cursor) return tasks;
  const [scope, value, id] = cursor.split(":");
  const priority = PRIORITIES.find((candidate) => candidate === value);
  if (!id || !priority || scope !== contentVersion(data.root)) throw new Error(data.messages.unavailable);
  const position = { priority, id };
  return tasks.filter((task) => task.id !== id && comparePositions(task, position) > 0);
}

function list(data: Snapshot, { query, filters, cursor }: ListParams) {
  const { projects, index, messages } = data;
  const active = data.tasks.filter((task) => projects.has(task.projectId));
  const status = OPEN_STATUSES.find((value) => value === filters.status);
  const priority = PRIORITIES.find((value) => value === filters.priority);
  const projectId = data.canFilterByProject ? projects.get(filters.project ?? "")?.id : undefined;
  const matching = filterTasks(active, { query: query || undefined, projectId, statuses: status ? [status] : OPEN_STATUSES, priorities: priority ? [priority] : undefined }, index);
  const tasks = remainingTasks(matching, cursor, data).sort(comparePositions);
  const page = tasks.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map((task) => itemOf(task, data)),
    filters: filtersOf(data),
    ...(last && tasks.length > PAGE_SIZE ? { nextCursor: `${contentVersion(data.root)}:${last.priority}:${last.id}` } : {}),
    ...(data.incomplete ? { notice: messages.incomplete } : {}),
  };
}

function get(data: Snapshot, { itemId }: { itemId: string }) {
  const task = data.index.byId.get(itemId.split(":", 1)[0] ?? "");
  if (!task || itemIdOf(task) !== itemId) throw new Error(data.messages.unavailable);
  return { item: itemOf(task, data), bodyMarkdown: clip(task.body, LIMITS.body) };
}

function taskSource(settings: SettingsApi) {
  const home = homedir();
  let directory: ReturnType<typeof directoryReader> | undefined;
  async function read({ signal }: RequestContext) {
    const { backlogDir, port } = await settings.get();
    signal.throwIfAborted();
    const root = expandHome(backlogDir || "~/backlog", home);
    if (!isAbsolute(root)) throw new Error(localeLanguage({}) === "ru" ? ru.invalidRoot : en.invalidRoot);
    if (directory?.root !== root) directory = directoryReader(root);
    const data = await directory.read();
    signal.throwIfAborted();
    return { ...data, home, origin: browserOrigin(port ?? DEFAULT_PORT) };
  }
  return {
    list: async (params: ListParams, context: RequestContext) => list(await read(context), params),
    get: async (params: { itemId: string }, context: RequestContext) => get(await read(context), params),
  };
}

export default function activate(orca: Orca) {
  orca.tasks.registerSource("backlog", taskSource(orca.settings));
}
