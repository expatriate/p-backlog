import { useQueryClient, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";
import type { BacklogChange, MemorySamplesResponse, Revision } from "../../core/api/contract";
import { SECOND_MS } from "../../core/model/dates";
import { parseChange, parseRevision } from "../api/revision";
import { reportDayEnded, watchReportDay } from "./report-day";
import { useBacklogApi } from "./backlog-api";
import { STATS_STALE_MS } from "./queries";
import { invalidateBacklogOnly, MEMORY_SAMPLES_KEY, PROJECTS_KEY, REVISIONED_KEYS, STATS_KEY } from "./query-keys";

const DAY_RECONNECT_WINDOW_MS = 5 * SECOND_MS;

export function useLiveUpdates(onOpen: () => void): void {
  const { openEvents } = useBacklogApi();
  const queryClient = useQueryClient();
  useEffect(() => {
    const stream = openEvents();
    let dayRefresh = -Infinity;
    const stopClock = watchReportDay(queryClient, () => {
      dayRefresh = Date.now();
    });
    let connected = false;
    let previous: Revision | null = null;
    const opened = () => {
      connected = true;
      onOpen();
    };
    const refreshReports = (revision: Revision | null, change: BacklogChange | null = null) => {
      for (const report of queryClient.getQueryCache().findAll({ queryKey: STATS_KEY })) {
        if (change && unaffected(report, change, previous)) continue;
        const kind = report.queryKey[1];
        const backlogOnly = kind === "overview" || kind === "signals";
        const justRefreshed = report.state.dataUpdatedAt >= dayRefresh && Date.now() - dayRefresh < DAY_RECONNECT_WINDOW_MS;
        const useRevision = !connected || backlogOnly || reportDayEnded(report) || justRefreshed;
        void refreshReport(queryClient, report, useRevision ? revision : null);
      }
    };
    stream.addEventListener("change", (event) => {
      const revision = parseChange(event.data);
      refreshReports(null, revision);
      previous = revision;
      if (revision === null) {
        void invalidateBacklogOnly(queryClient);
        return;
      }
      for (const queryKey of REVISIONED_KEYS) void refreshIfBehind(queryClient, queryKey, revision);
    });
    stream.addEventListener("following", opened);
    stream.addEventListener("ready", (event) => {
      const revision = parseRevision(event.data);
      previous = revision;
      refreshReports(revision);
      dayRefresh = -Infinity;
      for (const key of REVISIONED_KEYS) void refreshIfBehind(queryClient, key, connected && key === PROJECTS_KEY ? null : revision);
      void refreshMemoryAfterRestart(queryClient, revision);
      opened();
    });
    return () => {
      stopClock();
      stream.close();
    };
  }, [onOpen, openEvents, queryClient]);
}

async function refreshReport(queryClient: QueryClient, report: Query, revision: Revision | null): Promise<void> {
  await Promise.allSettled([report.promise]);
  if (revision && report.state.status === "success" && !reportDayEnded(report) && !report.isStaleByTime(STATS_STALE_MS) && isCurrent(queryClient, report.queryKey, revision)) return;
  const filter = { queryKey: report.queryKey, exact: true };
  if (report.state.status === "error" && report.meta?.preloaded && report.getObserversCount() === 0) {
    queryClient.removeQueries({ ...filter, type: "inactive" });
    return;
  }
  await queryClient.invalidateQueries(filter, { cancelRefetch: false });
}

async function refreshMemoryAfterRestart(queryClient: QueryClient, revision: Revision | null): Promise<void> {
  const filter = { queryKey: MEMORY_SAMPLES_KEY, exact: true };
  const memory = queryClient.getQueryCache().find(filter);
  if (!memory) return;
  await Promise.allSettled([memory.promise]);
  if (revision && queryClient.getQueryData<MemorySamplesResponse>(MEMORY_SAMPLES_KEY)?.boot === revision.boot) return;
  await queryClient.invalidateQueries(filter);
}

async function refreshIfBehind(queryClient: QueryClient, queryKey: readonly string[], revision: Revision | null): Promise<void> {
  const filter = { queryKey, exact: true };
  await Promise.allSettled([queryClient.getQueryCache().find(filter)?.promise]);
  if (revision && queryClient.getQueryState(queryKey)?.status === "success" && isCurrent(queryClient, queryKey, revision)) return;
  await queryClient.invalidateQueries(filter);
}

function isCurrent(queryClient: QueryClient, queryKey: QueryKey, revision: Revision): boolean {
  const known = queryClient.getQueryData<{ revision?: Revision }>(queryKey)?.revision;
  return known?.boot === revision.boot && known.seq >= revision.seq;
}

function unaffected(report: Query, change: BacklogChange, previous: Revision | null): boolean {
  const [, kind, scope] = report.queryKey;
  if (kind === "effect" || kind === "cost" || !change.projectIds) return false;
  if (!scope || typeof scope !== "object" || !("projectId" in scope) || typeof scope.projectId !== "string") return false;
  const last = previous ?? reportRevision(report);
  return last?.boot === change.boot && change.seq === last.seq + 1 && !change.projectIds.includes(scope.projectId);
}

function reportRevision(report: Query): Revision | undefined {
  return (report.state.data as { revision?: Revision } | undefined)?.revision;
}
