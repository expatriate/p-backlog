import type { Hono } from "hono";
import { onTestFinished } from "vitest";
import type { CodeSource } from "../../core/code/code-source";
import type { Language } from "../../core/i18n/language";
import type { Task } from "../../core/model/types";
import { loadBacklog } from "../../core/store/load";
import { readLanguageOrLocale, writeSettings } from "../../core/store/settings";
import { makeTempDir, projectFile, taskFile, writeFiles } from "../../core/store/testing/temp-dirs";
import { createStatsCodeSource } from "../stats-api";
import { createApp } from "../app";
import { createMemorySampler, type MemorySampler } from "../memory-sampler";
import { createUsageScanner, type UsageScanner } from "../usage-scanner";
import type { ChangeFeed } from "../change-feed";
import { makeTestChangeFeed } from "./change-feed";
import { failOnPathError } from "../../core/store/testing/path-errors";

const TEST_HOST = "localhost:4317";
export const TEST_NOW = new Date("2026-09-18T12:00:00Z");

export type TestAppOptions = { now?: () => Date; staticDir?: string; transcriptsDir?: string; language?: Language; codeSource?: CodeSource };

export type TestApp = {
  root: string;
  app: Hono;
  usage: UsageScanner;
  memory: MemorySampler;
  changes: ChangeFeed;
  emitChange: (paths?: readonly string[]) => Promise<void>;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  json: (path: string, method: "POST" | "PATCH" | "DELETE", body: unknown) => Promise<Response>;
  taskOnDisk: (id: string) => Promise<Task>;
  taskVersion: (id: string) => Promise<string>;
};

export async function makeTestApp(files: Record<string, string>, options: TestAppOptions = {}): Promise<TestApp> {
  const root = await makeTempDir();
  await writeFiles(root, files);
  await writeSettings(root, { language: options.language ?? "ru" }, failOnPathError);

  const { changes, emitChange } = makeTestChangeFeed();

  const now = options.now ?? (() => TEST_NOW);
  const usage = createUsageScanner({ root, claudeProjectsDir: options.transcriptsDir ?? (await makeTempDir()), warn: async () => undefined, now });
  const memory = createMemorySampler();

  const codeSource = options.codeSource ?? createStatsCodeSource(root, root, async () => undefined);
  const app = createApp({
    root,
    readLanguage: () =>
      readLanguageOrLocale(root, {}, (error) => {
        throw error;
      }),
    changes,
    allowedHosts: new Set([TEST_HOST]),
    home: root,
    statsServices: { usage, memory, codeSource, warn: async () => undefined },
    staticDir: options.staticDir,
    now,
  });

  const taskOnDisk = async (id: string): Promise<Task> => {
    const task = (await loadBacklog(root)).tasks.find((candidate) => candidate.id === id);
    if (!task) throw new Error(`нет задачи ${id}`);
    return task;
  };

  const inFlight = new Set<Promise<Response>>();
  const request = (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = Promise.resolve(app.request(`http://${TEST_HOST}${path}`, { ...init, headers: { host: TEST_HOST, ...init.headers } }));
    const settle = () => void inFlight.delete(response);
    inFlight.add(response);
    response.then(settle, settle);
    return response;
  };

  onTestFinished(async () => {
    await changes.close();
    await Promise.allSettled(inFlight);
    await codeSource.drain();
    await usage.stop();
    memory.stop();
  });

  return {
    root,
    app,
    usage,
    memory,
    changes,
    emitChange: (paths = [root]) => emitChange(paths),
    request,
    json: (path, method, body) => request(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    taskOnDisk,
    taskVersion: async (id) => (await taskOnDisk(id)).version,
  };
}

export const SAMPLE_FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile("SPA-1", "priority: high\ntags: [upload]\n"),
  "spa/SPA-2.md": taskFile("SPA-2", "blockedBy: [SPA-1]\n"),
  "spa/SPA-3.md": taskFile("SPA-3", "type: epic\n"),
  "spa/broken.md": "не задача",
  "torg-io/project.md": projectFile("TI"),
  "torg-io/TI-1.md": taskFile("TI-1"),
};
