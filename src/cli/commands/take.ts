import { utimes } from "node:fs/promises";
import { warnPathErrors } from "../../core/errors";
import { withWriteLock } from "../../core/store/file-lock";
import { resolve } from "node:path";
import { isWithin, sourcePath } from "../../core/model/source";
import { epicChildren, isClosed, openBlockers, type BacklogIndex } from "../../core/model/graph";
import { isQueuedTask, isTakenTask, pickAbandonedTask, pickNextTask } from "../../core/model/query";
import type { Project, Task } from "../../core/model/types";
import { contentVersion, readTextOrNull, realpathOrNull, statOrNull } from "../../core/store/fs-utils";
import { indexOfLoaded, loadBacklog, type LoadedBacklog } from "../../core/store/load";
import { pathFromProjectRepo } from "../../core/store/resolve-project";
import { formatJson, formatTaskRef } from "../format";
import { applyAll } from "../apply-all";
import { usageError, type CliCommand } from "../command";
import { EXIT, UsageError, parseCommandArgs, type CliIo, type ExitCode } from "../io";
import { cwdBelongsTo, findProjectOrWarn, findTaskOrWarn } from "../lookups";
import { cliMessages } from "../messages";
import { indexWithWritten, type WrittenTask } from "../../core/store/write-result";
import { taskWriter, type TaskWrite } from "../task-write";
import { tasksJson } from "../describe";
import { printTask } from "./show";

export const takeCommand: CliCommand = {
  name: "take",
  usage: (language) => cliMessages(language).takeUsage(),
  run: runTake,
};

type Refusal = { code: ExitCode; lines: string[] };

type Selection = { ok: true; task: Task } | { ok: false; exitCode: ExitCode };

async function runTake(args: string[], io: CliIo): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs(io.language, args, {
    next: { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    project: { type: "string" },
    path: { type: "string" },
    json: { type: "boolean", default: false },
  });
  const mode = takeMode(io, values, positionals);
  const projectWithId = mode.kind === "id" && values.project !== undefined;
  const forceWithoutId = mode.kind !== "id" && values.force;
  if (projectWithId || forceWithoutId) throw usageError(takeCommand, io.language);
  const loaded = await loadBacklog(io.backlogRoot);
  if (mode.kind === "path") return takeByPath(loaded, io, mode.path, values.project, { json: values.json });
  const selected = mode.kind === "next" ? await selectNext(loaded, io, values.project) : selectById(loaded, io, mode.id);
  if (!selected.ok) return selected.exitCode;

  const index = indexOfLoaded(loaded);
  const refusal = takeRefusal(io, selected.task, index, { ignoreBlockers: values.force });
  if (refusal) {
    for (const line of refusal.lines) io.warn(line);
    return refusal.code;
  }
  const { code, taken, index: takenIndex } = await takeAll(index, [selected.task], io);
  for (const task of taken) await printTask(io, task, takenIndex, { json: values.json });
  return code;
}

type TakeMode = { kind: "path"; path: string } | { kind: "next" } | { kind: "id"; id: string };

function takeMode(io: CliIo, values: { path?: string | undefined; next: boolean }, positionals: string[]): TakeMode {
  const chosen = [values.path !== undefined && "--path", values.next && "--next", positionals.length > 0 && "ID"].filter((name) => name !== false);
  if (chosen.length > 1) throw new UsageError(io.cli.chooseOnlyOne(chosen.join(", ")));
  if (values.path?.trim() === "") throw new UsageError(io.cli.pathEmpty);
  if (values.path !== undefined) return { kind: "path", path: values.path };
  if (values.next) return { kind: "next" };
  const [id] = positionals;
  if (id === undefined || positionals.length > 1) throw usageError(takeCommand, io.language);
  return { kind: "id", id };
}

async function takeByPath(loaded: LoadedBacklog, io: CliIo, path: string, projectId: string | undefined, { json }: { json: boolean }): Promise<ExitCode> {
  const project = findProjectOrWarn(loaded, io, projectId);
  if (!project) return EXIT.notFound;
  const target = repoRelativePath(io, project, loaded, path);
  const index = indexOfLoaded(loaded);
  const matching = target === null ? [] : loaded.tasks.filter((task) => task.projectId === project.id && isQueuedTaskAt(task, target));
  const refusals = matching.map((task) => takeRefusal(io, task, index, { ignoreBlockers: false }));
  for (const line of refusals.flatMap((refusal) => refusal?.lines ?? [])) io.warn(line);
  const takeable = matching.filter((_, position) => refusals[position] === null);
  if (takeable.length === 0) {
    if (matching.length > 0) return EXIT.refused;
    io.warn(io.cli.noOpenTasksAt(path));
    return EXIT.notFound;
  }
  const { code, taken, index: takenIndex } = await takeAll(index, takeable, io);
  if (json) {
    io.print(formatJson(tasksJson(taken, takenIndex)));
  } else {
    for (const [position, task] of taken.entries()) {
      if (position > 0) io.print("---");
      await printTask(io, task, takenIndex, { json: false });
    }
  }
  return code;
}

function isQueuedTaskAt(task: Task, path: string): boolean {
  return isQueuedTask(task) && task.source !== undefined && (path === "" || isWithin(sourcePath(task.source), path));
}

function repoRelativePath(io: CliIo, project: Project, loaded: LoadedBacklog, path: string): string | null {
  const typed = sourcePath(path);
  const roots = io.repo.workingRoots;
  if (roots === null || !cwdBelongsTo(project, loaded, io)) return typed;
  return pathFromProjectRepo(project, roots, io.repo, resolve(realpathOrNull(io.cwd) ?? io.cwd, typed));
}

type Taken = { code: ExitCode; taken: Task[]; index: BacklogIndex };

async function takeAll(index: BacklogIndex, chosen: readonly Task[], io: CliIo): Promise<Taken> {
  const write = taskWriter(io, index);
  const writes: WrittenTask[] = [];
  const code = await applyAll(chosen, async (task) => {
    const written: TaskWrite = task.status === "in-progress" ? { ok: true, task } : await write(task, { status: "in-progress" });
    if (!written.ok) return written.exitCode;
    writes.push(written);
    return EXIT.ok;
  });
  return { code, taken: writes.map((written) => written.task), index: indexWithWritten(index, writes) };
}

function selectById(loaded: LoadedBacklog, io: CliIo, id: string): Selection {
  const task = findTaskOrWarn(loaded, io, id);
  return task ? { ok: true, task } : { ok: false, exitCode: EXIT.notFound };
}

async function selectNext(loaded: LoadedBacklog, io: CliIo, projectId: string | undefined): Promise<Selection> {
  const project = findProjectOrWarn(loaded, io, projectId);
  if (!project) return { ok: false, exitCode: EXIT.notFound };
  const index = indexOfLoaded(loaded);
  const touches = await lastTouched(loaded.tasks.filter((task) => task.projectId === project.id && isTakenTask(task)));
  const abandoned = pickAbandonedTask(loaded.tasks, project.id, index, touches, io.now());
  if (abandoned) return resumeAbandoned(abandoned, touches.get(abandoned.id), io);
  const task = pickNextTask(loaded.tasks, project.id, index);
  if (task) return { ok: true, task };
  io.warn(io.cli.noTakeableInProject(project.id));
  const blocked = loaded.tasks.some((candidate) => candidate.projectId === project.id && isQueuedTask(candidate) && openBlockers(candidate, index).length > 0);
  return { ok: false, exitCode: blocked ? EXIT.refused : EXIT.notFound };
}

async function resumeAbandoned(abandoned: Task, expectedMtime: number | undefined, io: CliIo): Promise<Selection> {
  const claimed = await withWriteLock(
    abandoned.path,
    async () => {
      const file = await statOrNull(abandoned.path);
      if (!file || file.mtimeMs !== expectedMtime) return false;
      const text = await readTextOrNull(abandoned.path);
      if (text === null || contentVersion(text) !== abandoned.version) return false;
      await utimes(abandoned.path, file.atime, io.now());
      return true;
    },
    { onErrorAfterPublish: warnPathErrors(io.warn) },
  );
  if (!claimed) {
    io.warn(io.cli.fileConflict(abandoned.id));
    return { ok: false, exitCode: EXIT.invalid };
  }
  io.warn(io.cli.resumeAbandoned(abandoned.id));
  return { ok: true, task: abandoned };
}

async function lastTouched(tasks: readonly Task[]): Promise<Map<string, number>> {
  const touches = await Promise.all(tasks.map(async (task) => [task.id, (await statOrNull(task.path))?.mtimeMs] as const));
  return new Map(touches.flatMap(([id, mtimeMs]) => (mtimeMs === undefined ? [] : [[id, mtimeMs] as const])));
}

function takeRefusal(io: CliIo, task: Task, index: BacklogIndex, { ignoreBlockers }: { ignoreBlockers: boolean }): Refusal | null {
  if (task.type === "epic") {
    const openChildren = epicChildren(task, index).filter((child) => !isClosed(child.status));
    const childLines = openChildren.length === 0 ? [io.cli.noOpenChildren] : openChildren.map((child) => `  ${formatTaskRef(child)}`);
    return { code: EXIT.invalid, lines: [io.cli.epicTakeChildren(task.id), ...childLines] };
  }
  if (isClosed(task.status)) return { code: EXIT.refused, lines: [io.cli.alreadyInStatus(task.id, task.status)] };
  const blockers = openBlockers(task, index);
  if (blockers.length > 0 && !ignoreBlockers) {
    return {
      code: EXIT.refused,
      lines: [io.cli.blockedByOpenTasks(task.id), ...blockers.map((blocker) => `  ${formatTaskRef(blocker)}`)],
    };
  }
  return null;
}
