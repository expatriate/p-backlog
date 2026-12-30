import { contentVersion } from "../../core/store/fs-utils";
import { formatDayMonth } from "../../core/i18n/format";
import { staleLowTasks, STALE_LOW_DAYS } from "../../core/model/query";
import { indexOfLoaded, loadBacklog } from "../../core/store/load";
import type { CliCommand } from "../command";
import { EXIT, parseOptions, type CliIo, type ExitCode } from "../io";
import { applyAll } from "../apply-all";
import { cliMessages } from "../messages";
import { resolveScope, SCOPE_OPTIONS } from "../scope-options";
import { taskWriter } from "../task-write";

export const pruneCommand: CliCommand = {
  name: "prune",
  usage: (language) => [cliMessages(language).pruneUsage(STALE_LOW_DAYS)],
  run: runPrune,
};

async function runPrune(args: string[], io: CliIo): Promise<ExitCode> {
  const values = parseOptions(io.language, args, { ...SCOPE_OPTIONS, apply: { type: "string" } });

  const loaded = await loadBacklog(io.backlogRoot);
  const scope = resolveScope(loaded, io, values);
  if (scope === null) return EXIT.notFound;
  const { activeIds } = scope;
  const stale = staleLowTasks(
    loaded.tasks.filter((task) => activeIds.includes(task.projectId)),
    io.now(),
  );
  if (stale.length === 0 && values.apply === undefined) {
    io.print(io.cli.noStaleTasks);
    return EXIT.ok;
  }
  const token = contentVersion(JSON.stringify(stale.map(({ path, version }) => [path, version])));
  if (values.apply === undefined) {
    for (const task of stale) io.print(io.cli.staleTaskLine(task.id, task.title, formatDayMonth(io.language, new Date(task.created))));
    const scopeArgs = values["all-projects"] ? " --all-projects" : projectOption(values.project);
    io.print(io.cli.cancelStaleHint(`backlog prune${scopeArgs} --apply ${token}`));
    return EXIT.ok;
  }

  if (stale.length === 0 || values.apply !== token) {
    io.warn(io.cli.stalePreviewChanged);
    return EXIT.refused;
  }

  const write = taskWriter(io, indexOfLoaded(loaded));
  return applyAll(stale, async (task) => {
    const written = await write(task, { status: "cancelled" }, { closure: { resolution: "obsolete", reason: io.cli.pruneReason(STALE_LOW_DAYS) } });
    if (!written.ok) return written.exitCode;
    io.print(io.cli.taskCancelled(task.id));
    return EXIT.ok;
  });
}

function projectOption(project: string | undefined): string {
  if (project === undefined) return "";
  return /^[a-z0-9._-]+$/i.test(project) ? ` --project ${project}` : ` --project='${project.replaceAll("'", "'\\''")}'`;
}
