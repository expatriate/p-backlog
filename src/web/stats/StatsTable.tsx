import type { ReactNode } from "react";
import { formatNumber } from "../../core/i18n/format";
import { useLanguage, useMessages } from "../i18n";
import { cx } from "../ui/cx";
import styles from "./StatsTable.module.css";

export type StatsTableRow<Column extends string> = { key: string; cells: Record<Column, ReactNode>; tone?: "child" | "total" | undefined };

export function StatsTable<Column extends string>({ label, head, rows }: { label: string; head: Record<Column, string>; rows: StatsTableRow<NoInfer<Column>>[] }) {
  const { stats } = useMessages();
  const language = useLanguage();
  const columns = Object.keys(head) as Column[];
  const dense = columns.length > 3;
  const cellText = (cell: ReactNode) => (typeof cell === "number" ? formatNumber(language, cell) : cell);
  return (
    <div className={styles.scroll} data-quiet-scrollbar tabIndex={0} role="region" aria-label={stats.tableLabel(label)}>
      <table className={cx(styles.table, dense && styles.dense)} role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column} scope="col" role="columnheader">
                {head[column]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={row.key} className={row.tone && styles[row.tone]} role="row">
              {columns.map((column) =>
                column === "label" ? (
                  <th key={column} scope="row" role="rowheader">
                    {cellText(row.cells[column])}
                  </th>
                ) : (
                  <td key={column} role="cell">
                    {dense && (
                      <span className={styles.cellLabel} aria-hidden="true">
                        {head[column]}
                      </span>
                    )}
                    <span>{cellText(row.cells[column])}</span>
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
