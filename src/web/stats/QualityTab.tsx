import { useParams } from "react-router";
import type { QualityReport } from "../../core/api/contract";
import { useStatsReport } from "../app/queries";
import { AccuracyPanels, CategoriesPanel, GraphPanel, OriginPanel } from "./QualityPanels";
import layout from "./StatsLayout.module.css";
import { StatsTabState } from "./StatsTabState";

export function QualityTab() {
  const { projectId } = useParams();
  const quality = useStatsReport("quality", projectId);
  return <StatsTabState query={quality}>{(report) => <Quality report={report} />}</StatsTabState>;
}

function Quality({ report }: { report: QualityReport }) {
  return (
    <>
      <AccuracyPanels report={report} />
      <GraphPanel graph={report.graph} period={report.periods.weeks} />
      <div className={layout.pair}>
        <CategoriesPanel rows={report.categories} period={report.periods.weeks} />
        <OriginPanel found={report.found} branches={report.branches} period={report.periods.weeks} />
      </div>
    </>
  );
}
