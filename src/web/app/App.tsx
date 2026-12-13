import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { Link, Navigate, RouterProvider, type RouteObject, type RouterProviderProps } from "react-router";
import { listPath, ROUTE_PATTERNS, statsTabSegment } from "../../core/api/web-paths";
import { useMessages } from "../i18n";
import { AppLayout } from "../layout/AppLayout";
import { loadStatsPage, STATS_TABS } from "../stats/stats-tabs";
import { statsRouteAt } from "../stats/use-stats-tab";
import { focusDropped } from "../ui/focus-dropped";
import { PageHeading, PageMessage } from "../ui/Page";
import { useDocumentTitle } from "../ui/use-document-title";
import styles from "./App.module.css";
import { useBacklogApi } from "./backlog-api";
import { LanguageLoader } from "./LanguageLoader";
import { useLiveUpdates } from "./live-updates";
import { reportQuery } from "./queries";

const loadTaskList = async () => ({ Component: (await import("../list/TaskListPage")).TaskListPage });

const LEGACY_FLOW_TAB_ALIAS: RouteObject = { path: "flow", element: <Navigate to=".." relative="path" replace /> };

const STATS_TAB_ROUTES: RouteObject[] = [
  ...STATS_TABS.map((tab): RouteObject => {
    const segment = statsTabSegment(tab.key);
    return segment === null ? { index: true, lazy: tab.load } : { path: segment, lazy: tab.load };
  }),
  LEGACY_FLOW_TAB_ALIAS,
];

export const routes: RouteObject[] = [
  {
    element: <AppLayout />,
    errorElement: <CrashScreen />,
    children: [
      { index: true, lazy: loadTaskList },
      { path: ROUTE_PATTERNS.task, lazy: loadTaskList },
      { path: ROUTE_PATTERNS.projectList, lazy: loadTaskList },
      { path: ROUTE_PATTERNS.projectTask, lazy: loadTaskList },
      { path: ROUTE_PATTERNS.stats, lazy: loadStatsPage, children: STATS_TAB_ROUTES },
      { path: ROUTE_PATTERNS.projectStats, lazy: loadStatsPage, children: STATS_TAB_ROUTES },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export function AppRouter({ router }: Pick<RouterProviderProps, "router">) {
  const { client } = useBacklogApi();
  const queryClient = useQueryClient();
  const preload = useCallback(() => {
    const stats = statsRouteAt(router.state.location.pathname);
    if (!stats) return;
    const report = reportQuery(client, stats.tab.key, stats.projectId);
    if (!queryClient.getQueryState(report.queryKey)) void queryClient.prefetchQuery({ ...report, meta: { preloaded: true } });
  }, [router, client, queryClient]);
  useLiveUpdates(preload);
  return (
    <LanguageLoader>
      <RouterProvider router={router} />
    </LanguageLoader>
  );
}

function CrashScreen() {
  const { app } = useMessages();
  return (
    <PageMessage as="main" className={styles.crash} role="alert">
      <h1>{app.crashTitle}</h1>
      <p>{app.crashHint}</p>
    </PageMessage>
  );
}

function NotFoundPage() {
  const { app, list } = useMessages();
  const heading = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(list.docTitle(app.notFoundTitle));
  useEffect(() => {
    if (focusDropped()) heading.current?.focus();
  }, []);
  return (
    <main id="content" tabIndex={-1}>
      <PageHeading ref={heading}>{app.notFoundTitle}</PageHeading>
      <PageMessage>
        <Link to={listPath()}>{app.backToProjects}</Link>
      </PageMessage>
    </main>
  );
}
