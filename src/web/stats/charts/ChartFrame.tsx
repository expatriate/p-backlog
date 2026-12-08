import { useId, type CSSProperties, type ReactElement, type RefCallback } from "react";
import { ResponsiveContainer } from "recharts";
import { cx } from "../../ui/cx";
import styles from "./ChartFrame.module.css";

type LegendShape = "bar" | "line" | "dashed" | "hatch";
export type Swatch = { shape: LegendShape; color: string };
type LegendItem = { label: string } & Swatch;

const INITIAL_DIMENSION = { width: 360, height: 256 };

type ChartFrameProps = { summary: string; legend: LegendItem[]; liveRegion: RefCallback<HTMLElement>; children: ReactElement };

export function ChartFrame({ summary, legend, liveRegion, children }: ChartFrameProps) {
  const summaryId = useId();
  return (
    <figure className={styles.frame} aria-labelledby={summaryId}>
      <p ref={liveRegion} role="status" className="visually-hidden" />
      <div className={styles.plot}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={INITIAL_DIMENSION}>
          {children}
        </ResponsiveContainer>
      </div>
      <figcaption className={styles.caption}>
        {legend.length > 0 && (
          <div className={styles.legend}>
            {legend.map((item) => (
              <span key={item.label} className={styles.legendItem}>
                <SwatchMark shape={item.shape} color={item.color} />
                {item.label}
              </span>
            ))}
          </div>
        )}
        <p id={summaryId} className={styles.summary}>
          {summary}
        </p>
      </figcaption>
    </figure>
  );
}

export function SwatchMark({ shape, color }: Swatch) {
  return <span className={cx(styles.swatch, styles[shape])} style={{ "--swatch": color } as CSSProperties} aria-hidden="true" />;
}
