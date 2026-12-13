import { useRef, type RefObject } from "react";
import { statsTabPath } from "../../core/api/web-paths";
import { Link, Outlet, useParams } from "react-router";
import { useProjects, useStatsReport } from "../app/queries";
import { projectNameOf, scopeNote } from "../app/scope";
import { useMessages } from "../i18n";
import { cx } from "../ui/cx";
import { Notice } from "../ui/Notice";
import { PageHeading } from "../ui/Page";
import { useDocumentTitle } from "../ui/use-document-title";
import { STATS_TABS } from "./stats-tabs";
import { usePendingStatsTab, useStatsTab } from "./use-stats-tab";
import styles from "./StatsPage.module.css";

export type StatsOutletContext = { heading: RefObject<HTMLHeadingElement | null> };

export function StatsPage() {
  const { projectId } = useParams();
  const projects = useProjects();
  const signals = useStatsReport("signals", projectId);
  const { app, core, stats } = useMessages();
  const scopeName = projectId === undefined ? stats.projects : projectNameOf(projects.data, projectId);
  const heading = stats.heading(scopeName);
  const active = useStatsTab() ?? STATS_TABS[0];
  const pending = usePendingStatsTab(projectId);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const docTitle = stats.docTitle(active.key === "overview" ? heading : `${stats.tabs[active.key]} · ${heading}`);

  useDocumentTitle(docTitle);

  const alerts = signals.data?.signals ?? [];

  return (
    <main id="content" tabIndex={-1} className={styles.page} data-quiet-scrollbar aria-busy={pending !== undefined || undefined}>
      <div className={styles.body}>
        <PageHeading ref={headingRef}>{heading}</PageHeading>
        {projectId === undefined && projects.data !== undefined && <p className={styles.scopeNote}>{scopeNote(projects.data, app)}</p>}
        {alerts.length > 0 && (
          <Notice as="div" className={styles.signals} role="status" aria-labelledby="stats-signals-heading">
            <strong id="stats-signals-heading" className={styles.signalsTitle}>
              {stats.alerts}
            </strong>
            <ul>
              {alerts.map((signal) => (
                <li key={signal.kind}>{core.signal(signal)}</li>
              ))}
            </ul>
          </Notice>
        )}
        <nav className={styles.tabs} aria-label={stats.tabsLabel}>
          {STATS_TABS.map((tab) => (
            <Link
              key={tab.key}
              to={statsTabPath(tab.key, projectId)}
              className={cx(styles.tab, tab === active && styles.tabActive, tab === pending && styles.tabPending)}
              aria-current={tab === active ? "page" : undefined}
            >
              {stats.tabs[tab.key]}
            </Link>
          ))}
        </nav>
        <Outlet key={projectId} context={{ heading: headingRef } satisfies StatsOutletContext} />
      </div>
    </main>
  );
}
