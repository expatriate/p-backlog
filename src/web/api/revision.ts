import type { BacklogChange, Revision } from "../../core/api/contract";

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

export function parseChange(data: unknown): BacklogChange | null {
  const revision = parseRevision(data);
  if (!revision || !("projectIds" in revision)) return revision;
  const { boot, seq, projectIds } = revision;
  if (!Array.isArray(projectIds) || projectIds.length === 0 || !projectIds.every((id) => typeof id === "string" && id.length > 0)) return { boot, seq };
  return { ...revision, projectIds };
}

function isRevision(value: unknown): value is Revision {
  return typeof value === "object" && value !== null && "boot" in value && typeof value.boot === "string" && "seq" in value && typeof value.seq === "number";
}
