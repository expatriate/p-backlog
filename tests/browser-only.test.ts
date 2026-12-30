import { join } from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { makeTempDir, writeFiles } from "../src/core/store/testing/temp-dirs";

it.each(["node:sqlite", "fs/promises"])("сборка веб-клиента отклоняет импорт %s", async (id) => {
  const root = await makeTempDir();
  await writeFiles(root, { "main.ts": `import "${id}";` });
  const bundle = build({
    configFile: join(import.meta.dirname, "../vite.config.ts"),
    logLevel: "silent",
    build: { write: false, rolldownOptions: { input: join(root, "main.ts") } },
  });

  await expect(bundle).rejects.toThrow(`${id} is a Node module and cannot run in the browser`);
});
