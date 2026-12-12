import type { Hono } from "hono";
import { setImmediate, setTimeout } from "node:timers/promises";
import { STATS_REPORT_ROUTES, type StatsReportKind } from "../core/api/stats-routes";
import { errorText } from "../core/errors";
import { SECOND_MS } from "../core/model/dates";
import { browserOrigin } from "../core/server-address";
import type { ServerMessages } from "./messages";

type WarmupOptions = { port: number; signal: AbortSignal; warn: (line: string) => void; messages: ServerMessages };

const REPORT_GROUPS: StatsReportKind[][] = [["overview"], ["code", "effect"], ["signals"], ["quality"], ["cost"]];

export async function warmStats(app: Hono, { port, signal, warn, messages }: WarmupOptions): Promise<void> {
  const apiBase = `${browserOrigin(port)}/api`;
  const prepare = async (kind: StatsReportKind) => {
    const path = STATS_REPORT_ROUTES[kind];
    try {
      const response = await app.request(`${apiBase}${path}`);
      if (!response.ok) warn(messages.statsWarmupFailed(path, await response.text()));
    } catch (error) {
      warn(messages.statsWarmupFailed(path, errorText(error)));
    }
  };
  await setTimeout(SECOND_MS, undefined, { signal, ref: false }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });
  for (const group of REPORT_GROUPS) {
    if (signal.aborted) return;
    await Promise.all(group.map(prepare));
    await setImmediate();
  }
}
