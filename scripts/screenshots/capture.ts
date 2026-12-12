import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Page } from "@playwright/test";
import sharp from "sharp";
import type { Language } from "../../src/core/i18n/language";
import { localeOf } from "../../src/core/i18n/language";
import { serverResponds } from "../../src/cli/service/server-probe";
import { loopbackOrigin } from "../../src/core/server-address";
import { DAY_MS } from "../../src/core/model/dates";
import { SERVE_COMMAND_NAME } from "../../src/core/serve-command";
import { SEEN_TASKS_STORAGE_KEY } from "../../src/web/list/use-seen-tasks";
import { PORT_GUARD_ENV } from "../port-guard/config";

export type Shot = { name: string; path: string; viewport?: { width: number; height: number } };

type DemoServer = { origin: string; stop: () => Promise<void> };

const DESKTOP = { width: 1280, height: 800 };
const SERVER_START_TIMEOUT_MS = 20_000;
const SERVER_POLL_MS = 200;
const SERVER_PROBE_TIMEOUT_MS = 1000;
const RETINA_SCALE = 2;
const CHART_SETTLE_MS = 1500;
const SEEN_SINCE_DAYS = 1;
const QUANTIZED_PNG = { palette: true, dither: 0, quality: 90, effort: 10, compressionLevel: 9 } as const;

export async function startDemoServer(repoRoot: string, home: string, backlogRoot: string, port: number): Promise<DemoServer> {
  const origin = loopbackOrigin(port);
  if (await serverResponds(origin, SERVER_PROBE_TIMEOUT_MS)) throw new Error(`Port ${port} is already taken; set SCREENSHOTS_PORT to a free port`);
  const child: ChildProcess = spawn(process.execPath, [join(repoRoot, "dist/cli.js"), SERVE_COMMAND_NAME, "--port", String(port)], {
    env: { PATH: process.env.PATH, HOME: home, BACKLOG_DIR: backlogRoot, CLAUDE_CONFIG_DIR: join(home, ".claude"), PORT: String(port), ...PORT_GUARD_ENV },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (!(await serverResponds(origin, SERVER_PROBE_TIMEOUT_MS))) {
    if (Date.now() > deadline || child.exitCode !== null) {
      await stop();
      throw new Error(`The demo server did not start on ${origin}`);
    }
    await sleep(SERVER_POLL_MS);
  }
  return { origin, stop };
}

export async function captureShots(origin: string, language: Language, shots: readonly Shot[], outDir: string): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const browser = await chromium.launch();
  const files: string[] = [];
  try {
    for (const shot of shots) {
      const context = await browser.newContext({
        viewport: shot.viewport ?? DESKTOP,
        deviceScaleFactor: RETINA_SCALE,
        colorScheme: "dark",
        locale: localeOf(language),
        reducedMotion: "reduce",
      });
      await context.addInitScript(({ key, since }) => window.localStorage.setItem(key, JSON.stringify({ since, ids: [] })), { key: SEEN_TASKS_STORAGE_KEY, since: Date.now() - SEEN_SINCE_DAYS * DAY_MS });
      const page = await context.newPage();
      await page.goto(`${origin}${shot.path}`);
      await settle(page);
      const file = join(outDir, `${shot.name}.png`);
      await sharp(await page.screenshot())
        .png(QUANTIZED_PNG)
        .toFile(file);
      files.push(file);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return files;
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  await page.locator("main").first().waitFor();
  await page.waitForFunction(() => document.querySelector("[aria-busy='true']") === null);
  await sleep(CHART_SETTLE_MS);
}
