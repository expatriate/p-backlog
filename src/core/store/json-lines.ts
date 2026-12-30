import type { z } from "zod";
import { syncParentDirectory, type AfterPublish } from "./atomic-write";
import { NEWLINE, readAt, readTextOrNull, withFile } from "./fs-utils";
import { parseJson } from "./json-file";

export type JsonLines<T> = { values: readonly T[]; invalidLines: number };

export function mapJsonLines<T, R>(text: string, schema: z.ZodType<T>, project: (value: T | null, line: string) => R): R[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => project(parseJson(line, schema), line));
}

export function parseJsonLines<T>(text: string, schema: z.ZodType<T>): JsonLines<T> {
  const parsed = mapJsonLines(text, schema, (value) => value);
  const values = parsed.filter((value): value is T => value !== null);
  return { values, invalidLines: parsed.length - values.length };
}

export async function readJsonLines<T>(path: string, schema: z.ZodType<T>): Promise<JsonLines<T>> {
  const text = (await readTextOrNull(path)) ?? "";
  return parseJsonLines(text, schema);
}

export function toJsonLines(values: readonly unknown[]): string {
  return values.map((value) => `${JSON.stringify(value)}\n`).join("");
}

export async function appendJsonLines(path: string, values: readonly unknown[], { onErrorAfterPublish }: AfterPublish): Promise<void> {
  const startedEmpty = await withFile(
    path,
    async (handle) => {
      const { size } = await handle.stat();
      const endsMidLine = size > 0 && (await readAt(handle, size - 1, 1))[0] !== NEWLINE;
      await handle.appendFile((endsMidLine ? "\n" : "") + toJsonLines(values), "utf8");
      await handle.sync();
      return size === 0;
    },
    { flags: "a+" },
  );
  if (startedEmpty) await syncParentDirectory(path).catch((error: unknown) => onErrorAfterPublish(path, error));
}
