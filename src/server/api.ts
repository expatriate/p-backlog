import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { ZodType } from "zod";
import type { Language } from "../core/i18n/language";
import {
  batchRequestSchema,
  projectActiveSchema,
  projectDeleteSchema,
  settingsRequestSchema,
  updateTaskRequestSchema,
  type BatchOutcome,
  type BatchResponse,
  type ConflictResponse,
  type ProjectsResponse,
  type ProjectView,
  type SettingsResponse,
  type TasksResponse,
} from "../core/api/contract";
import { projectGraphHealth, type GraphHealth } from "../core/check/graph-health";
import { countBy } from "../core/collections";
import { isClosed } from "../core/model/graph";
import { warnPathErrors, type PathErrorHandler } from "../core/errors";
import { MINUTE_MS } from "../core/model/dates";
import type { NotLoadedTasks, Project } from "../core/model/types";
import { coreMessages, type CoreMessages } from "../core/messages";
import { parseSchema } from "../core/model/zod-issues";
import { applyBatch, type CoreBatchOutcome } from "../core/store/batch";
import { writeSettings } from "../core/store/settings";
import { deleteProject, setProjectActive } from "../core/store/projects";
import { updateTaskInIndex } from "../core/store/update";
import { writtenTasks, type Invalid } from "../core/store/write-result";
import type { ChangeFeed } from "./change-feed";
import { errorResponse, fileBusyResponse, type Refused } from "./error-response";
import { createJournalSources } from "./journal-sources";
import { serverMessages, type ServerMessages } from "./messages";
import { createTtlCache } from "./ttl-cache";
import { createRevisions } from "./revisions";
import { createChangeHub, type ChangeHub } from "./change-hub";
import { createSnapshotCache, type IndexedBacklog } from "./snapshot-cache";
import { createStatsApi, type GraphHealthOf, type StatsServices } from "./stats-api";

export type ApiOptions = { root: string; readLanguage: () => Promise<Language>; changes: ChangeFeed; now: () => Date; home: string; statsServices: StatsServices };

type CachedGraphHealth = (...args: Parameters<GraphHealthOf>) => Promise<{ health: GraphHealth; expiresAt: number }>;

type ApiDeps = Pick<ApiOptions, "root" | "readLanguage" | "now"> & { backlog: () => Promise<IndexedBacklog>; graphHealth: CachedGraphHealth; changeHub: ChangeHub; onWriteError: PathErrorHandler };

const GRAPH_STATE_TTL_MS = MINUTE_MS;

export function createApi({ root, readLanguage, changes, now, home, statsServices }: ApiOptions): Hono {
  const revisions = createRevisions();
  const journalSources = createJournalSources(root);
  const snapshots = createSnapshotCache({ root, revisions, journalSources, warn: statsServices.warn });
  const graphHealth = rememberedGraphHealth(root, home, now);
  const stats = createStatsApi({
    boot: revisions.current().boot,
    root,
    readLanguage,
    now,
    home,
    services: statsServices,
    backlog: snapshots.read,
    graphHealth: async (snapshot, project) => (await graphHealth(snapshot, project)).health,
    journalSources,
  });
  snapshots.onProjects((projects) => {
    journalSources.retain(projects.map((project) => project.id));
    stats.retain(projects);
  });
  const changeHub = createChangeHub({ revisions, snapshots, derived: stats, changes });
  const onWriteError = warnPathErrors((line) => void statsServices.warn(() => line));
  const deps: ApiDeps = { root, readLanguage, now, backlog: snapshots.read, graphHealth, changeHub, onWriteError };

  const api = new Hono();
  api.get("/projects", (c) => listProjects(c, deps));
  api.get("/tasks", (c) => listTasks(c, deps));
  api.route("/", stats.routes);
  api.get("/settings", async (c) => c.json<SettingsResponse>({ language: await readLanguage() }));
  api.patch("/settings", (c) => updateSettings(c, deps));
  api.patch("/tasks/:id", (c) => updateTask(c, c.req.param("id"), deps));
  api.post("/tasks/batch", (c) => updateTaskBatch(c, deps));
  api.patch("/projects/:id", (c) => setProjectActivity(c, c.req.param("id"), deps));
  api.delete("/projects/:id", (c) => removeProject(c, c.req.param("id"), deps));
  api.get("/events", (c) => revisionEvents(c, changeHub, changes.closed));
  return api;
}

function rememberedGraphHealth(root: string, home: string, now: () => Date): CachedGraphHealth {
  const graphHealths = createTtlCache({ ttlMs: GRAPH_STATE_TTL_MS, now: () => now().getTime() });
  return ({ tasks }, project) => {
    const projectTasks = tasks.filter((task) => task.projectId === project.id);
    const state = JSON.stringify([project.repos, projectTasks.map((task) => task.version)]);
    return graphHealths.get({ slot: project.id, state }, async () => ({ expiresAt: now().getTime() + GRAPH_STATE_TTL_MS, health: await projectGraphHealth(project, projectTasks, home, root) }));
  };
}

async function listProjects(c: Context, { backlog, graphHealth, now }: ApiDeps) {
  const loaded = await backlog();
  const { projects, tasks, errors, revision } = loaded;
  const openByProject = countBy(
    tasks.filter((task) => !isClosed(task.status)),
    (task) => task.projectId,
  );
  const taskErrors = errors.filter((error) => error.fileKind === "task");
  const totalByProject = countBy([...tasks, ...taskErrors], (entry) => entry.projectId);
  const projectView = async (project: Project) => {
    const { health, expiresAt } = await graphHealth(loaded, project);
    const view: ProjectView = {
      ...project,
      codeGraph: health.state,
      openTasks: openByProject.get(project.id) ?? 0,
      taskCount: totalByProject.get(project.id) ?? 0,
    };
    return { view, expiresAt };
  };
  const views = await Promise.all(projects.map(projectView));
  const moment = now().getTime();
  const expiresAt = Math.min(moment + GRAPH_STATE_TTL_MS, ...views.map((project) => project.expiresAt));
  return c.json<ProjectsResponse>({ projects: views.map((project) => project.view), revision, graphExpiresAt: expiresAt });
}

async function listTasks(c: Context, { backlog, readLanguage }: ApiDeps) {
  const [{ tasks, index, closedInWeb, errors, revision }, language] = await Promise.all([backlog(), readLanguage()]);
  const messages = coreMessages(language);
  return c.json<TasksResponse>({
    tasks,
    closedInWeb,
    errors: errors.map(({ path, projectId, fileKind, problems }) => ({ path, projectId, fileKind, message: messages.problems(problems) })),
    notLoadedTasks: [...index.notLoaded].map(([id, fileKind]) => ({ id, fileKind })),
    revision,
  });
}

async function updateSettings(c: Context, { root, readLanguage, onWriteError }: ApiDeps) {
  const body = await readBody(c, settingsRequestSchema, readLanguage);
  if (!body.ok) return body.response;

  await writeSettings(root, body.data, onWriteError);
  return c.json<SettingsResponse>({ language: body.data.language });
}

async function updateTask(c: Context, id: string, { readLanguage, backlog, now, changeHub, onWriteError }: ApiDeps) {
  const body = await readBody(c, updateTaskRequestSchema, readLanguage);
  if (!body.ok) return body.response;

  const { index } = await backlog();
  const update = updateTaskInIndex(index, { id, changes: body.data.changes, expectedVersion: body.data.version, now: now(), via: "web", onError: onWriteError });
  const result = await changeHub.ownWrite(update, (updated) => (updated.ok ? writtenTasks(updated) : []));
  if (result.ok) return c.json(result.task);
  const messages = serverMessages(body.language);
  if (result.reason === "not-found") {
    const unparsedFile = index.notLoaded.get(id);
    return errorResponse(c, 404, unparsedFile === undefined ? messages.taskNotFound(id) : coreMessages(body.language).taskNotLoaded(id, unparsedFile));
  }
  if (result.reason === "conflict") return c.json<ConflictResponse>({ errors: [messages.taskChangedOnDisk], current: result.current }, 409);
  if (result.reason === "busy") return fileBusyResponse(c, body.language, result);
  return invalidResponse(c, result, coreMessages(body.language));
}

async function updateTaskBatch(c: Context, { readLanguage, backlog, now, changeHub, onWriteError }: ApiDeps) {
  const body = await readBody(c, batchRequestSchema, readLanguage);
  if (!body.ok) return body.response;

  const { index } = await backlog();
  const batch = applyBatch(index, { ...body.data, now: now(), onError: onWriteError });
  const outcomes = await changeHub.ownWrite(batch, (applied) => applied.flatMap((outcome) => (outcome.outcome === "done" ? writtenTasks(outcome) : [])));
  const messages = serverMessages(body.language);
  const core = coreMessages(body.language);
  return c.json<BatchResponse>({ results: outcomes.map((outcome) => viewOf(outcome, { messages, core, notLoaded: index.notLoaded })) });
}

async function setProjectActivity(c: Context, id: string, { root, readLanguage, changeHub, onWriteError }: ApiDeps) {
  const body = await readBody(c, projectActiveSchema, readLanguage);
  if (!body.ok) return body.response;

  const result = await setProjectActive(root, id, body.data.active, onWriteError).finally(changeHub.forgetAll);
  if (result.ok) return c.json(result.project);
  if (result.reason === "invalid") return errorResponse(c, 422, coreMessages(body.language).problems(result.problems));
  return errorResponse(c, 404, serverMessages(body.language).projectNotFound(id));
}

async function removeProject(c: Context, id: string, { root, readLanguage, changeHub }: ApiDeps) {
  const body = await readBody(c, projectDeleteSchema, readLanguage);
  if (!body.ok) return body.response;

  const messages = serverMessages(body.language);
  if (body.data.confirm !== id) return errorResponse(c, 422, messages.confirmMismatch);
  const result = await deleteProject(root, id).finally(changeHub.forgetAll);
  return result.ok ? c.json({ deleted: id }) : errorResponse(c, 404, messages.projectNotFound(id));
}

function revisionEvents(c: Context, changeHub: ChangeHub, closed: AbortSignal) {
  return streamSSE(c, async (stream) => {
    if (closed.aborted) return;
    const stopSending = changeHub.onRevision((event, revision) => void stream.writeSSE({ event, data: JSON.stringify(revision) }));
    const { promise: ended, resolve }: PromiseWithResolvers<void> = Promise.withResolvers();
    const end = () => resolve();
    stream.onAbort(end);
    closed.addEventListener("abort", end);
    await ended;
    closed.removeEventListener("abort", end);
    stopSending();
  });
}

function invalidResponse(c: Context, result: Invalid, messages: CoreMessages) {
  return errorResponse(c, 422, ...result.problems.map(messages.problem));
}

type BatchOutcomeContext = { messages: ServerMessages; core: CoreMessages; notLoaded: NotLoadedTasks };

function viewOf(outcome: CoreBatchOutcome, texts: BatchOutcomeContext): BatchOutcome {
  if (outcome.outcome === "done") return { id: outcome.id, outcome: "done", version: outcome.task.version, previous: outcome.previous };
  return { id: outcome.id, outcome: "skipped", reason: outcome.reason, message: skipMessage(outcome, texts) };
}

function skipMessage(outcome: Extract<CoreBatchOutcome, { outcome: "skipped" }>, { messages, core, notLoaded }: BatchOutcomeContext): string {
  if (outcome.reason === "failed") return messages.batchFailed(outcome.id, outcome.detail);
  if (outcome.reason === "invalid" && outcome.problems) return core.problems(outcome.problems);
  const unparsedFile = outcome.reason === "not-found" ? notLoaded.get(outcome.id) : undefined;
  return unparsedFile === undefined ? messages.batchSkipped[outcome.reason](outcome.id) : core.taskNotLoaded(outcome.id, unparsedFile);
}

type ParsedBody<T> = { ok: true; data: T; language: Language } | Refused;

async function readBody<T>(c: Context, schema: ZodType<T>, readLanguage: () => Promise<Language>): Promise<ParsedBody<T>> {
  const [body, language] = await Promise.all([readJson(c), readLanguage()]);
  if (body.ok === false) return { ok: false, response: errorResponse(c, 400, serverMessages(language).bodyNotParsed) };
  const parsed = parseSchema(schema, body.value);
  if (parsed.ok) return { ok: true, data: parsed.value, language };
  const { schemaIssue } = coreMessages(language);
  return { ok: false, response: errorResponse(c, 422, ...new Set(parsed.problems.map(({ issue }) => schemaIssue(issue)))) };
}

async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false };
    throw error;
  }
}
