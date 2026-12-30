import { errorCodeOrText, warnOnFailure } from "../../core/errors";
import { attemptReportingFailure } from "../../core/store/fs-utils";
import { AGENT_SPECS, AGENTS, agentVoice, detectAgents, type Agent, type AgentDetection, type AgentVoice } from "../agents/agent";
import { installAgentHook, removeAgentHook } from "../agents/agent-hooks";
import { linkAgentSkill } from "../agents/agent-skill";
import { agentPluginReportingFailure } from "../agents/claude-plugin";
import type { HookInstallResult, HookRemoveResult } from "../agents/grouped-stop-hooks";
import type { JsonConfigFailure } from "../agents/json-config";
import type { CliCommand } from "../command";
import { isFailure } from "../failure";
import { EXIT, parseChoice, parseOptions, UsageError, type CliIo, type ExitCode } from "../io";
import { warnUnreadableSkipped } from "../lookups";
import type { CliMessages } from "../messages";
import { linkSkillFor, skillLinkPath, skillSourceDir, unlinkOurSkill, type SkillUnlinkResult } from "../skill-link";
import { installService } from "./service";

export const setupCommand: CliCommand = {
  name: "setup",
  usage: () => [`[--agent ${AGENTS.join("|")}] [--service]`, `--remove-manual [--agent ${AGENTS.join("|")}]`],
  run: runSetup,
};

async function runSetup(args: string[], io: CliIo): Promise<ExitCode> {
  const options = parseOptions(io.language, args, { service: { type: "boolean" }, agent: { type: "string" }, "remove-manual": { type: "boolean" } });
  if (options["remove-manual"] && options.service) throw new UsageError(io.cli.removeManualWithService);
  const installed = installedAgents(io);
  const agents = await targetAgents(options.agent, installed, io);
  const outcomes: boolean[] = [];
  for (const agent of agents) {
    const work = options["remove-manual"] ? removeManualSetup(agent, { removing: agents, installed }, io) : setUpAgent(agent, io);
    const result = await warnOnFailure(work, agentVoice(agent, io).warn, (reason) => io.cli.commandFailed("setup", reason));
    outcomes.push(result ?? false);
  }
  const serviceCode = options.service ? await installService(io) : EXIT.ok;
  return outcomes.every(Boolean) ? serviceCode : EXIT.failed;
}

type InstalledAgents = () => Promise<AgentDetection>;

function installedAgents(io: CliIo): InstalledAgents {
  let detection: Promise<AgentDetection> | undefined;
  return () => (detection ??= detectAgents(io, warnUnreadableSkipped(io.warn, io.core)));
}

async function targetAgents(option: string | undefined, installed: InstalledAgents, io: CliIo): Promise<Agent[]> {
  if (option !== undefined) return [parseChoice(io.language, option, AGENTS, io.cli.optionLabel.agent)];
  const detection = await installed();
  for (const { agent, dir } of detection.missing) agentVoice(agent, io).print(io.cli.agentNotFound(dir));
  return detection.found;
}

async function setUpAgent(agent: Agent, io: CliIo): Promise<boolean> {
  const voice = agentVoice(agent, io);
  const lookup = await agentPluginReportingFailure(agent, io, warnUnreadableSkipped(voice.warn, io.core));
  if (lookup === null) return false;
  if (lookup.plugin !== null) {
    voice.print(io.cli.pluginManages(lookup.plugin));
    return true;
  }
  if (!(await installAgentSkill(agent, io, voice))) return false;
  const hook = await installAgentHook(agent, { ...io, warn: voice.warn });
  const reported = reportHook(hook, AGENT_SPECS[agent].hookConfigPath(io), io, voice);
  const { label, hookApprovalCommand } = AGENT_SPECS[agent];
  if (hookApprovalCommand !== null && (hook === "added" || hook === "updated")) voice.print(io.cli.hookApproval(label, hookApprovalCommand));
  return reported;
}

async function installAgentSkill(agent: Agent, io: CliIo, voice: AgentVoice): Promise<boolean> {
  const source = skillSourceDir(io.packageRoot, io.language);
  const link = await linkAgentSkill(agent, io, (options) => linkSkillFor(io.language, options));
  if (!link.ok) {
    voice.warn(io.cli.installSkillLinkFailed(link.target, link.failed));
    return false;
  }
  if (link.result === "foreign") {
    voice.warn(io.cli.installSkillForeign(link.target, source));
    return false;
  }
  voice.print(link.result === "linked" ? io.cli.installSkillLinked(link.target, source) : io.cli.installSkillKept(link.target));
  await removeLegacySkillLinks(agent, io, voice);
  return true;
}

async function removeLegacySkillLinks(agent: Agent, io: CliIo, voice: AgentVoice): Promise<boolean> {
  let allSettled = true;
  for (const legacyDir of AGENT_SPECS[agent].legacySkillsDirs(io)) {
    const unlinked = await unlinkReportingFailure(legacyDir, io, voice);
    if (unlinked === "removed") voice.print(io.cli.manualSkillRemoval.removed(skillLinkPath(legacyDir)));
    if (unlinked === null) allSettled = false;
  }
  return allSettled;
}

function unlinkReportingFailure(skillsDir: string, io: CliIo, voice: AgentVoice): Promise<SkillUnlinkResult | null> {
  return attemptReportingFailure(
    skillLinkPath(skillsDir),
    () => unlinkOurSkill(skillsDir),
    (target, error) => voice.warn(io.cli.removeSkillLinkFailed(target, errorCodeOrText(error))),
  );
}

function reportHook(result: HookInstallResult, configPath: string, io: CliIo, voice: AgentVoice): boolean {
  if (isFailure(result)) {
    voice.warn(configFailureText(result, configPath, io.cli.installHookConfigFailed));
    return false;
  }
  const report = { added: io.cli.installHookAdded, exists: io.cli.installHookExists, updated: io.cli.installHookUpdated }[result];
  voice.print(report(configPath));
  return true;
}

type ManualRemoval = { removing: readonly Agent[]; installed: InstalledAgents };

async function removeManualSetup(agent: Agent, removal: ManualRemoval, io: CliIo): Promise<boolean> {
  const voice = agentVoice(agent, io);
  const skillSettled = await removeSkillLinkUnlessShared(agent, removal, io);
  const legacySettled = await removeLegacySkillLinks(agent, io, voice);
  const hook = await removeAgentHook(agent, { ...io, warn: voice.warn });
  const hookRemoved = reportHookRemoval(hook, AGENT_SPECS[agent].hookConfigPath(io), io, voice);
  return skillSettled && legacySettled && hookRemoved;
}

async function removeSkillLinkUnlessShared(agent: Agent, removal: ManualRemoval, io: CliIo): Promise<boolean> {
  const voice = agentVoice(agent, io);
  const skillsDir = AGENT_SPECS[agent].skillsDir(io);
  const target = skillLinkPath(skillsDir);
  const sharer = await remainingSkillDirUser(agent, removal, io);
  if (sharer !== null) {
    voice.print(io.cli.manualSkillShared(target, AGENT_SPECS[sharer].label));
    return true;
  }
  const unlinked = await unlinkReportingFailure(skillsDir, io, voice);
  if (unlinked !== null) voice.print(io.cli.manualSkillRemoval[unlinked](target));
  return unlinked !== null;
}

async function remainingSkillDirUser(agent: Agent, { removing, installed }: ManualRemoval, io: CliIo): Promise<Agent | null> {
  const skillsDir = AGENT_SPECS[agent].skillsDir(io);
  const { found } = await installed();
  return found.find((other) => !removing.includes(other) && AGENT_SPECS[other].skillsDir(io) === skillsDir) ?? null;
}

function reportHookRemoval(result: HookRemoveResult, configPath: string, io: CliIo, voice: AgentVoice): boolean {
  if (isFailure(result)) {
    voice.warn(configFailureText(result, configPath, io.cli.removeHookConfigFailed));
    return false;
  }
  voice.print(io.cli.manualHookRemoval[result](configPath));
  return true;
}

function configFailureText(failure: JsonConfigFailure, configPath: string, texts: CliMessages["installHookConfigFailed" | "removeHookConfigFailed"]): string {
  return failure.failed === "invalid" ? texts.invalid(configPath) : texts[failure.failed](configPath, failure.code);
}
