import { queryOptions, useMutation, useQuery, useQueryClient, type UseMutationResult, type UseQueryOptions } from "@tanstack/react-query";
import { useLocation } from "react-router";
import type { MemorySamplesResponse, ProjectsResponse, ProjectView, ScanProgress, SettingsResponse, TasksResponse } from "../../core/api/contract";
import { MEMORY_SAMPLE_INTERVAL_MS } from "../../core/api/memory";
import type { StatsReportKind, StatsReports } from "../../core/api/stats-routes";
import type { Language } from "../../core/i18n/language";
import type { Project } from "../../core/model/types";
import type { ApiClient } from "../api/client";
import { useBacklogApi } from "./backlog-api";
import { invalidateBacklogAndStats, MEMORY_SAMPLES_KEY, PROJECTS_KEY, SETTINGS_KEY, statsReportKey, TASKS_KEY } from "./query-keys";

export const STATS_STALE_MS = 60_000;
const COST_SCAN_POLL_MS = 10_000;

export function useSettings() {
  const { client } = useBacklogApi();
  return useQuery<SettingsResponse>({ queryKey: SETTINGS_KEY, queryFn: ({ signal }) => client.settings({ signal }) });
}

export function useSetLanguage(): UseMutationResult<SettingsResponse, Error, Language> {
  const { client } = useBacklogApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (language: Language) => client.setLanguage(language),
    onSuccess: (settings) => {
      queryClient.setQueryData(SETTINGS_KEY, settings);
      void queryClient.invalidateQueries();
    },
  });
}

export function useProjects() {
  const { client } = useBacklogApi();
  return useQuery<ProjectsResponse, Error, ProjectView[]>({
    queryKey: PROJECTS_KEY,
    staleTime: ({ state }) => Math.max(0, (state.data?.graphExpiresAt ?? 0) - state.dataUpdatedAt),
    queryFn: ({ signal }) => client.projects({ signal }),
    select: selectProjects,
  });
}

export function useTasks() {
  const { client } = useBacklogApi();
  return useQuery<TasksResponse>({ queryKey: TASKS_KEY, queryFn: ({ signal }) => client.tasks({ signal }) });
}

function selectProjects(response: ProjectsResponse): ProjectView[] {
  return response.projects;
}

export function useStatsReport<K extends Exclude<StatsReportKind, "cost">>(kind: K, projectId: string | undefined) {
  return useReportQuery(kind, projectId, { staleTime: STATS_STALE_MS });
}

export function useCostReport(projectId: string | undefined) {
  return useReportQuery("cost", projectId, {
    staleTime: 0,
    refetchInterval: (query) => (scanInProgress(query.state.data?.scan) ? COST_SCAN_POLL_MS : false),
  });
}

export function useMemorySamples() {
  const { client } = useBacklogApi();
  return useQuery<MemorySamplesResponse>({
    queryKey: MEMORY_SAMPLES_KEY,
    queryFn: ({ signal }) => client.memorySamples({ signal }),
    refetchInterval: MEMORY_SAMPLE_INTERVAL_MS,
    initialData: { samples: [] },
  });
}

function scanInProgress(scan: ScanProgress | undefined): boolean {
  if (scan === undefined) return false;
  return !scan.listed || scan.bytesLeft > 0;
}

export function reportQuery<K extends StatsReportKind>(client: ApiClient, kind: K, projectId: string | undefined) {
  return queryOptions({ queryKey: statsReportKey(kind, projectId), queryFn: ({ signal }) => client.statsReport(kind, projectId, { signal }) });
}

function useReportQuery<K extends StatsReportKind>(kind: K, projectId: string | undefined, freshness: Partial<UseQueryOptions<StatsReports[K]>>) {
  const { client } = useBacklogApi();
  const report = reportQuery(client, kind, projectId);
  const cached = useQueryClient().getQueryCache().find({ queryKey: report.queryKey });
  const location = useLocation();
  const preloaded = cached?.meta?.preloaded === location.key;
  return useQuery<StatsReports[K]>({ ...report, ...freshness, retryOnMount: !preloaded, refetchOnMount: !preloaded || cached.state.isInvalidated });
}

export type SetProjectActiveVariables = { id: string; active: boolean };

export function useSetProjectActive(): UseMutationResult<Project, Error, SetProjectActiveVariables> {
  const { client } = useBacklogApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, active }: SetProjectActiveVariables) => client.setProjectActive(id, active),
    onSuccess: () => invalidateBacklogAndStats(queryClient),
  });
}

export type DeleteProjectVariables = { id: string; confirm: string };

export function useDeleteProject(): UseMutationResult<void, Error, DeleteProjectVariables> {
  const { client } = useBacklogApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, confirm }: DeleteProjectVariables) => client.deleteProject(id, confirm),
    onSuccess: () => void invalidateBacklogAndStats(queryClient),
  });
}
