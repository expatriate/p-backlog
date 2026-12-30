import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";

type StoredSchema<T> = z.ZodType<T, string>;

type StoredUpdate<T> = (stored: T | undefined) => T | undefined;

const listeners = new Set<() => void>();
export const TemporaryStorage = createContext<Map<string, string> | null>(null);

export function storedJson<T>(schema: z.ZodType<T>): StoredSchema<T> {
  return z.codec(z.string(), schema, {
    decode: (text, context) => {
      try {
        return JSON.parse(text);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        context.issues.push({ code: "custom", message: "stored value is not JSON", input: text });
        return z.NEVER;
      }
    },
    encode: (value) => JSON.stringify(value),
  });
}

export function useStoredValue<T>(key: string, schema: StoredSchema<T>, persistence: "temporary" | "required" = "temporary"): [T | undefined, (update: StoredUpdate<T>) => boolean] {
  const temporary = useContext(TemporaryStorage);
  if (!temporary) throw new Error("TemporaryStorage is not mounted");
  const readKey = useCallback(() => readRaw(key, temporary), [key, temporary]);
  const raw = useSyncExternalStore(subscribe, readKey);
  const value = useMemo(() => decoded(schema, raw), [schema, raw]);
  const update = useCallback(
    (change: StoredUpdate<T>) => {
      const stored = decoded(schema, readKey());
      const next = change(stored);
      return next === undefined || next === stored || writeRaw(key, z.encode(schema, next), persistence, temporary);
    },
    [key, schema, persistence, readKey, temporary],
  );
  return [value, update];
}

function decoded<T>(schema: StoredSchema<T>, raw: string | null): T | undefined {
  if (raw === null) return undefined;
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function readRaw(key: string, temporary: Map<string, string>): string | null {
  const kept = temporary.get(key);
  if (kept !== undefined) return kept;
  try {
    // Firefox with dom.storage.enabled=false exposes localStorage as null
    return (window.localStorage as Storage | null)?.getItem(key) ?? null;
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
}

function writeRaw(key: string, raw: string, persistence: "temporary" | "required", temporary: Map<string, string>): boolean {
  let persisted = true;
  try {
    window.localStorage.setItem(key, raw);
    temporary.delete(key);
  } catch {
    if (persistence === "required") return false;
    persisted = false;
    temporary.set(key, raw);
  }
  listeners.forEach((listener) => listener());
  return persisted;
}
