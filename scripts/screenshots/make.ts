import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LANGUAGES } from "../../src/core/i18n/language";
import { listPath, statsTabPath, taskPath } from "../../src/core/api/web-paths";
import { captureShots, startDemoServer, type Shot } from "./capture";
import { buildDemoBacklog, readDemoInputs } from "./demo-backlog";
import { ISOLATED_GIT_ENV } from "./demo-repo";

const REPO_ROOT = join(import.meta.dirname, "../..");
const DATA_DIR = join(REPO_ROOT, "docs/screenshots");
const PORT = Number(process.env.SCREENSHOTS_PORT ?? 4399);
const HERO_TASK = "holder-name";
const CODE_PROJECT = "shop-web";

Object.assign(process.env, ISOLATED_GIT_ENV);

for (const language of LANGUAGES) {
  const home = join(tmpdir(), "p-backlog-screenshots", language);
  const backlogRoot = join(home, "backlog");
  await rm(home, { recursive: true, force: true });
  await mkdir(join(home, ".claude"), { recursive: true });

  const { scenario, texts } = await readDemoInputs(DATA_DIR, language);
  const backlog = await buildDemoBacklog(scenario, texts, language, { home, backlogRoot }, REPO_ROOT);
  const width = 1280;
  const shots: Shot[] = [
    { name: "tasks", path: listPath() },
    { name: "board", path: `${listPath()}?status=backlog,in-progress,blocked,done&view=board`, viewport: { width: 1440, height: 712 } },
    { name: "task", path: taskPath(undefined, backlog.idOf(HERO_TASK)), viewport: { width, height: 1234 } },
    { name: "stats", path: statsTabPath("overview"), viewport: { width, height: 1215 } },
    { name: "effect", path: statsTabPath("effect"), viewport: { width, height: 1085 } },
    { name: "code", path: statsTabPath("code", CODE_PROJECT), viewport: { width, height: 1000 } },
    { name: "quality", path: statsTabPath("quality"), viewport: { width, height: 930 } },
  ];

  const server = await startDemoServer(REPO_ROOT, home, backlogRoot, PORT);
  try {
    const files = await captureShots(server.origin, language, shots, join(DATA_DIR, language));
    console.log(files.join("\n"));
  } finally {
    await server.stop();
  }
}
