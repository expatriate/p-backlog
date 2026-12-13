import { focusManager, type Query, type QueryClient } from "@tanstack/react-query";
import { STATS_KEY } from "./query-keys";

function dayEnd({ state: { data } }: Query): number | undefined {
  return typeof data === "object" && data !== null && "dayEndsAt" in data && typeof data.dayEndsAt === "number" ? data.dayEndsAt : undefined;
}

export function reportDayEnded(query: Query): boolean {
  return (dayEnd(query) ?? Infinity) <= Date.now();
}

export function watchReportDay(client: QueryClient, onDayChange: () => void): () => void {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  const refresh = () => {
    let expired = false;
    for (const [end, timer] of timers) {
      if (end > Date.now()) continue;
      clearTimeout(timer);
      timers.delete(end);
      expired = true;
    }
    if (!expired) return;
    onDayChange();
    void client.invalidateQueries({ queryKey: STATS_KEY, predicate: reportDayEnded }, { cancelRefetch: false });
  };

  const schedule = (end: number) => {
    const wake = () => {
      if (end > Date.now()) schedule(end);
      else refresh();
    };
    timers.set(end, setTimeout(wake, Math.max(0, end - Date.now())));
  };

  const track = (query: Query) => {
    const end = dayEnd(query);
    if (end !== undefined && !timers.has(end)) schedule(end);
  };
  const cache = client.getQueryCache();
  cache.findAll({ queryKey: STATS_KEY }).forEach(track);
  const unsubscribeCache = cache.subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success") track(event.query);
  });
  const unsubscribeFocus = focusManager.subscribe((focused) => {
    if (focused) refresh();
  });
  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    unsubscribeCache();
    unsubscribeFocus();
  };
}
