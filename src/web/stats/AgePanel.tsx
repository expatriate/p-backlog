import type { AgeBreakdown } from "../../core/api/contract";
import { PRIORITIES, type Priority } from "../../core/model/types";
import { sum } from "../../core/numbers";
import { wholeFormatter } from "./value-format";
import { useLanguage, useMessages } from "../i18n";
import { cx } from "../ui/cx";
import type { StatsMessages } from "./messages.ru";
import rowStyles from "./PanelRows.module.css";
import { Panel } from "./Panel";
import styles from "./StatsPanels.module.css";

const MOST_URGENT_FIRST = PRIORITIES.toReversed();

function priorityBreakdown(stats: StatsMessages, byPriority: Record<Priority, number>, whole: (n: number) => string): string {
  const parts = MOST_URGENT_FIRST.filter((priority) => byPriority[priority] > 0).map((priority) => `${stats.priorityCounts[priority]} ${whole(byPriority[priority])}`);
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

export function AgePanel({ age }: { age: AgeBreakdown }) {
  const { stats, core } = useMessages();
  const whole = wholeFormatter(useLanguage());
  const totals = age.buckets.map(({ bucket, byPriority }) => ({ bucket, total: sum(PRIORITIES.map((priority) => byPriority[priority])), byPriority }));
  const max = Math.max(1, ...totals.map(({ total }) => total));
  const summary = totals.map(({ bucket, total, byPriority }) => `${stats.ageBuckets[bucket]}: ${whole(total)}${priorityBreakdown(stats, byPriority, whole)}`).join("; ");

  return (
    <Panel title={stats.openAge} periodLabel={stats.periodNow}>
      <div role="img" aria-label={summary} className={styles.ageRows}>
        {totals.map(({ bucket, total, byPriority }) => (
          <div key={bucket} className={styles.ageRow} aria-hidden="true">
            <span className={styles.ageLabel}>{stats.ageBuckets[bucket]}</span>
            <span className={styles.ageTrack}>
              {PRIORITIES.map((priority) => (
                <span key={priority} className={cx(styles.ageSegment, styles[priority])} style={{ width: `${(byPriority[priority] / max) * 100}%` }} />
              ))}
            </span>
            <span className={rowStyles.rowValue}>{whole(total)}</span>
          </div>
        ))}
      </div>
      <p className={styles.legend}>
        {MOST_URGENT_FIRST.map((priority) => (
          <span key={priority} className={cx(styles.legendItem, styles[priority])}>
            {core.priorityLabel(priority)}
          </span>
        ))}
      </p>
      <p className={cx(styles.alarm, age.urgentStale > 0 && styles.alarmOn)}>{stats.urgentStale(age.urgentStale)}</p>
    </Panel>
  );
}
