import type { Revision } from "../../core/api/contract";

export function parseRevision(data: unknown): Revision | null {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return isRevision(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function isRevision(value: unknown): value is Revision {
  return typeof value === "object" && value !== null && "boot" in value && typeof value.boot === "string" && "seq" in value && typeof value.seq === "number";
}
