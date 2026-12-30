import { useId, type ReactNode, type Ref } from "react";
import caption from "./Caption.module.css";
import styles from "./Panel.module.css";

export function Panel({ title, periodLabel, headingRef, aside, children }: { title: string; headingRef?: Ref<HTMLHeadingElement>; periodLabel?: string | undefined; aside?: ReactNode; children: ReactNode }) {
  const titleId = useId();
  const periodId = useId();
  return (
    <section className={styles.panel} aria-labelledby={titleId} aria-describedby={periodLabel === undefined ? undefined : periodId}>
      <div className={styles.head}>
        <div className={styles.heading}>
          <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined} id={titleId} className={styles.title}>
            {title}
          </h2>
          {periodLabel !== undefined && (
            <p id={periodId} className={caption.caption}>
              {periodLabel}
            </p>
          )}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function PanelNote({ children }: { children: ReactNode }) {
  return <p className={caption.caption}>{children}</p>;
}
