import { errorCode } from "../errors";
import { commitHashOf, outputLine, type GitRunner } from "../git/run";
import { readTextOrNull } from "../store/fs-utils";

export async function readShallowBoundaries(git: GitRunner, repo: string, contents?: string): Promise<string | null> {
  const shallow = contents ?? (await shallowFile(git, repo));
  if (shallow === null || shallow === "") return shallow;
  const ids = shallow.trim().split(/\r?\n/u);
  const boundaries = await shallowBoundaries(git, repo, ids);
  return boundaries?.join("\n") ?? null;
}

async function shallowFile(git: GitRunner, repo: string): Promise<string | null> {
  const path = outputLine(await git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "shallow"]));
  if (!path) return null;
  try {
    return (await readTextOrNull(path)) ?? "";
  } catch (error) {
    if (errorCode(error)) return null;
    throw error;
  }
}

export async function shallowBoundaries(git: GitRunner, repo: string, ids: readonly string[]): Promise<string[] | null> {
  if (ids.length === 0) return [];
  if (!ids.every(commitHashOf)) return null;
  const raw = await git(repo, ["log", "--no-walk=unsorted", "--format=raw", "--no-color", "--no-decorate", "--no-show-signature", "--no-patch", "--stdin", "--"], ids.join("\n") + "\n");
  if (raw === null) return null;
  return Array.from(raw.matchAll(/^commit ([0-9a-f]+)\ntree [0-9a-f]+\nparent /gmu), ([, id = ""]) => id);
}
