import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Hotspots } from "../../core/api/contract";
import { wholeFormatter } from "./value-format";
import { useLanguage, useMessages } from "../i18n";
import { tagLabel } from "../labels";
import { DEFAULT_FILTER, filterSearch } from "../app/list-params";
import rowStyles from "./PanelRows.module.css";
import { Panel, PanelNote } from "./Panel";
import { ShareBar } from "./ShareBar";
import styles from "./StatsPanels.module.css";

export function HotspotsPanel({ hotspots, listPath }: { hotspots: Hotspots; listPath: string }) {
  const { stats } = useMessages();
  return (
    <Panel title={stats.hotspots} periodLabel={stats.periodNow}>
      <div className={styles.columns}>
        <CountList title={stats.folders} empty={stats.noSourceFolders} items={hotspots.folders.map(({ label, count }) => ({ key: label, label: <code>{label}</code>, count }))} />
        <CountList
          title={stats.tags}
          empty={stats.noTags}
          items={hotspots.tags.map(({ tag, count }) => ({
            key: tag,
            label: <Link to={{ pathname: listPath, search: filterSearch({ ...DEFAULT_FILTER, tags: [tag] }) }}>{tagLabel(tag)}</Link>,
            count,
          }))}
        />
      </div>
    </Panel>
  );
}

function CountList({ title, empty, items }: { title: string; empty: string; items: { key: string; label: ReactNode; count: number }[] }) {
  const whole = wholeFormatter(useLanguage());
  const top = Math.max(1, ...items.map((item) => item.count));
  return (
    <div className={styles.countList}>
      <h3 className={rowStyles.subTitle}>{title}</h3>
      {items.length === 0 ? (
        <PanelNote>{empty}</PanelNote>
      ) : (
        <ul className={rowStyles.rows}>
          {items.map((item) => (
            <li key={item.key} className={rowStyles.countRow}>
              <span className={rowStyles.rowLabel}>{item.label}</span>
              <span className={rowStyles.rowValue}>{whole(item.count)}</span>
              <ShareBar share={item.count / top} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
