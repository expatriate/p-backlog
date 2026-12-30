import { relocatedSource } from "../../core/check/current-source";
import { explicitSourceRepo, sourceAnchor, taskRepo, type RepoChoice, type SourceAnchor } from "../../core/check/project-repo";
import { readMarkCommits } from "../../core/check/project-review";
import { NO_MARK_COMMITS } from "../../core/check/reviewed-task";
import { errorText } from "../../core/errors";
import { remembered } from "../../core/remembered";
import type { Project, Task } from "../../core/model/types";
import { isClosed } from "../../core/model/graph";
import { indexOfLoaded, loadBacklog, type LoadedBacklog } from "../../core/store/load";
import type { TaskChanges } from "../../core/store/update";
import { applyAll } from "../apply-all";
import { describeCandidate } from "../candidate-format";
import { usageError, type CliCommand } from "../command";
import { EXIT, parseSource, parseCommandArgs, type CliIo, type ExitCode } from "../io";
import { projectOf, findTaskOrWarn, sourcePresenceOrWarn } from "../lookups";
import { cliMessages } from "../messages";
import { readOrigin } from "../origin";
import { taskWriter, type TaskWriter } from "../task-write";

export const verifyCommand: CliCommand = {
  name: "verify",
  usage: (language) => [cliMessages(language).verifyUsage()],
  run: runVerify,
};

type Verification = { origins: Map<string, ReturnType<typeof readOrigin>>; loaded: LoadedBacklog; source: string | undefined; write: TaskWriter; io: CliIo };

async function runVerify(args: string[], io: CliIo): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs(io.language, args, { source: { type: "string" } });
  if (positionals.length === 0) throw usageError(verifyCommand, io.language);
  const source = parseSource(values.source, io.cli);
  if (source !== undefined && positionals.length > 1) throw usageError(verifyCommand, io.language);

  const loaded = await loadBacklog(io.backlogRoot);
  const verification: Verification = { origins: new Map(), loaded, source, write: taskWriter(io, indexOfLoaded(loaded)), io };
  return applyAll(new Set(positionals), (id) => verifyOne(id, verification));
}

async function verifyOne(id: string, { origins, loaded, source, write, io }: Verification): Promise<ExitCode> {
  const task = findTaskOrWarn(loaded, io, id);
  if (!task) return EXIT.notFound;
  if (isClosed(task.status)) {
    io.warn(io.cli.alreadyInStatusNothingToVerify(id, task.status));
    return EXIT.refused;
  }

  const project = projectOf(loaded, task);
  const choice = project === undefined ? undefined : await verifiedRepo(project, task, source, io);
  if (source !== undefined && choice !== undefined && (await sourcePresenceOrWarn(io, choice.path, source)).kind === "missing") return EXIT.invalid;
  const recordIn = choice?.recordIn;
  const { onUnreadable } = io.repo;
  const relocation = source === undefined && choice !== undefined ? await relocatedSource(choice, task, onUnreadable) : undefined;
  if (relocation?.kind === "source-missing") {
    io.warn(describeCandidate(io.cli, relocation));
    return EXIT.needsReview;
  }
  const checkoutMissing = source === undefined && choice === undefined && (project?.repos.length ?? 0) > 0;
  if (task.source !== undefined && (checkoutMissing || relocation?.kind === "source-unchecked")) {
    io.warn(io.cli.verifySourceUnchecked(id, task.source));
    if (choice !== undefined && relocation?.kind === "source-unchecked" && relocation.trustCommand !== undefined) {
      io.warn(io.core.unsafeRepo(choice.path, relocation.trustCommand).fix);
    }
    return EXIT.needsReview;
  }
  const moved = relocation?.kind === "relocated" ? relocation : undefined;
  const target = source ?? moved?.source;
  const anchored = target ?? task.source;
  const anchor = moved?.anchor ?? (anchored === undefined ? undefined : anchorChange(await sourceAnchor(recordIn, anchored, onUnreadable)));
  const origin = recordIn === undefined ? undefined : await remembered(origins, recordIn, () => readOrigin(recordIn));
  const repo = project !== undefined && project.repos.length > 1 ? choice?.recordRepo : undefined;
  const written = await write(task, { verification: { ...origin, repo }, source: target, anchor });
  if (!written.ok) return written.exitCode;
  io.print(target === undefined ? io.cli.verified(id) : io.cli.verifiedWithSource(id, target));
  return EXIT.ok;
}

async function verifiedRepo(project: Project, task: Task, source: string | undefined, io: CliIo): Promise<RepoChoice | undefined> {
  if (source !== undefined) return explicitSourceRepo(project, io.repo, source);
  const marks = project.repos.length > 1 ? await readMarkCommits(io.backlogRoot, project.id, (error) => io.warn(io.core.markCommitsReadFailed(project.id, errorText(error)))) : NO_MARK_COMMITS;
  return taskRepo(project, io.repo, task, marks);
}

function anchorChange(found: SourceAnchor): TaskChanges["anchor"] {
  switch (found.kind) {
    case "no-file":
      return undefined;
    case "uncomputable":
      return null;
    case "anchor":
      return found.anchor;
  }
}
