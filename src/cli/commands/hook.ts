import { errorText, warnPathErrors } from "../../core/errors";
import { parseArgs } from "node:util";
import { CODE_STATE, type ReportedCandidate } from "../../core/check/candidates";
import { checkBacklog } from "../../core/check/check-backlog";
import { formatLocalDay } from "../../core/model/dates";
import { FileBusyError } from "../../core/store/file-lock";
import { claimHookTurn } from "../../core/store/hook-turns";
import { readJournal } from "../../core/store/journal";
import { loadBacklog } from "../../core/store/load";
import { projectDirOf } from "../../core/store/paths";
import { lookupProjectForDir, readGitRoots, repoRootsOf } from "../../core/store/resolve-project";
import { readSignalsShown, rememberSignalsShown } from "../../core/store/signals-shown";
import { readSessionShown, rememberSessionShown, shownKey, type ShownTask } from "../../core/store/session-shown";
import type { WriteContext } from "../../core/store/write-context";
import { HOOK_STOP_EVENT, hookMessage } from "../../core/hook-signature";
import { reportContext } from "../../core/stats/scope";
import { statsSignals } from "../../core/stats/signals/signals";
import { signalsToShow } from "../../core/model/signals-shown";
import type { Signal } from "../../core/stats/types";
import type { Project, Task } from "../../core/model/types";
import { AGENT_SPECS, AGENTS, type Agent } from "../agents/agent";
import { stopProtocol, type StopEvent } from "../agents/stop-event";
import { usageError, type CliCommand } from "../command";
import { EXIT, parseChoice, parseCommandArgs, type CliIo, type ExitCode } from "../io";
import { cliMessages } from "../messages";
import { stopReason } from "../stop-reason";

const DEFAULT_AGENT: Agent = "claude";

const HOOK_OPTIONS = { agent: { type: "string" } } as const;

const rememberNothing = (): Promise<void> => Promise.resolve();

export const hookCommand: CliCommand = {
  name: "hook",
  usage: (language) => [
    cliMessages(language).hookUsage(
      HOOK_STOP_EVENT,
      AGENTS.map((agent) => ({ agent, label: AGENT_SPECS[agent].label })),
    ),
  ],
  run: runHook,
  failureExit: EXIT.ok,
};

export function namesStopEvent(args: string[]): boolean {
  const { positionals } = parseArgs({ args, options: HOOK_OPTIONS, allowPositionals: true, strict: false });
  return isStopEvent(positionals);
}

function isStopEvent(positionals: readonly string[]): boolean {
  return positionals.length === 1 && positionals[0] === HOOK_STOP_EVENT;
}

async function runHook(args: string[], io: CliIo): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs(io.language, args, HOOK_OPTIONS);
  if (!isStopEvent(positionals)) throw usageError(hookCommand, io.language);
  const agent = values.agent === undefined ? DEFAULT_AGENT : parseChoice(io.language, values.agent, AGENTS, io.cli.optionLabel.agent);
  const protocol = stopProtocol(agent);
  const event = protocol.parse(await io.readStdin());
  if (event === null || event.skip) return EXIT.ok;

  const review = await reviewStopEvent(agent, event, io);
  if (!review) return EXIT.ok;
  const { project, tasks, candidates } = review;
  const session = await sessionMemory(project, event.session, io);
  const { blocking, lowCount } = hookCandidates(candidates, tasks, session.told);
  const signals = protocol.carriesSystemMessage ? await freshSignals(project, tasks, lowChangedSignals(lowCount), io) : NO_SIGNALS;
  const reason = blocking.length > 0 ? stopReason(io.language, project.id, blocking) : null;
  const answer = protocol.format({
    reason: reason?.text ?? null,
    systemMessage: signals.fresh.length > 0 ? hookMessage(io.language, project.id, signals.fresh.map((signal) => io.core.signal(signal)).join("; ")) : null,
  });
  if (answer !== null) io.print(answer);
  await signals.remember();
  if (reason) await session.remember(reason.named.map(shownTask));
  return EXIT.ok;
}

async function reviewStopEvent(agent: Agent, event: StopEvent, io: CliIo) {
  const loaded = await loadBacklog(io.backlogRoot);
  const context = { home: io.home, onUnreadable: io.repo.onUnreadable };
  const cwdRoots = readGitRoots(event.cwd, context.onUnreadable);
  const lookup = lookupProjectForDir(loaded, event.cwd, cwdRoots, context);
  if (!("project" in lookup)) return null;
  const { project } = lookup;
  if (!(await isFirstHookOfTurn(agent, event, io))) return null;
  const { candidates } = await checkBacklog(io.backlogRoot, loaded, {
    projectIds: [project.id],
    mode: "changed",
    now: io.now(),
    context,
    messages: io.core,
    warn: io.warn,
    workingRoots: repoRootsOf(cwdRoots),
    model: event.model,
  });
  const tasks = loaded.tasks.filter((task) => task.projectId === project.id);
  return { project, tasks, candidates };
}

function hookCandidates(candidates: readonly ReportedCandidate[], tasks: readonly Task[], told: ReadonlySet<string>) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const blocking: ReportedCandidate[] = [];
  let lowCount = 0;
  for (const candidate of candidates) {
    if (candidate.kind === "source-changed" && candidate.method === "file") continue;
    const task = byId.get(candidate.task.id);
    if (task?.priority === "low") {
      lowCount++;
      continue;
    }
    const current = candidate.kind === "source-missing" ? { ...candidate, [CODE_STATE]: JSON.stringify([candidate.kind, candidate.path, candidate.renamedTo, task?.verified]) } : candidate;
    if (!told.has(shownKey(shownTask(current)))) blocking.push(current);
  }
  return { blocking, lowCount };
}

function writesOf(io: CliIo): WriteContext {
  return { now: io.now(), onError: warnPathErrors(io.warn) };
}

async function isFirstHookOfTurn(agent: Agent, event: StopEvent, io: CliIo): Promise<boolean> {
  if (event.session === undefined || event.turn === undefined) return true;
  try {
    return await claimHookTurn(io.backlogRoot, `${agent}:${event.session}:${event.turn}`, writesOf(io));
  } catch (error) {
    if (error instanceof FileBusyError) return false;
    io.warn(io.cli.hookTurnClaimFailed(errorText(error)));
    return true;
  }
}

function shownTask(candidate: ReportedCandidate): ShownTask {
  return { taskId: candidate.task.id, codeState: candidate[CODE_STATE] };
}

type SessionMemory = { told: ReadonlySet<string>; remember: (shown: readonly ShownTask[]) => Promise<void> };

const NO_SESSION_MEMORY: SessionMemory = { told: new Set(), remember: rememberNothing };

async function sessionMemory(project: Project, session: string | undefined, io: CliIo): Promise<SessionMemory> {
  if (session === undefined) return NO_SESSION_MEMORY;
  const projectDir = projectDirOf(project);
  try {
    return {
      told: new Set(await readSessionShown(projectDir, session)),
      remember: async (shown) => {
        if (shown.length > 0) await rememberSessionShown(projectDir, session, shown, writesOf(io)).catch((error: unknown) => io.warn(io.cli.sessionShownWriteFailed(errorText(error))));
      },
    };
  } catch (error) {
    io.warn(io.cli.sessionShownReadFailed(errorText(error)));
    return NO_SESSION_MEMORY;
  }
}

type FreshSignals = { fresh: Signal[]; remember: () => Promise<void> };

const NO_SIGNALS: FreshSignals = { fresh: [], remember: rememberNothing };

function lowChangedSignals(count: number): Signal[] {
  if (count === 0) return [];
  return [{ kind: "low-changed", params: { count } }];
}

async function freshSignals(project: Project, tasks: readonly Task[], extra: readonly Signal[], io: CliIo): Promise<FreshSignals> {
  const projectDir = projectDirOf(project);
  const today = formatLocalDay(io.now());
  try {
    const journal = await readJournal(projectDir, project.id);
    const shown = await readSignalsShown(projectDir);
    const fresh = signalsToShow([...statsSignals(reportContext({ tasks, journals: [journal], now: io.now(), projectId: project.id })), ...extra], shown, today);
    return { fresh, remember: fresh.length === 0 ? rememberNothing : () => rememberShown(projectDir, fresh, today, io) };
  } catch (error) {
    io.warn(io.cli.alertsComputeFailed(errorText(error)));
    return NO_SIGNALS;
  }
}

async function rememberShown(projectDir: string, signals: readonly Signal[], today: string, io: CliIo): Promise<void> {
  try {
    await rememberSignalsShown(projectDir, signals, today, warnPathErrors(io.warn));
  } catch (error) {
    io.warn(io.cli.alertsShownWriteFailed(errorText(error)));
  }
}
