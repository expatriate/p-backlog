import type { ReactNode } from "react";
import { formatNumber } from "../../core/i18n/format";
import { useLanguage, useMessages } from "../i18n";
import { cx } from "../ui/cx";
import styles from "./StatsTable.module.css";

export type StatsTableRow = { key: string; cells: ReactNode[]; tone?: "child" | "total" | undefined };

export function StatsTable({ label, head, rows }: { label: string; head: string[]; rows: StatsTableRow[] }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const dense = head.length > 3;
  const cellText = (cell: ReactNode) => (typeof cell === "number" ? formatNumber(language, cell) : cell);
  return (
    <div className={styles.scroll} data-quiet-scrollbar tabIndex={0} role="region" aria-label={stats.tableLabel(label)}>
      <table className={cx(styles.table, dense && styles.dense)} role="table">
        <thead role="rowgroup">
          <tr role="row">
            {head.map((title) => (
              <th key={title} scope="col" role="columnheader">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={row.key} className={row.tone && styles[row.tone]} role="row">
              {row.cells.map((cell, index) =>
                index === 0 ? (
                  <th key={head[index]} scope="row" role="rowheader">
                    {cellText(cell)}
                  </th>
                ) : (
                  <td key={head[index]} role="cell">
                    {dense && (
                      <span className={styles.cellLabel} aria-hidden="true">
                        {head[index]}
                      </span>
                    )}
                    <span>{cellText(cell)}</span>
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
