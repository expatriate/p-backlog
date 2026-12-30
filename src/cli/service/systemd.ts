import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { portNumber } from "../../core/server-address";
import { fileExists } from "../../core/store/fs-utils";
import type { CliEnv } from "../io";
import { SERVE_COMMAND_NAME } from "../../core/serve-command";
import { numberRecordedIn, serviceEnvironment, type ServiceContext, type ServiceLaunch, type ServiceManager, type ServiceOutcome } from "./service";

const SERVICE_NAME = "p-backlog";
const UNIT = `${SERVICE_NAME}.service`;

function quoted(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
}

function quotedArgument(value: string): string {
  return quoted(value).replaceAll("$", () => "$$");
}

export function systemdUnit(launch: ServiceLaunch): string {
  const environment = Object.entries(serviceEnvironment(launch))
    .map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}\n`)
    .join("");
  return `[Unit]
Description=p-backlog web UI

[Service]
ExecStart=${quotedArgument(launch.nodePath)} ${quotedArgument(launch.cliPath)} ${SERVE_COMMAND_NAME}
${environment}Restart=on-failure

[Install]
WantedBy=default.target
`;
}

export async function systemdAvailable(exec: CliEnv["exec"]): Promise<boolean> {
  return (await exec("systemctl", ["--user", "show-environment"])).code === 0;
}

async function systemctlSteps(exec: CliEnv["exec"], steps: readonly (readonly string[])[]): Promise<ServiceOutcome> {
  for (const step of steps) {
    const args = ["--user", ...step];
    const { code, output } = await exec("systemctl", args);
    if (code !== 0) return { failed: ["systemctl", ...args].join(" "), code, output };
  }
  return "done";
}

export function systemdManager(context: ServiceContext): ServiceManager {
  const configHome = context.env.XDG_CONFIG_HOME;
  const config = configHome && isAbsolute(configHome) ? configHome : join(context.home, ".config");
  const file = join(config, "systemd/user", UNIT);
  return {
    file,
    logsHint: `journalctl --user -u ${SERVICE_NAME}`,
    async install(port) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, systemdUnit({ ...context, port }));
      return systemctlSteps(context.exec, [["daemon-reload"], ["enable", UNIT], ["restart", UNIT]]);
    },
    async uninstall() {
      if (!(await fileExists(file))) return "absent";
      const stopped = await systemctlSteps(context.exec, [["disable", "--now", UNIT]]);
      if (stopped !== "done") return stopped;
      await rm(file, { force: true });
      return systemctlSteps(context.exec, [["daemon-reload"]]);
    },
    async registered() {
      return (await fileExists(file)) && (await context.exec("systemctl", ["--user", "is-enabled", UNIT])).code === 0;
    },
    installedPort: () => numberRecordedIn(file, /^Environment="PORT=(\d+)"$/m, portNumber),
  };
}
