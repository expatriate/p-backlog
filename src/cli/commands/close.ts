import { isClosed } from "../../core/model/graph";
import { normalizeClosingReason, RESOLUTION_STATUS, scheduledDeletion } from "../../core/model/lifecycle";
import type { Task } from "../../core/model/types";
import { hasCommit, projectCheckouts } from "../../core/check/project-repo";
import { reasonHashes } from "../../core/stats/code/fixes";
import { indexOfLoaded, loadBacklog, type LoadedBacklog } from "../../core/store/load";
import { indexWithWritten } from "../../core/store/write-result";
import { usageError, type CliCommand } from "../command";
import { EXIT, parseChoice, UsageError, parseCommandArgs, type CliIo, type ExitCode } from "../io";
import { projectOf, findTaskOrWarn } from "../lookups";
import { cliMessages, type CliMessages } from "../messages";
import { deletionWhen } from "../format";
import { taskWriter } from "../task-write";

const CLOSE_RESOLUTIONS = ["fixed", "obsolete", "duplicate"] as const;

export const closeCommand: CliCommand = {
  name: "close",
  usage: (language) => [cliMessages(language).closeUsage(CLOSE_RESOLUTIONS.join("|"))],
  run: runClose,
};

async function runClose(args: string[], io: CliIo): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs(io.language, args, { as: { type: "string" }, reason: { type: "string" }, "duplicate-of": { type: "string" } });
  const [id, ...rest] = positionals;
  if (id === undefined || rest.length > 0 || values.as === undefined) throw usageError(closeCommand, io.language);
  const resolution = parseChoice(io.language, values.as, CLOSE_RESOLUTIONS, "--as");
  const reason = normalizeClosingReason(values.reason ?? "");
  if (reason === "") throw new UsageError(io.cli.reasonRequired);
  const duplicateOf = values["duplicate-of"];
  const closesAsDuplicate = resolution === "duplicate";
  const namesOriginal = duplicateOf !== undefined;
  if (closesAsDuplicate !== namesOriginal) throw new UsageError(io.cli.duplicateOfRule);

  const loaded = await loadBacklog(io.backlogRoot);
  const task = findTaskOrWarn(loaded, io, id);
  if (!task) return EXIT.notFound;
  if (task.type === "epic") {
    io.warn(io.cli.epicClosesOnItsOwn(id));
    return EXIT.invalid;
  }
  const status = RESOLUTION_STATUS[resolution];
  const attachesFix = resolution === "fixed" && task.status === status && task.resolution === undefined;
  if (isClosed(task.status) && !attachesFix) {
    io.warn(io.cli.alreadyInStatus(id, task.status));
    return EXIT.refused;
  }

  let related = task.related;
  if (duplicateOf !== undefined) {
    const original = findTaskOrWarn(loaded, io, duplicateOf);
    if (!original) return EXIT.notFound;
    const problem = originalProblem(io.cli, task, original);
    if (problem !== null) {
      io.warn(problem);
      return EXIT.invalid;
    }
    related = [...new Set([...task.related, original.id])];
  }

  if (resolution === "fixed" && !(await fixCommitFound(loaded, task, reason, io))) {
    io.warn(io.cli.fixCommitRequired);
    return EXIT.invalid;
  }

  const index = indexOfLoaded(loaded);
  const written = await taskWriter(io, index)(task, { status, related }, { closure: { resolution, reason } });
  if (!written.ok) return written.exitCode;
  const deletion = scheduledDeletion(written.task, indexWithWritten(index, [written]));
  const change = attachesFix ? status : `${task.status} → ${status}`;
  io.print(`${id}: ${change} (${resolution})${deletion === undefined ? "" : io.cli.deletesAtTail(deletionWhen(io.cli, deletion))}`);
  return EXIT.ok;
}

function originalProblem(cli: CliMessages, task: Task, original: Task): string | null {
  if (original.id === task.id) return cli.cannotDuplicateSelf;
  if (original.projectId !== task.projectId) return cli.fromAnotherProject(original.id);
  if (isClosed(original.status)) return cli.originalAlreadyClosed(original.id, task.id);
  return null;
}

async function fixCommitFound(loaded: LoadedBacklog, task: Task, reason: string, io: CliIo): Promise<boolean> {
  const project = projectOf(loaded, task);
  const checkouts = project === undefined ? [] : await projectCheckouts(project, io.repo);
  if (checkouts.length === 0) return true;
  for (const sha of reasonHashes(reason)) {
    for (const { path } of checkouts) {
      if (await hasCommit(path, sha)) return true;
    }
  }
  return false;
}
