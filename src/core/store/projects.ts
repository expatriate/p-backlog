import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { PathErrorHandler } from "../errors";
import { maxNumberWithPrefix } from "../model/ids";
import { parseProjectFile, serializeProject } from "../model/project-file";
import type { Problem } from "../model/problems";
import type { ParseResult, Project } from "../model/types";
import { withWriteLock } from "./file-lock";
import { fileExists, readTextOrNull } from "./fs-utils";
import { writeFileAtomic } from "./atomic-write";
import { projectDirNames } from "./load";
import { PROJECT_FILE } from "./paths";
import { parseDocumentOrNull } from "./read-document";

type ProjectNotFound = { ok: false; reason: "not-found" };

const NOT_FOUND: ProjectNotFound = { ok: false, reason: "not-found" };

export type ProjectWriteResult = { ok: true; project: Project; changed: boolean } | ProjectNotFound | { ok: false; reason: "invalid"; problems: Problem[] };

export type ProjectDeleteResult = { ok: true } | ProjectNotFound;

export async function setProjectActive(root: string, id: string, active: boolean, onError: PathErrorHandler): Promise<ProjectWriteResult> {
  const dir = await existingProjectDir(root, id);
  if (dir === null) return NOT_FOUND;
  return editProjectFile({ id, path: join(dir, PROJECT_FILE) }, onError, (project) => (project.active === active ? project : { ...project, active }));
}

export function reserveIssuedUpTo(project: Pick<Project, "id" | "path">, ids: readonly string[], onError: PathErrorHandler): Promise<ProjectWriteResult> {
  return editProjectFile(project, onError, (current) => {
    const issuedUpTo = maxNumberWithPrefix(ids, current.prefix);
    return issuedUpTo <= (current.issuedUpTo ?? 0) ? current : { ...current, issuedUpTo };
  });
}

export async function issuedUpToOnDisk(project: Pick<Project, "id" | "path">): Promise<number> {
  const parsed = await readProjectFile(project);
  return parsed?.ok === true ? (parsed.value.issuedUpTo ?? 0) : 0;
}

export async function readProjectFile({ id, path }: Pick<Project, "id" | "path">): Promise<ParseResult<Project> | null> {
  return parseDocumentOrNull(path, (text) => parseProjectFile(text, { id, path }));
}

async function editProjectFile({ id, path }: Pick<Project, "id" | "path">, onError: PathErrorHandler, edit: (project: Project) => Project): Promise<ProjectWriteResult> {
  if (!(await fileExists(path))) return NOT_FOUND;
  return withWriteLock(
    path,
    async (afterPublish) => {
      const parsed = await readProjectFile({ id, path });
      if (parsed === null) return NOT_FOUND;
      if (!parsed.ok) return { ok: false, reason: "invalid", problems: parsed.problems };
      const project = edit(parsed.value);
      const changed = project !== parsed.value;
      if (changed) await writeFileAtomic(path, serializeProject(project), afterPublish);
      return { ok: true, project, changed };
    },
    { onErrorAfterPublish: onError },
  );
}

export async function deleteProject(root: string, id: string): Promise<ProjectDeleteResult> {
  const dir = await existingProjectDir(root, id);
  if (dir === null || (await readTextOrNull(join(dir, PROJECT_FILE))) === null) return NOT_FOUND;
  await rm(dir, { recursive: true, force: true });
  return { ok: true };
}

async function existingProjectDir(root: string, id: string): Promise<string | null> {
  return (await projectDirNames(root)).includes(id) ? join(root, id) : null;
}
