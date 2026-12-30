import { Link, Outlet, useLocation, useParams } from "react-router";
import { z } from "zod";
import { listPath, statsPath, statsTabPath } from "../../core/api/web-paths";
import { useMessages } from "../i18n";
import { useStatsReport } from "../app/queries";
import { cx } from "../ui/cx";
import { IconButton } from "../ui/IconButton";
import { storedJson, useStoredValue } from "../ui/use-stored-value";
import { useScrollbarActivity } from "../ui/use-scrollbar-activity";
import { loadStatsPage, STATS_TABS, type StatsTab } from "../stats/stats-tabs";
import { useStatsTab } from "../stats/use-stats-tab";
import { GraphNotes } from "./GraphNotes";
import { LanguageSwitch } from "./LanguageSwitch";
import { ProjectsScope } from "./ProjectsScope";
import { CompactProjects } from "./CompactProjects";
import rows from "./SidebarRows.module.css";
import styles from "./AppLayout.module.css";

const sectionLinkClass = cx(rows.item, styles.sectionLink);
const sidebarPreference = storedJson(z.boolean());

function preloadOverview() {
  void Promise.allSettled([loadStatsPage(), STATS_TABS[0].load()]);
}

export function AppLayout() {
  const { layout } = useMessages();
  const [compact = false, setCompact] = useStoredValue("p-backlog.sidebar-collapsed", sidebarPreference);
  useScrollbarActivity();
  const { search } = useLocation();
  const { projectId, "*": unmatched } = useParams();
  const signals = useStatsReport("signals", projectId);
  const signalCount = signals.data?.signals.length ?? 0;
  const statsTab = useStatsTab();
  const onStats = statsTab !== undefined;
  const onTasks = !onStats && unmatched === undefined;
  const statsLink = { onMouseEnter: preloadOverview, onFocus: preloadOverview, title: compact ? layout.statsNav : undefined };
  const scopePath = (id?: string) => (onStats ? statsTabPath(statsTab.key, id) : listPath(id));
  const scopeSearch = onStats ? "" : search;

  return (
    <div className={cx(styles.shell, compact && styles.compact)}>
      <a href="#content" className={cx("visually-hidden", styles.skipLink)}>
        {layout.skipLink}
      </a>
      <nav className={styles.sidebar} data-quiet-scrollbar aria-label={layout.sidebarNav}>
        <SidebarHeader compact={compact} onToggle={() => setCompact((saved) => !saved)} />
        <ul className={rows.list} aria-label={layout.sectionsLabel}>
          <li>
            <Link to={listPath(projectId)} className={sectionLinkClass} aria-current={onTasks ? "page" : undefined} title={compact ? layout.tasksNav : undefined}>
              {compact && <SectionIcon stats={false} />}
              <span className={compact ? "visually-hidden" : rows.name}>{layout.tasksNav}</span>
            </Link>
          </li>
          <li>
            <Link to={statsPath(projectId)} className={sectionLinkClass} aria-current={statsCurrent(statsTab)} {...statsLink}>
              {compact && <SectionIcon stats />}
              <span className={compact ? "visually-hidden" : rows.name}>{layout.statsNav}</span>
              <SignalCount count={signalCount} failed={signals.isError} compact={compact} />
            </Link>
          </li>
        </ul>
        {compact ? (
          <CompactProjects projectId={projectId} scopePath={scopePath} search={scopeSearch} />
        ) : (
          <div id="sidebar-details" className={styles.sidebarDetails}>
            <ProjectsScope projectId={projectId} scopePath={scopePath} search={scopeSearch} />
            <GraphNotes />
            <LanguageSwitch />
          </div>
        )}
      </nav>
      <Outlet />
    </div>
  );
}

function SignalCount({ count, failed, compact }: { count: number; failed: boolean; compact: boolean }) {
  const { layout } = useMessages();
  if (!failed && count === 0) return null;
  return (
    <>
      {(!compact || failed) && (
        <span className={cx(rows.count, styles.signalCount)} aria-hidden="true" title={failed ? layout.signalsUnavailable : undefined}>
          {failed ? "!" : count}
        </span>
      )}
      <span className="visually-hidden">{failed ? layout.signalsUnavailable : layout.signalsHidden(count)}</span>
    </>
  );
}

function statsCurrent(statsTab: StatsTab | undefined): "page" | "true" | undefined {
  if (statsTab === undefined) return undefined;
  return statsTab.key === "overview" ? "page" : "true";
}

function SidebarHeader({ compact, onToggle }: { compact: boolean; onToggle: () => void }) {
  const { layout } = useMessages();
  const toggleLabel = compact ? layout.expandSidebar : layout.collapseSidebar;
  return (
    <div className={styles.sidebarHeader}>
      {!compact && (
        <Link to={listPath()} className={styles.brand}>
          {layout.brand}
          <span className={styles.brandMark} aria-hidden="true" />
        </Link>
      )}
      <IconButton label={toggleLabel} title={toggleLabel} className={styles.compactControl} aria-expanded={!compact} aria-controls={compact ? undefined : "sidebar-details"} onClick={onToggle}>
        <SidebarIcon compact={compact} />
      </IconButton>
    </div>
  );
}

function SidebarIcon({ compact }: { compact: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
      <path d={compact ? "M6 3v10m2.5-7 2 2-2 2" : "M6 3v10m5-7-2 2 2 2"} />
    </svg>
  );
}

function SectionIcon({ stats }: { stats: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {stats ? <path d="M2 3v10.5h12M5 10V8m3 2V4m3 6V6" /> : <path d="m2 4 1 1 2-2m2 1h7M2 8l1 1 2-2m2 1h7m-12 4 1 1 2-2m2 1h7" />}
    </svg>
  );
}
