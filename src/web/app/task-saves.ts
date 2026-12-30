import { useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { BatchRequest, BatchResponse, TaskChangesRequest, TasksResponse } from "../../core/api/contract";
import { normalizedBody } from "../../core/model/body";
import type { Task } from "../../core/model/types";
import { ApiError } from "../api/client";
import { useBacklogApi } from "./backlog-api";
import { batchInChunks } from "./batch-chunks";
import { invalidateBacklogOnly, TASKS_KEY } from "./query-keys";

export type TaskChange = (task: Task) => TaskChangesRequest;
export type BodyEdit = { version: string; body: string };
export type UpdateTaskVariables = { id: string; change: TaskChange; bodyEdit?: BodyEdit };

type QueuedTaskSave = UpdateTaskVariables & { answerBy: AbortSignal };

const TASK_SAVES = { id: "task-saves" };

export class SaveNotSentError extends Error {
  constructor() {
    super("the save waited in the queue past its answer deadline and was not sent");
    this.name = "SaveNotSentError";
  }
}

export class TaskGoneError extends Error {
  constructor(readonly taskId: string) {
    super(`task ${taskId} is not in the loaded backlog`);
    this.name = "TaskGoneError";
  }
}

type TaskSave = { before: Task; saved: Task };
type UpdateVersion = (version: string) => Promise<Task>;

type TaskSaver = { save: (variables: UpdateTaskVariables) => Promise<TaskSave> };

export function useUpdateTask(): TaskSaver {
  const { client } = useBacklogApi();
  const queryClient = useQueryClient();
  const { mutateAsync } = useMutation({
    scope: TASK_SAVES,
    mutationFn: async ({ id, change, bodyEdit, answerBy }: QueuedTaskSave) => {
      if (answerBy.aborted) throw new SaveNotSentError();
      const before = freshestTask(queryClient, id);
      if (!before) throw new TaskGoneError(id);
      const changes = change(before);
      const cancellable = { signal: answerBy };
      return saveWithConflictCheck({ before, changes, edit: bodyEdit, update: (version) => client.updateTask(id, version, changes, cancellable) });
    },
    onSuccess: ({ saved }) => putTask(queryClient, saved),
    onSettled: () => invalidateBacklogOnly(queryClient),
  });
  return { save: (variables) => mutateAsync({ ...variables, answerBy: client.writeDeadline() }) };
}

async function saveWithConflictCheck({ before, changes, edit, update }: { before: Task; changes: TaskChangesRequest; edit: BodyEdit | undefined; update: UpdateVersion }): Promise<TaskSave> {
  try {
    const saved = edit === undefined ? await update(before.version) : await saveEditedBody(edit, update);
    return { before, saved };
  } catch (error) {
    const current = error instanceof ApiError ? error.current : undefined;
    if (current !== undefined && carriesChanges(current, changes)) return { before: current, saved: current };
    throw error;
  }
}

function carriesChanges(task: Task, changes: TaskChangesRequest): boolean {
  const { body, ...fields } = changes;
  const bodyCarried = body === undefined || normalizedBody(task.body) === normalizedBody(body);
  return bodyCarried && Object.entries(fields).every(([field, value]) => JSON.stringify(task[field as keyof typeof fields] ?? null) === JSON.stringify(value ?? null));
}

export function useBatchTasks(): UseMutationResult<BatchResponse, Error, BatchRequest> {
  const { client, batchChunkSize } = useBacklogApi();
  const queryClient = useQueryClient();
  return useMutation({
    scope: TASK_SAVES,
    mutationFn: (request: BatchRequest) => batchInChunks(client, request, batchChunkSize),
    onSettled: () => invalidateBacklogOnly(queryClient),
  });
}

async function saveEditedBody(edit: BodyEdit, update: UpdateVersion): Promise<Task> {
  try {
    return await update(edit.version);
  } catch (error) {
    if (!(error instanceof ApiError) || error.current?.body !== edit.body) throw error;
    return await update(error.current.version);
  }
}

function freshestTask(queryClient: QueryClient, id: string): Task | undefined {
  return queryClient.getQueryData<TasksResponse>(TASKS_KEY)?.tasks.find((task) => task.id === id);
}

function putTask(queryClient: QueryClient, task: Task): void {
  queryClient.setQueryData<TasksResponse>(TASKS_KEY, (current) => (current === undefined ? current : { ...current, tasks: current.tasks.map((candidate) => (candidate.id === task.id ? task : candidate)) }));
}
