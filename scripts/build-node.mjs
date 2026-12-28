import { chmod, copyFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const { values } = parseArgs({ options: { outdir: { type: "string", default: "dist" } } });

await build({
  entryPoints: { cli: "src/cli/main.ts" },
  outdir: values.outdir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "warning",
});
await chmod(`${values.outdir}/cli.js`, 0o755);

const tasksDir = `${values.outdir}/orca-tasks`;
await build({
  entryPoints: ["src/orca/worker.ts"],
  outfile: `${tasksDir}/worker.mjs`,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  minify: true,
});
await copyFile("plugins/orca-tasks/orca-plugin.json", `${tasksDir}/orca-plugin.json`);
