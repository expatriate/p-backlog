import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { z } from "zod";
import { EMPTY_FINGERPRINT, NEWLINE, readAt, withExistingFile } from "./fs-utils";
import { parseJsonLines, type JsonLines } from "./json-lines";

type TailRead<T> = JsonLines<T> & { length: number; generation: number };

export type JsonlTail<T> = { read: () => Promise<TailRead<T>> };

const FINGERPRINT_BYTES = 4096;

type TailState<T> = { offset: number; identity: string; fingerprint: string; values: readonly T[]; invalidLines: number };

type Pending<T> = JsonLines<T> & { bytes: number };

export function createJsonlTail<T>(path: string, schema: z.ZodType<T>): JsonlTail<T> {
  let state: TailState<T> = emptyState();
  let generation = 0;
  let queue: Promise<unknown> = Promise.resolve();

  function read(): Promise<TailRead<T>> {
    const result = queue.then(doRead);
    queue = Promise.allSettled([result]);
    return result;
  }

  async function doRead(): Promise<TailRead<T>> {
    const pending = await withExistingFile(path, consumeNew);
    if (pending === null) restart();
    const { values, invalidLines, bytes } = pending ?? nothingPending();
    return { values: values.length === 0 ? state.values : [...state.values, ...values], invalidLines: state.invalidLines + invalidLines, length: state.offset + bytes, generation };
  }

  async function consumeNew(handle: FileHandle): Promise<Pending<T>> {
    const stats = await handle.stat({ bigint: true });
    const identity = `${stats.dev}:${stats.ino}`;
    const size = Number(stats.size);
    if (identity !== state.identity || size < state.offset || !(await fingerprintMatches(handle))) restart();
    return size > state.offset ? consumeUpTo(handle, size, identity) : nothingPending();
  }

  function restart(): void {
    if (state.offset === 0) return;
    generation += 1;
    state = emptyState();
  }

  async function fingerprintMatches(handle: FileHandle): Promise<boolean> {
    if (state.offset === 0) return true;
    return (await fingerprintAt(handle, state.offset)) === state.fingerprint;
  }

  async function consumeUpTo(handle: FileHandle, size: number, identity: string): Promise<Pending<T>> {
    const chunk = await readAt(handle, state.offset, size - state.offset);
    const completeLength = chunk.lastIndexOf(NEWLINE) + 1;
    if (completeLength > 0) {
      const parsed = parseJsonLines(chunk.subarray(0, completeLength).toString("utf8"), schema);
      const offset = state.offset + completeLength;
      state = { offset, identity, fingerprint: await fingerprintAt(handle, offset), values: [...state.values, ...parsed.values], invalidLines: state.invalidLines + parsed.invalidLines };
    }
    const pending = chunk.subarray(completeLength);
    return { ...parseJsonLines(pending.toString("utf8"), schema), bytes: pending.length };
  }

  return { read };
}

function emptyState<T>(): TailState<T> {
  return { offset: 0, identity: "", fingerprint: EMPTY_FINGERPRINT, values: [], invalidLines: 0 };
}

function nothingPending<T>(): Pending<T> {
  return { values: [], invalidLines: 0, bytes: 0 };
}

async function fingerprintAt(handle: FileHandle, offset: number): Promise<string> {
  const length = Math.min(offset, FINGERPRINT_BYTES);
  if (length === 0) return EMPTY_FINGERPRINT;
  const hash = createHash("sha1").update(await readAt(handle, 0, length));
  if (offset > length) {
    const start = Math.max(length, offset - length);
    hash.update(await readAt(handle, start, offset - start));
  }
  return hash.digest("hex");
}
