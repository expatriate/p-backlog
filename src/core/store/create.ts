import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { formatLocalIso } from "../model/dates";
import type { BacklogIndex } from "../model/graph";
import { integrityErrors } from "../model/integrity";
import { derivePrefix, deriveProjectId, formatId, parseId, PREFIX_PATTERN, type ParsedId } from "../model/ids";
import { createdEvent, type Provenance } from "../journal/events";
import { parseProjectFile, serializeProject } from "../model/project-file";
import type { TaskDraft } from "../model/task-file";
import type { OptionalFields, Project, Task } from "../model/types";
import { hasErrorCode, type PathErrorHandler } from "../errors";
import { attemptReportingFailure, listDir, listDirFollowingLinks, readTextOrNull } from "./fs-utils";
import { createFileAtomic } from "./atomic-write";
import { appendJournal, JOURNAL_FILE, readJournal } from "./journal";
import { PROJECT_FILE, taskFileName } from "./paths";
import { taskIdsOnDisk } from "./load";
import { issuedUpToOnDisk, readProjectFile } from "./projects";
import { taskText } from "./task-text";
import { reopenEpicOfOpenedTask, type WriteOrigin } from "./update";
import { invalid, type CreateTaskResult } from "./write-result";

type NewTaskInput = Pick<Task, "title"> & OptionalFields<Pick<Task, "type" | "priority" | "probability" | "tags" | "epic" | "blockedBy" | "related" | "source" | "anchor" | "body" | "category">>;

export type CreateTaskRequest = Pick<WriteOrigin, "now" | "via" | "onError"> & {
  project: Project;
  input: NewTaskInput;
  index: BacklogIndex;
  provenance?: Provenance;
};

const MAX_ID_ATTEMPTS = 20;

export async function prepareTask(root: string, request: CreateTaskRequest) {
  const { project, index } = request;
  const dir = join(root, project.id);
  const id = formatId(project.prefix, await nextTaskNumber(dir, project, request.onError));
  const path = join(dir, taskFileName(id));
  const normalized = taskText(draftTask(id, path, request));
  if (!normalized.ok) return invalid(normalized.problems);
  const problems = integrityErrors(normalized.value.task, index);
  return problems.length > 0 ? invalid(problems) : normalized;
}

export async function createTask(root: string, request: CreateTaskRequest): Promise<CreateTaskResult> {
  const { project, index } = request;
  const dir = join(root, project.id);
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
    const prepared = await prepareTask(root, request);
    if (!prepared.ok) return prepared;
    const { text, task } = prepared.value;
    try {
      await createFileAtomic(task.path, text, { onErrorAfterPublish: request.onError });
      await appendJournal(dir, [createdEvent(task, request.now, request.via, request.provenance)], request.onError);
      return { ok: true, task, reopenedEpic: await reopenEpicOfOpenedTask(index, { before: undefined, after: task }, request) };
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) throw error;
    }
  }
  return invalid([{ code: "id-exhausted", attempts: MAX_ID_ATTEMPTS }]);
}

export async function createProject(root: string, repoRoot: string, existingProjects: readonly Project[], onError: PathErrorHandler, beforeCreate?: (project: Project) => Promise<void>): Promise<Project> {
  for (let attempt = 1; ; attempt++) {
    const { id, path, text } = await draftProjectFile(root, repoRoot, existingProjects);
    const parsed = parseProjectFile(text, { id, path });
    if (!parsed.ok) throw new Error(`${path}: ${parsed.problems.map((problem) => problem.code).join(", ")}`);
    await beforeCreate?.(parsed.value);
    await mkdir(join(root, id), { recursive: true });
    try {
      await createFileAtomic(path, text, { onErrorAfterPublish: onError });
      return parsed.value;
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) throw error;
      const concurrent = await projectOfRepo(id, path, repoRoot);
      if (concurrent !== null) return concurrent;
      if (attempt === MAX_ID_ATTEMPTS) throw error;
    }
  }
}

async function draftProjectFile(root: string, repoRoot: string, existingProjects: readonly Project[]): Promise<{ id: string; path: string; text: string }> {
  const name = basename(repoRoot);
  const entries = await listDirFollowingLinks(root);
  const joinable = await Promise.all(entries.map((entry) => (entry.kind === "directory" ? isJoinableProjectDir(join(root, entry.name), repoRoot) : Promise.resolve(false))));
  const id = deriveProjectId(name, new Set(entries.filter((_, index) => !joinable[index]).map((entry) => entry.name)));
  const prefixesOnDisk = await Promise.all(entries.filter((entry) => entry.kind === "directory").map((entry) => takenPrefixes(join(root, entry.name))));
  const prefix = derivePrefix(name, new Set([...existingProjects.map((project) => project.prefix), ...prefixesOnDisk.flat()]));
  const dir = join(root, id);
  return { id, path: join(dir, PROJECT_FILE), text: serializeProject({ name, prefix, repos: [repoRoot], active: true, extra: {}, body: "" }) };
}

async function isJoinableProjectDir(dir: string, repoRoot: string): Promise<boolean> {
  const entries = await listDir(dir);
  if (entries.some((entry) => entry.name === PROJECT_FILE)) return (await projectOfRepo(basename(dir), join(dir, PROJECT_FILE), repoRoot)) !== null;
  return entries.every((entry) => !entry.name.endsWith(".md"));
}

async function projectOfRepo(id: string, path: string, repoRoot: string): Promise<Project | null> {
  const parsed = await readProjectFile({ id, path });
  return parsed?.ok === true && parsed.value.repos.includes(repoRoot) ? parsed.value : null;
}

async function nextTaskNumber(dir: string, project: Project, onError: PathErrorHandler): Promise<number> {
  // Sweep reserves a number in project.md before deleting its file, so the directory must be listed first.
  const onDisk = await maxTaskNumber(dir, project.prefix);
  const reserved = await issuedUpToOnDisk(project);
  const journaled = await maxJournaledNumber(dir, project, onError);
  return Math.max(onDisk, reserved, journaled, project.issuedUpTo ?? 0) + 1;
}

async function maxJournaledNumber(dir: string, project: Project, onError: PathErrorHandler): Promise<number> {
  const journal = await attemptReportingFailure(join(dir, JOURNAL_FILE), () => readJournal(dir, project.id), onError);
  const journaledIds = (journal?.events ?? []).flatMap((event) => parseId(event.task) ?? []);
  return maxNumberWithPrefix(journaledIds, project.prefix);
}

async function maxTaskNumber(dir: string, prefix: string): Promise<number> {
  return maxNumberWithPrefix(await taskFileIds(dir), prefix);
}

function maxNumberWithPrefix(ids: readonly ParsedId[], prefix: string): number {
  return ids.reduce((max, parsed) => (parsed.prefix === prefix ? Math.max(max, parsed.number) : max), 0);
}

// A project.md with broken YAML still reserves its prefix, so the prefix line is read without parsing the file.
const PREFIX_LINE = /^prefix:\s*["']?([^\s"']+)/m;

async function takenPrefixes(dir: string): Promise<string[]> {
  const declared = PREFIX_LINE.exec((await readTextOrNull(join(dir, PROJECT_FILE))) ?? "")?.[1];
  return [...(declared !== undefined && PREFIX_PATTERN.test(declared) ? [declared] : []), ...(await taskFileIds(dir)).map((parsed) => parsed.prefix)];
}

async function taskFileIds(dir: string): Promise<ParsedId[]> {
  return [...(await taskIdsOnDisk(dir))].flatMap((id) => parseId(id) ?? []);
}

function draftTask(id: string, path: string, { project, input, now }: CreateTaskRequest): TaskDraft {
  return {
    id,
    title: input.title,
    type: input.type ?? "task",
    status: "backlog",
    priority: input.priority ?? "medium",
    probability: input.probability,
    category: input.category,
    tags: input.tags ?? [],
    epic: input.epic,
    blockedBy: input.blockedBy ?? [],
    related: input.related ?? [],
    created: formatLocalIso(now),
    source: input.source,
    anchor: input.anchor,
    extra: {},
    body: input.body ?? "",
    projectId: project.id,
    path,
  };
}
