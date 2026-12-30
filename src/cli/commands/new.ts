import { findSimilarTask, isSimilarTaskCandidate } from "../../core/check/duplicates";
import { errorText, warnPathErrors } from "../../core/errors";
import { explicitSourceRepo, projectCheckouts, recordedSourceRepos, settledSourceRepos, sourceAnchor, tasksByCheckout, type SourceAnchor } from "../../core/check/project-repo";
import { readMarkCommits } from "../../core/check/project-review";
import { FOUND_HOW, type FoundHow, type TaskOrigin } from "../../core/journal/events";
import { PRIORITIES, TASK_CATEGORIES, TASK_TYPES, type Project, type Task } from "../../core/model/types";
import { createTask, prepareTask } from "../../core/store/create";
import { indexOfLoaded, loadBacklog } from "../../core/store/load";
import type { CliCommand } from "../command";
import { EXIT, parseChoice, parseOptions, parseProbabilityValue, parseSource, splitList, UsageError, type CliIo, type ExitCode } from "../io";
import { cwdBelongsTo, ensureProject, sourcePresenceOrWarn } from "../lookups";
import { cliMessages } from "../messages";
import { readOrigin } from "../origin";
import { taskJson } from "../describe";
import { formatJson } from "../format";
import { indexWithWritten } from "../../core/store/write-result";

const DEFAULT_FOUND: FoundHow = "manual";

type CreationFacts = { anchor: SourceAnchor | undefined; origin: TaskOrigin | undefined };

export const newCommand: CliCommand = {
  name: "new",
  usage: (language) => [cliMessages(language).newUsage(TASK_TYPES.join("|"), PRIORITIES.join("|"), FOUND_HOW.join("|"), DEFAULT_FOUND)],
  run: runNew,
};

const NEW_OPTIONS = {
  title: { type: "string" },
  type: { type: "string" },
  priority: { type: "string" },
  probability: { type: "string" },
  tags: { type: "string" },
  category: { type: "string" },
  found: { type: "string" },
  source: { type: "string" },
  epic: { type: "string" },
  "blocked-by": { type: "string" },
  related: { type: "string" },
  project: { type: "string" },
  json: { type: "boolean", default: false },
  force: { type: "boolean", default: false },
} as const;

function parseNew(args: string[], io: CliIo) {
  const values = parseOptions(io.language, args, NEW_OPTIONS);
  if (values.title === undefined) throw new UsageError(io.cli.titleRequired);
  const type = values.type === undefined ? undefined : parseChoice(io.language, values.type, TASK_TYPES, "--type");
  const priority = values.priority === undefined ? undefined : parseChoice(io.language, values.priority, PRIORITIES, "--priority");
  const probability = values.probability === undefined ? undefined : parseProbabilityValue(io.language, values.probability);
  const category = values.category === undefined ? undefined : parseChoice(io.language, values.category, TASK_CATEGORIES, "--category");
  if (category === undefined && type !== "epic") throw new UsageError(io.cli.categoryRequired);
  const found = values.found === undefined ? DEFAULT_FOUND : parseChoice(io.language, values.found, FOUND_HOW, "--found");
  const source = parseSource(values.source, io.cli);
  if (category === "bug" && source === undefined) io.warn(io.cli.bugNeedsSourceWarning);
  const input = {
    title: values.title,
    type,
    priority,
    probability,
    category,
    source,
    tags: splitList(values.tags),
    epic: values.epic,
    blockedBy: splitList(values["blocked-by"]),
    related: splitList(values.related),
  };
  return { input, found, projectId: values.project, force: values.force, json: values.json };
}

async function runNew(args: string[], io: CliIo): Promise<ExitCode> {
  const { input, found, projectId, force, json } = parseNew(args, io);
  const loaded = await loadBacklog(io.backlogRoot);
  const index = indexOfLoaded(loaded);
  const draft = { input, index, now: io.now(), via: "cli" as const, onError: warnPathErrors(io.warn) };
  const project = await ensureProject(loaded, io, projectId, async (project) => {
    const prepared = await prepareTask(io.backlogRoot, { ...draft, project });
    if (!prepared.ok) throw new UsageError(io.core.problems(prepared.problems));
  });
  if (!project) return EXIT.notFound;

  const projectTasks = loaded.tasks.filter((task) => task.projectId === project.id);
  if (!force && (await warnedOfSimilarTask(input, project, projectTasks, io))) return EXIT.refused;

  const mayRecordOrigin = projectId === undefined || cwdBelongsTo(project, loaded, io);
  const [{ anchor, origin }, body] = await allAfterSettling([creationFacts(project, input.source, mayRecordOrigin, io), io.readStdin()]);
  const result = await createTask(io.backlogRoot, {
    ...draft,
    project,
    input: { ...input, anchor: anchor?.kind === "anchor" ? anchor.anchor : undefined, body },
    provenance: { found, origin },
  });
  if (!result.ok) {
    for (const problem of result.problems) io.warn(io.core.problem(problem));
    return EXIT.invalid;
  }
  const { task, reopenedEpic } = result;
  if (reopenedEpic !== undefined) io.warn(io.cli.epicReopened(reopenedEpic.id));
  io.print(json ? formatJson(taskJson(task, indexWithWritten(index, [result]))) : `${task.id} ${task.path}`);
  return EXIT.ok;
}

async function warnedOfSimilarTask(draft: { title: string; source?: string | undefined }, project: Project, projectTasks: readonly Task[], io: CliIo): Promise<boolean> {
  const repos = project.repos.length > 1 && draft.source !== undefined ? await duplicateRepos(project, projectTasks.filter(isSimilarTaskCandidate), draft.source, io) : undefined;
  const similar = findSimilarTask(draft, projectTasks, repos);
  if (similar === null) return false;
  const why = similar.match === "source" ? io.cli.sameSource : io.cli.similarTitle;
  io.warn(io.cli.similarTaskWarning(similar.task.id, similar.task.title, why));
  return true;
}

async function duplicateRepos(project: Project, tasks: readonly Task[], source: string, io: CliIo) {
  const checkouts = await projectCheckouts(project, io.repo);
  const [draft, marks] = await Promise.all([
    explicitSourceRepo(project, io.repo, source, checkouts),
    readMarkCommits(io.backlogRoot, project.id, (error) => io.warn(io.core.markCommitsReadFailed(project.id, errorText(error)))),
  ]);
  if (checkouts.length < project.repos.length) {
    const current = checkouts.find(({ holdsCwd, path }) => holdsCwd && path === draft?.recordIn);
    return { draft: current?.path, tasks: recordedSourceRepos(checkouts, tasks, marks) };
  }
  const assigned = await tasksByCheckout(checkouts, tasks, marks);
  return { draft: draft?.recordRepo === undefined ? undefined : draft.recordIn, tasks: settledSourceRepos(assigned) };
}

async function creationFacts(project: Project, source: string | undefined, mayRecordOrigin: boolean, io: CliIo): Promise<CreationFacts> {
  if (source === undefined) return { anchor: undefined, origin: mayRecordOrigin ? await readOrigin(io.cwd) : undefined };
  const choice = await explicitSourceRepo(project, io.repo, source);
  if (choice !== undefined) await sourcePresenceOrWarn(io, choice.path, source);
  const recordIn = choice?.recordIn;
  const anchor = await sourceAnchor(recordIn, source, io.repo.onUnreadable);
  const origin = mayRecordOrigin && recordIn !== undefined ? await readOrigin(recordIn) : undefined;
  const repo = project.repos.length > 1 ? choice?.recordRepo : undefined;
  return { anchor, origin: origin === undefined || repo === undefined ? origin : { ...origin, repo } };
}

async function allAfterSettling<T extends readonly unknown[] | []>(work: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  await Promise.allSettled(work);
  return Promise.all(work);
}
