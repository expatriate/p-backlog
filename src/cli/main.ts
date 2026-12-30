import { mebibytesOf } from "../core/api/memory";
import { BYTES_PER_KIBIBYTE } from "../core/numbers";
import { errorText, hasAnyErrorCode, hasErrorCode } from "../core/errors";
import { SERVE_COMMAND_NAME } from "../core/serve-command";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatLocalIso } from "../core/model/dates";
import { appendRun } from "../core/store/runs";
import { resolveBacklogRoot } from "../core/store/paths";
import { readLanguageOrLocale } from "../core/store/settings";
import { suppressSqliteExperimentalWarning } from "../core/sqlite-warning";
import { hostCliEnv } from "./host-env";
import { tidyAfterCommand } from "./housekeeping";
import { cliMessages } from "./messages";
import { commandName, runCli } from "./run";

suppressSqliteExperimentalWarning();

function alreadyReportedByRunCli(): void {}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

const home = homedir();
const backlogRoot = resolveBacklogRoot(process.env, home);
const cliPath = fileURLToPath(import.meta.url);
const packageRoot = resolve(dirname(cliPath), "..");
const argv = process.argv.slice(2);
const warn = (line: string): void => void process.stderr.write(`${line}\n`);
const CLOSED_READER_CODES = ["EPIPE", "EOF"];

for (const output of [process.stdout, process.stderr]) {
  output.on("error", (error) => {
    if (!hasAnyErrorCode(error, CLOSED_READER_CODES)) throw error;
  });
}

const exitCode = await runCli(argv, {
  cwd: process.cwd(),
  home,
  backlogRoot,
  packageRoot,
  ...hostCliEnv(),
  cliPath,
  stopProcess: (pid) => {
    try {
      process.kill(pid);
    } catch (error) {
      if (!hasErrorCode(error, "ESRCH")) throw error;
    }
  },
  env: process.env,
  now: () => new Date(),
  readStdin,
  print: (line) => process.stdout.write(`${line}\n`),
  warn,
});
process.exitCode = exitCode;

const command = commandName(argv);
if (command !== SERVE_COMMAND_NAME) {
  const run = {
    at: formatLocalIso(new Date()),
    command,
    cwd: process.cwd(),
    ms: Math.round(performance.now()),
    rssMb: mebibytesOf(process.resourceUsage().maxRSS * BYTES_PER_KIBIBYTE),
    exitCode,
  };
  const language = await readLanguageOrLocale(backlogRoot, process.env, alreadyReportedByRunCli);
  const messages = cliMessages(language);
  await appendRun(backlogRoot, run, (path, error) => warn(messages.runWarning(path, errorText(error)))).catch((error: unknown) => warn(messages.runNotRecorded(errorText(error))));
  await tidyAfterCommand({ backlogRoot, command, language, now: new Date(), warn });
}
