import { z } from "zod";
import { isFailure } from "../failure";
import { readJsonConfig, writeJsonConfig, type ConfigFile, type JsonConfigFailure } from "./json-config";

export type HookInstallResult = "added" | "exists" | "updated" | JsonConfigFailure;

export type HookRemoveResult = "removed" | "absent" | JsonConfigFailure;

export type IsOurHook = (hook: unknown) => boolean;

export type OurHook = { isOurs: IsOurHook; isCurrent: IsOurHook };

export function guardedPosixCommand(backlogArgs: string): string {
  return `command -v backlog >/dev/null && backlog ${backlogArgs} || true`;
}

export function commandOfHook(hook: unknown): string | undefined {
  const command = typeof hook === "object" && hook !== null ? (hook as { command?: unknown }).command : undefined;
  return typeof command === "string" ? command : undefined;
}

const stopGroupSchema = z.object({ hooks: z.array(z.unknown()).optional() }).passthrough();
const groupedConfigSchema = z
  .object({
    hooks: z
      .object({ Stop: z.array(stopGroupSchema).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

type StopGroup = z.infer<typeof stopGroupSchema>;

type GroupedConfig = z.infer<typeof groupedConfigSchema>;

type StopHookSlots = { lists: unknown[][]; append: (hook: object) => void; removeEmpty?: () => void };

function refreshOurHook(lists: unknown[][], hook: object, { isOurs, isCurrent }: OurHook): "exists" | "updated" | "missing" {
  const ours = lists.flatMap((list) => list.flatMap((entry, index) => (isOurs(entry) ? [{ list, index, entry }] : [])));
  const current = ours.find(({ entry }) => isCurrent(entry));
  if (current && ours.length === 1) return "exists";
  const keep = current ?? ours[0];
  if (!keep) return "missing";
  if (!current) keep.list[keep.index] = { ...(keep.entry as object), shell: undefined, ...hook };
  for (const slot of ours.toReversed()) if (slot !== keep) slot.list.splice(slot.index, 1);
  return "updated";
}

export async function addStopHookIn<T>(file: ConfigFile, schema: z.ZodType<T>, slotsOf: (config: T) => StopHookSlots, hook: object, ourHook: OurHook): Promise<HookInstallResult> {
  const read = await readJsonConfig(file.path, schema);
  if (!("config" in read)) return read;
  const slots = slotsOf(read.config);
  const refreshed = refreshOurHook(slots.lists, hook, ourHook);
  if (refreshed === "exists") return "exists";
  if (refreshed === "missing") slots.append(hook);
  else slots.removeEmpty?.();
  const written = await writeJsonConfig(file, read.config);
  if (isFailure(written)) return written;
  return refreshed === "missing" ? "added" : "updated";
}

export async function removeStopHookIn<T>(file: ConfigFile, schema: z.ZodType<T>, removeOurs: (config: T) => boolean): Promise<HookRemoveResult> {
  const read = await readJsonConfig(file.path, schema);
  if (!("config" in read)) return read;
  if (!removeOurs(read.config)) return "absent";
  const written = await writeJsonConfig(file, read.config);
  return isFailure(written) ? written : "removed";
}

export function addGroupedStopHook(file: ConfigFile, hook: object, ourHook: OurHook): Promise<HookInstallResult> {
  return addStopHookIn(file, groupedConfigSchema, groupedSlots, hook, ourHook);
}

function groupedSlots(config: GroupedConfig): StopHookSlots {
  const hooks = (config.hooks ??= {});
  const stopGroups = (hooks.Stop ??= []);
  const lists = stopGroups.flatMap((group) => (group.hooks?.length ? [group.hooks] : []));
  return {
    lists,
    append: (hook) => stopGroups.push({ hooks: [hook] }),
    removeEmpty: () => {
      const removed = new Set(lists.filter((list) => list.length === 0));
      hooks.Stop = stopGroups.filter((group) => !group.hooks || !removed.has(group.hooks));
    },
  };
}

export function removeGroupedStopHook(file: ConfigFile, isOurs: IsOurHook): Promise<HookRemoveResult> {
  return removeStopHookIn(file, groupedConfigSchema, (config) => {
    const hooks = config.hooks;
    if (hooks?.Stop === undefined || !hooks.Stop.some((group) => hasOurHook(group, isOurs))) return false;
    const kept = hooks.Stop.flatMap((group): StopGroup[] => {
      if (!hasOurHook(group, isOurs)) return [group];
      const others = (group.hooks ?? []).filter((hook) => !isOurs(hook));
      return others.length > 0 ? [{ ...group, hooks: others }] : [];
    });
    if (kept.length > 0) hooks.Stop = kept;
    else delete hooks.Stop;
    return true;
  });
}

function hasOurHook(group: StopGroup, isOurs: IsOurHook): boolean {
  return group.hooks?.some(isOurs) ?? false;
}
