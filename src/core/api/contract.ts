import { z } from "zod";
import type { GraphState } from "../check/graph-health";
import type { Language } from "../i18n/language";
import { PRIORITIES, TASK_CATEGORIES, TASK_STATUSES, TASK_TYPES, taskIdSchema, type Project, type Task, type UnparsedFile } from "../model/types";
import { normalizeClosingReason } from "../model/lifecycle";
import { probabilitySchema } from "../model/probability";
import { settingsSchema } from "../model/settings";
import type { BatchSkipReason } from "../store/batch";
import type { MemorySample } from "../stats/types";

const idList = z.array(taskIdSchema);

const taskChangesSchema = z.strictObject({
  title: z.string().optional(),
  type: z.enum(TASK_TYPES).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  probability: probabilitySchema.nullable().optional(),
  tags: z.array(z.string()).optional(),
  epic: taskIdSchema.nullable().optional(),
  blockedBy: idList.optional(),
  related: idList.optional(),
  body: z.string().optional(),
  category: z.enum(TASK_CATEGORIES).nullable().optional(),
});

export const projectActiveSchema = z.strictObject({ active: z.boolean() });

export const projectDeleteSchema = z.strictObject({ confirm: z.string() });

export const settingsRequestSchema = z.strictObject(settingsSchema.shape);

export const updateTaskRequestSchema = z.strictObject({
  version: z.string().min(1),
  changes: taskChangesSchema,
});

export type TaskChangesRequest = z.infer<typeof taskChangesSchema>;

const batchPreviousSchema = z.strictObject({
  status: z.enum(TASK_STATUSES),
  priority: z.enum(PRIORITIES),
  epic: taskIdSchema.nullable(),
});

export const BATCH_TASKS_LIMIT = 500;

export const batchRequestSchema = z.strictObject({
  tasks: z
    .array(z.strictObject({ id: taskIdSchema, version: z.string().min(1) }))
    .min(1)
    .max(BATCH_TASKS_LIMIT)
    .refine((tasks) => new Set(tasks.map((task) => task.id)).size === tasks.length),
  action: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("close"),
      reason: z.string().transform(normalizeClosingReason).pipe(z.string().min(1)),
    }),
    z.strictObject({ kind: z.literal("priority"), priority: z.enum(PRIORITIES) }),
    z.strictObject({ kind: z.literal("epic"), epic: taskIdSchema.nullable() }),
    z.strictObject({ kind: z.literal("restore"), changes: z.record(taskIdSchema, batchPreviousSchema) }),
  ]),
});

export type BatchRequest = z.infer<typeof batchRequestSchema>;
export type BatchAction = BatchRequest["action"];
type BatchPrevious = z.infer<typeof batchPreviousSchema>;
export type BatchOutcome = { id: string; outcome: "done"; version: string; previous: BatchPrevious } | { id: string; outcome: "skipped"; reason: BatchSkipReason; message: string };
export type BatchResponse = { results: BatchOutcome[] };

export type ParseErrorView = { path: string; projectId: string; fileKind: UnparsedFile; message: string };
type NotLoadedTaskView = { id: string; fileKind: UnparsedFile };
export type Revision = { boot: string; seq: number };
export type BacklogChange = Revision & { projectIds?: readonly string[] };
export type TasksResponse = { tasks: Task[]; closedInWeb: string[]; errors: ParseErrorView[]; notLoadedTasks: NotLoadedTaskView[]; revision: Revision };
export type ProjectView = Project & { codeGraph: GraphState; openTasks: number; taskCount: number };
export type ProjectsResponse = { projects: ProjectView[]; revision: Revision; graphExpiresAt?: number };
export type ProjectDeletedResponse = { deleted: string };
export type ErrorResponse = { errors: string[] };
export type ConflictResponse = ErrorResponse & { current: Task };
export type * from "../stats/types";

export type MemorySamplesResponse = { boot?: string; samples: MemorySample[] };
export type SettingsResponse = { language: Language };
