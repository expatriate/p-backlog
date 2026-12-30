import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PORT } from "../src/core/server-address";
import { systemdUnit } from "../src/cli/service/systemd";

const unitDir = mkdtempSync(join(tmpdir(), "p-backlog-systemd-"));
const unitFile = join(unitDir, "p-backlog.service");
writeFileSync(
  unitFile,
  systemdUnit({
    home: "/home/ci",
    env: { PATH: "/usr/bin:/bin" },
    backlogRoot: "/home/ci/backlog",
    port: DEFAULT_PORT,
    nodePath: process.execPath,
    cliPath: join(import.meta.dirname, "..", "dist", "cli.js"),
  }),
);
process.stdout.write(unitFile);
