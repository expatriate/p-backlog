import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { withWriteLock, type LockOptions } from "../file-lock";
import { failingOnce } from "./fs-failures";
import { failOnPathError } from "./path-errors";

export function withLockFailingOnPathError<T>(path: string, action: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  return withWriteLock(path, action, { ...options, onErrorAfterPublish: failOnPathError });
}

export function failingLockRelease<T>(path: string, action: () => Promise<T>): Promise<T> {
  const lockPath = lockPathOf(path);
  return failingOnce(rm, (target) => target === lockPath, action);
}

export function lockPathOf(path: string): string {
  return join(dirname(path), `.${basename(path)}.lock`);
}
