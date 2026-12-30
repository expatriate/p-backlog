import { HOOK_STOP_COMMAND } from "../../core/hook-signature";
import type { ConfigFile } from "./json-config";
import { addGroupedStopHook, commandOfHook, guardedPosixCommand, removeGroupedStopHook, type HookInstallResult, type HookRemoveResult } from "./grouped-stop-hooks";

const POSIX_COMMAND = guardedPosixCommand(HOOK_STOP_COMMAND);
const POWERSHELL_COMMAND = "if (Get-Command backlog.cmd -ErrorAction SilentlyContinue) { backlog.cmd hook stop }";
const KNOWN_COMMANDS = [POSIX_COMMAND, POWERSHELL_COMMAND, "if (Get-Command backlog -ErrorAction SilentlyContinue) { $input | backlog hook stop }"];

type StopHook = { type: "command"; command: string; shell?: "powershell" };

export function claudeStopHookFor(platform: NodeJS.Platform): StopHook {
  return platform === "win32" ? { type: "command", shell: "powershell", command: POWERSHELL_COMMAND } : { type: "command", command: POSIX_COMMAND };
}

export function isOurClaudeStopHook(hook: unknown): boolean {
  const command = commandOfHook(hook);
  return command !== undefined && KNOWN_COMMANDS.includes(command);
}

export function addClaudeStopHook(settings: ConfigFile, platform: NodeJS.Platform): Promise<HookInstallResult> {
  const hook = claudeStopHookFor(platform);
  return addGroupedStopHook(settings, hook, {
    isOurs: isOurClaudeStopHook,
    isCurrent: (entry) => {
      const current = entry as Partial<StopHook>;
      return current.command === hook.command && current.shell === hook.shell && current.type === hook.type;
    },
  });
}

export function removeClaudeStopHook(settings: ConfigFile): Promise<HookRemoveResult> {
  return removeGroupedStopHook(settings, isOurClaudeStopHook);
}
