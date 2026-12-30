import { useRef } from "react";
import { useStatusFocus } from "../ui/use-status-focus";
import type { MemorySample } from "../../core/api/contract";
import { useMemorySamples } from "../app/queries";
import { RequestFailure } from "../app/RequestFailure";
import { useMessages } from "../i18n";
import { SampleChart } from "./charts/PeriodChart";
import type { SeriesEntry } from "./charts/series";
import { Panel, PanelNote } from "./Panel";
import { NO_VALUE } from "../labels";

const RSS = "var(--chart-line-bright)";
const HEAP = "var(--chart-line-blue)";

export function MemoryPanel() {
  const { stats } = useMessages();
  const series: SeriesEntry<MemorySample>[] = [
    { key: "rssMb", label: stats.processMemory, shape: "line", color: RSS, format: stats.mebibytes },
    { key: "heapUsedMb", label: stats.jsHeap, shape: "dashed", color: HEAP, format: stats.mebibytes },
  ];
  const memory = useMemorySamples();
  const heading = useRef<HTMLHeadingElement>(null);
  const { status, keepFocus } = useStatusFocus(memory.error === null, heading);
  const samples = memory.data.samples;
  const current = samples.at(-1)?.rssMb ?? null;
  const max = samples.length === 0 ? null : Math.max(...samples.map((sample) => sample.rssMb));
  const mebibytes = (value: number | null) => (value === null ? NO_VALUE : stats.mebibytes(value));
  return (
    <Panel title={stats.serverMemory} headingRef={heading}>
      <PanelNote>{stats.memoryRestartNote}</PanelNote>
      {memory.error !== null && (
        <div ref={status} role="status" tabIndex={-1}>
          <RequestFailure
            error={memory.error}
            onRetry={() => {
              keepFocus();
              return memory.refetch();
            }}
          />
        </div>
      )}
      <SampleChart name={stats.serverMemory} summary={stats.memorySummary(mebibytes(current), mebibytes(max))} data={samples} series={series} axes={{ left: { tickFormatter: stats.mebibytes } }} />
    </Panel>
  );
}
