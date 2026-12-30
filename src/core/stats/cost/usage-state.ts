import { z } from "zod";
import { tokenCountsSchema } from "./token-counts";

const estimatedKindSchema = z.enum(["cli", "skill"]);

export const usageBucketSchema = z.object({
  slot: z.string(),
  cwd: z.string(),
  model: z.string(),
  kind: z.enum(["hook", ...estimatedKindSchema.options]),
  tokens: tokenCountsSchema,
  hookTurns: z.number(),
});

export const transcriptStateSchema = z.object({
  hookOpen: z.boolean(),
  lastModel: z.string().nullable(),
  lastMessageId: z.string().nullable(),
  lastMessageTokens: tokenCountsSchema.nullable().optional(),
  pending: z.record(z.string(), estimatedKindSchema),
  pendingEstimates: z.array(z.object({ kind: estimatedKindSchema, chars: z.number(), slot: z.string(), cwd: z.string() })),
  codex: z
    .object({
      turns: z.array(z.object({ id: z.string(), model: z.string(), hookOpen: z.boolean() })).optional(),
      cwd: z.string(),
      total: tokenCountsSchema.nullable(),
      desktopCommandEvents: z.literal(true).optional(),
      toolDirectories: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

export type UsageBucket = z.infer<typeof usageBucketSchema>;
export type TranscriptState = z.infer<typeof transcriptStateSchema>;
