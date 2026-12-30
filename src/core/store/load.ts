import type { Dirent } from "node:fs";
import { basename, join } from "node:path";
import { buildIndex, type BacklogIndex } from "../model/graph";
import { compareIds, ID_PATTERN, parseId } from "../model/ids";
import { parseProjectFile, claimedReposOf } from "../model/project-file";
import { parseTaskFile } from "../model/task-file";
import type { NotLoadedTasks, ParseError, ParseResult, Project, ProjectFileError, Task, UnparsedFile } from "../model/types";
import { contentVersion, directoryTarget, listDir, listDirFollowingLinks, lstatOrNull, readBytesOrNull, statOrNull, type ListedEntry } from "./fs-utils";
import { MARKDOWN_EXTENSION, PROJECT_FILE } from "./paths";
import { documentOf, parseDocumentOrNull } from "./read-document";

export type LoadedBacklog = { projects: Project[]; tasks: Task[]; errors: ParseError[] };

export type UnparsedTask = { projectId: string; id: string };

export function unparsedTasks(errors: readonly ParseError[]): UnparsedTask[] {
  return errors.flatMap((error) => (error.fileKind === "task" ? [{ projectId: error.projectId, id: taskIdOfFile(error.path) }] : []));
}

export function isProjectFileError(error: ParseError): error is ProjectFileError {
  return error.fileKind === "project";
}

export function unparsedProjectFiles(errors: readonly ParseError[]): ProjectFileError[] {
  return errors.filter(isProjectFileError);
}

export function unparsedProjectFileOf(errors: readonly ParseError[], projectId: string): ProjectFileError | undefined {
  return unparsedProjectFiles(errors).find((error) => error.projectId === projectId);
}

function notLoadedTasks(errors: readonly ParseError[]): NotLoadedTasks {
  return new Map(errors.flatMap((error): [string, UnparsedFile][] => (error.fileKind === "task" ? [[taskIdOfFile(error.path), "task"]] : error.hiddenTasks.map((id) => [id, "project"]))));
}

export function indexOfLoaded({ tasks, errors }: Pick<LoadedBacklog, "tasks" | "errors">): BacklogIndex {
  return buildIndex(tasks, notLoadedTasks(errors));
}

function taskIdOfFile(path: string): string {
  return basename(path, MARKDOWN_EXTENSION);
}

async function projectEntries(root: string) {
  const entries = (await listDirFollowingLinks(root)).filter(({ name }) => !name.startsWith("."));
  const broken = entries.filter(({ kind }) => kind === "link-unreachable");
  const directories = entries.filter(({ kind }) => kind === "directory");
  if (!directories.some(({ linked }) => linked)) return { directories, broken };
  const targets = await Promise.all(directories.map(async (entry) => ({ entry, path: await directoryTarget(join(root, entry.name)) })));
  const unique = new Map<string, ListedEntry>();
  for (const { entry, path } of targets) {
    if (path === null) {
      if (entry.linked) broken.push({ ...entry, kind: "link-unreachable" });
      continue;
    }
    if (!entry.linked || !unique.has(path)) unique.set(path, entry);
  }
  return { directories: [...unique.values()], broken };
}

export async function projectDirNames(root: string): Promise<string[]> {
  return (await projectEntries(root)).directories.map((entry) => entry.name);
}

type SavedTask = { stamp: string; task: Task };
type TaskFileCache = { previous: ReadonlyMap<string, SavedTask>; next: Map<string, SavedTask> };

type SavedProject = { files: Map<string, SavedTask>; loaded?: LoadedBacklog; stamp?: string };
export type BacklogCache = { revalidateFiles?: boolean; previous: Map<string, SavedProject>; next: Map<string, SavedProject> };

async function projectStamp(dir: string): Promise<string> {
  const stats = await Promise.all([statOrNull(dir), statOrNull(join(dir, PROJECT_FILE))]);
  return JSON.stringify(stats.map((stat) => stat && [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
}

export async function loadBacklog(root: string, cache?: BacklogCache): Promise<LoadedBacklog> {
  const { directories, broken } = await projectEntries(root);
  const parts = await Promise.all(
    [...directories, ...broken].map(async (entry) => {
      if (!cache || entry.kind !== "directory") return loadProjectEntry(root, entry);
      const previous = cache.previous.get(entry.name);
      const stamp = cache.revalidateFiles ? undefined : await projectStamp(join(root, entry.name));
      if (stamp && previous?.loaded && previous.stamp === stamp) {
        cache.next.set(entry.name, previous);
        return previous.loaded;
      }
      const files: TaskFileCache = { previous: previous?.files ?? new Map(), next: new Map() };
      const loaded = await loadProjectEntry(root, entry, files);
      cache.next.set(entry.name, stamp ? { loaded, stamp, files: files.next } : { files: files.next });
      return loaded;
    }),
  );
  return {
    projects: parts.flatMap((part) => part.projects).sort((a, b) => a.id.localeCompare(b.id)),
    tasks: parts.flatMap((part) => part.tasks).sort((a, b) => compareIds(a.id, b.id)),
    errors: parts.flatMap((part) => part.errors).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

async function loadProjectEntry(root: string, { name, kind }: ListedEntry, cache?: TaskFileCache): Promise<LoadedBacklog> {
  const path = join(root, name);
  if (kind === "directory") return loadProjectDir(path, name, cache);
  return { projects: [], tasks: [], errors: [{ path, projectId: name, fileKind: "project", problems: [{ code: "link-unreachable" }], hiddenTasks: [], claimedRepos: [] }] };
}

async function loadProjectDir(dir: string, projectId: string, cache?: TaskFileCache): Promise<LoadedBacklog> {
  const projectPath = join(dir, PROJECT_FILE);
  const bytes = await readBytesOrNull(projectPath);
  if (bytes === null) return { projects: [], tasks: [], errors: [] };
  const document = documentOf(bytes);
  const project = document.ok ? parseProjectFile(document.value, { id: projectId, path: projectPath }) : document;
  if (!project.ok) {
    const hiddenTasks = [...(await taskIdsOnDisk(dir))].sort(compareIds);
    const claimedRepos = claimedReposOf(bytes.toString("utf8"));
    return { projects: [], tasks: [], errors: [{ path: projectPath, projectId, fileKind: "project", problems: project.problems, hiddenTasks, claimedRepos }] };
  }

  const taskEntries = (await listDir(dir)).filter((entry) => isTaskFileName(entry.name)).map((entry) => ({ path: join(dir, entry.name), entry }));
  const loaded = await Promise.all(taskEntries.map(async (task) => ({ path: task.path, result: await loadTaskEntry(task, project.value, cache) })));
  return {
    projects: [project.value],
    tasks: loaded.flatMap(({ result }) => (result?.ok ? [result.value] : [])),
    errors: loaded.flatMap(({ path, result }) => (result && !result.ok ? [{ path, projectId, fileKind: "task" as const, problems: result.problems }] : [])),
  };
}

async function loadTaskEntry({ path, entry }: { path: string; entry: Dirent }, project: Project, cache?: TaskFileCache): Promise<ParseResult<Task> | null> {
  if (entry.isFile()) return loadTaskFile(path, project, cache);
  return { ok: false, problems: [{ code: entry.isSymbolicLink() ? "task-is-link" : "not-a-file" }] };
}

async function taskStamp(path: string): Promise<string | undefined> {
  const stat = await lstatOrNull(path);
  if (!stat?.isFile()) return undefined;
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

async function loadTaskFile(path: string, project: Project, cache?: TaskFileCache): Promise<ParseResult<Task> | null> {
  const stamp = cache && (await taskStamp(path));
  const previous = cache?.previous.get(path);
  const parsed =
    previous && previous.stamp === stamp
      ? { ok: true as const, value: previous.task }
      : await parseDocumentOrNull(path, (text) => parseTaskFile(text, { projectId: project.id, path, version: contentVersion(text) }));
  if (!parsed?.ok) return parsed;
  if (stamp) cache.next.set(path, { stamp, task: parsed.value });
  const stem = taskIdOfFile(path);
  if (parsed.value.id !== stem) return { ok: false, problems: [{ code: "id-mismatch", id: parsed.value.id, file: stem }] };
  if (parseId(stem)?.prefix !== project.prefix) {
    return { ok: false, problems: [{ code: "prefix-mismatch", file: stem, prefix: project.prefix }] };
  }
  return parsed;
}

export async function taskIdsOnDisk(projectDir: string): Promise<Set<string>> {
  return new Set((await listDir(projectDir)).filter((entry) => isTaskFileName(entry.name)).map((entry) => taskIdOfFile(entry.name)));
}

export function isTaskFileName(name: string): boolean {
  return name.endsWith(MARKDOWN_EXTENSION) && ID_PATTERN.test(name.slice(0, -MARKDOWN_EXTENSION.length));
}
