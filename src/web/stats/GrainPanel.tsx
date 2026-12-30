import type { ReactNode } from "react";
import { z } from "zod";
import type { GrainPeriods, ReportPeriod } from "../../core/api/contract";
import { useStoredValue } from "../ui/use-stored-value";
import { GRAIN_WINDOWS, GRAINS, type ChartId, type Grain, type GrainSeries } from "./charts/chart-style";
import { GrainToggle } from "./GrainToggle";
import { Panel } from "./Panel";
import { usePeriodCaption } from "./period-caption";

type GrainContent<T> = { grain: Grain; periods: T[]; range: ReportPeriod; title: string };
type GrainPanelProps<T> = GrainSeries<T> & {
  chart: ChartId;
  defaultGrain: Grain;
  windows: GrainPeriods;
  title: string | Record<Grain, string>;
  children: (props: GrainContent<T>) => ReactNode;
};

const STORAGE_PREFIX = "p-backlog.stats.grain.";

const STORED_GRAIN = z.enum(GRAINS);

export function GrainPanel<T>({ chart, defaultGrain, windows, title, children, ...series }: GrainPanelProps<T>) {
  const caption = usePeriodCaption();
  const [storedGrain, updateGrain] = useStoredValue(`${STORAGE_PREFIX}${chart}`, STORED_GRAIN);
  const grain = storedGrain ?? defaultGrain;
  const periodWindow = GRAIN_WINDOWS[grain];
  const reportPeriod = windows[periodWindow];
  const heading = typeof title === "string" ? title : title[grain];
  const toggle = <GrainToggle chart={chart} grain={grain} onChange={(next) => updateGrain(() => next)} />;
  return (
    <Panel title={heading} periodLabel={caption.of(periodWindow, reportPeriod)} aside={toggle}>
      {children({ grain, periods: series[periodWindow], range: reportPeriod, title: heading })}
    </Panel>
  );
}
