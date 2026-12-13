import { useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Revision } from "../../core/api/contract";
import { useBacklogApi } from "./backlog-api";
import { invalidateBacklogOnly, REVISIONED_KEYS, STATS_KEY } from "./query-keys";

export function useLiveUpdates(onOpen: () => void): void {
  const { openEvents } = useBacklogApi();
  const queryClient = useQueryClient();
  useEffect(() => {
    const stream = openEvents();
    const refreshReports = () => {
      for (const report of queryClient.getQueryCache().findAll({ queryKey: STATS_KEY })) void refreshReport(queryClient, report);
    };
    stream.addEventListener("change", (event) => {
      refreshReports();
      const revision = parseRevision(event.data);
      if (revision === null) {
        void invalidateBacklogOnly(queryClient);
        return;
      }
      for (const queryKey of REVISIONED_KEYS) void refreshIfBehind(queryClient, queryKey, revision);
    });
    stream.addEventListener("following", onOpen);
    stream.addEventListener("open", () => {
      refreshReports();
      void invalidateBacklogOnly(queryClient);
      onOpen();
    });
    return () => stream.close();
  }, [onOpen, openEvents, queryClient]);
}

async function refreshReport(queryClient: QueryClient, report: Query): Promise<void> {
  await Promise.allSettled([report.promise]);
  const filter = { queryKey: report.queryKey, exact: true };
  if (report.state.status === "error" && report.meta?.preloaded && report.getObserversCount() === 0) {
    queryClient.removeQueries({ ...filter, type: "inactive" });
    return;
  }
  await queryClient.invalidateQueries(filter, { cancelRefetch: false });
}

async function refreshIfBehind(queryClient: QueryClient, queryKey: readonly string[], revision: Revision): Promise<void> {
  await Promise.allSettled([queryClient.getQueryCache().find({ queryKey, exact: true })?.promise]);
  const known = queryClient.getQueryData<{ revision?: Revision }>(queryKey)?.revision;
  if (known === undefined || known.boot !== revision.boot || known.seq < revision.seq) await queryClient.invalidateQueries({ queryKey, exact: true });
}

function parseRevision(data: unknown): Revision | null {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return isRevision(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function isRevision(value: unknown): value is Revision {
  return typeof value === "object" && value !== null && "boot" in value && typeof value.boot === "string" && "seq" in value && typeof value.seq === "number";
}
