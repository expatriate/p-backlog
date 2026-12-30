import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { errorCode } from "../errors";
import { SECOND_MS } from "../model/dates";
import { BYTES_PER_MEBIBYTE } from "../numbers";
import { createLimiter } from "./limit";

export type GitRunner = (repo: string, args: string[], input?: string, emptyOnExit?: number) => Promise<string | null>;

export type RepoGit = { repo: string; git: GitRunner };

export type GitOutcome = { status: "ok"; stdout: string } | { status: "exited"; exitCode: number; stderr: string } | { status: "unfinished" };

export type GitOutcomeRunner = (repo: string, args: string[], input?: string) => Promise<GitOutcome>;

export type HeadAncestry = "ancestor" | "not-ancestor" | "missing" | "unknown";

export type CloneCompleteness = "shallow" | "full" | "unknown";

export const PARSED_DIFF_OPTIONS = ["--no-color", "--no-ext-diff", "--no-textconv"] as const;

export const RECORD = "\x1e";
export const FIELD = "\x1f";

const runFile = promisify(execFile);
const GIT_PROCESS_OPTIONS = { maxBuffer: 64 * BYTES_PER_MEBIBYTE, timeout: 30 * SECOND_MS, killSignal: "SIGKILL" } as const;
const NOT_AN_ANCESTOR_EXIT = 1;
const GIT_PROCESS_LIMIT = 8;
const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FOUND_OBJECT_FIELDS = 3;

const REPOSITORY_BOUND_ENV: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_SHALLOW_FILE",
  "GIT_GRAFT_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
]);

const gitProcessSlot = createLimiter(GIT_PROCESS_LIMIT);

export const runGitOutcome: GitOutcomeRunner = (repo, args, input) =>
  gitProcessSlot(async () => {
    try {
      const running = runFile("git", gitArgs(repo, args), { ...GIT_PROCESS_OPTIONS, env: envForRepoGit() });
      running.child.stdin?.on("error", ignoreStdinOfExitedGit).end(input);
      const { stdout } = await running;
      return { status: "ok", stdout };
    } catch (error) {
      const exitCode = errorCode(error);
      return typeof exitCode === "number" ? { status: "exited", exitCode, stderr: stderrOf(error) } : { status: "unfinished" };
    }
  });

export function asGitRunner(git: GitOutcomeRunner): GitRunner {
  return async (repo, args, input, emptyOnExit) => {
    const outcome = await git(repo, args, input);
    return outcome.status === "exited" && outcome.exitCode === emptyOnExit ? "" : stdoutOf(outcome);
  };
}

export const runGit: GitRunner = asGitRunner(runGitOutcome);

export function stdoutOf(outcome: GitOutcome): string | null {
  return outcome.status === "ok" ? outcome.stdout : null;
}

export function outputLine(stdout: string | null): string | null {
  const line = stdout?.trim();
  return line === undefined || line === "" ? null : line;
}

declare const commitHashBrand: unique symbol;

export type CommitHash = string & { readonly [commitHashBrand]: true };

export function commitHashOf(line: string | null): CommitHash | null {
  return line !== null && FULL_OBJECT_ID.test(line) ? (line as CommitHash) : null;
}

export function outputLines(stdout: string | null): string[] | null {
  return stdout?.split("\n").filter((line) => line !== "") ?? null;
}

export function literalPathspecs(paths: readonly string[]): string[] {
  return paths.map((path) => `:(literal)${path}`);
}

export function topLiteralPathspecs(paths: readonly string[]): string[] {
  return paths.map((path) => `:(top,literal)${path}`);
}

export function runGitSync(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", gitArgs(repo, args), { ...GIT_PROCESS_OPTIONS, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: envForRepoGit() });
  } catch (error) {
    if (isChildProcessFailure(error)) return null;
    throw error;
  }
}

function isChildProcessFailure(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error;
}

function envForRepoGit(): NodeJS.ProcessEnv {
  // eslint-disable-next-line no-restricted-properties -- git inherits the user's environment, but the variables git sets for a hook's repository must not override -C <repo>
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_BOUND_ENV.has(name)));
  return { ...inherited, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C" };
}

export function gitEnvironmentOptions(): [string, string | undefined][] {
  return Object.entries(envForRepoGit())
    .filter(([name]) => name.startsWith("GIT_") || name.startsWith("LC_") || name === "LANG" || name === "LANGUAGE")
    .sort(([left], [right]) => left.localeCompare(right));
}

function gitArgs(repo: string, args: readonly string[]): string[] {
  return ["-C", repo, "--no-optional-locks", "--no-literal-pathspecs", "-c", "core.quotePath=false", "-c", "diff.suppressBlankEmpty=false", ...args];
}

export async function objectIds(git: GitRunner, repo: string, objectNames: readonly string[]): Promise<Map<string, string> | null> {
  const names = [...new Set(objectNames)];
  if (names.length === 0) return new Map();
  if (names.some((name) => name.includes("\n"))) return null;
  const output = await git(repo, ["cat-file", "--batch-check"], names.map((name) => `${name}\n`).join(""));
  if (output === null) return null;
  const lines = output.split("\n");
  return new Map(
    names.flatMap((name, index): [string, string][] => {
      const fields = lines[index]?.split(" ") ?? [];
      const id = fields[0] ?? "";
      return fields.length === FOUND_OBJECT_FIELDS && FULL_OBJECT_ID.test(id) ? [[name, id]] : [];
    }),
  );
}

export function resolveCommits(git: GitRunner, repo: string, revisions: readonly string[]): Promise<Map<string, CommitHash> | null> {
  return resolveObjects(git, repo, revisions, "commit", commitHashOf);
}

export function resolveTrees(git: GitRunner, repo: string, revisions: readonly string[]): Promise<Map<string, string> | null> {
  return resolveObjects(git, repo, revisions, "tree", (objectName) => objectName);
}

async function resolveObjects<T>(git: GitRunner, repo: string, revisions: readonly string[], type: "commit" | "tree", nameOf: (objectName: string) => T | null): Promise<Map<string, T> | null> {
  const peeled = (revision: string) => `${revision}^{${type}}`;
  const ids = await objectIds(git, repo, revisions.map(peeled));
  if (ids === null) return null;
  return new Map(
    revisions.flatMap((revision): [string, T][] => {
      const id = ids.get(peeled(revision));
      const name = id === undefined ? null : nameOf(id);
      return name === null ? [] : [[revision, name]];
    }),
  );
}

export async function headAncestryOf(git: GitOutcomeRunner, repo: string, commit: string): Promise<HeadAncestry> {
  const answer = await git(repo, ["merge-base", "--is-ancestor", commit, "HEAD"]);
  if (answer.status === "ok") return "ancestor";
  if (answer.status === "exited" && answer.exitCode === NOT_AN_ANCESTOR_EXIT) return "not-ancestor";
  const present = await resolveCommits(asGitRunner(git), repo, [commit]);
  return present !== null && !present.has(commit) ? "missing" : "unknown";
}

export async function cloneCompletenessOf(git: GitRunner, repo: string): Promise<CloneCompleteness> {
  const answer = outputLine(await git(repo, ["rev-parse", "--is-shallow-repository"]));
  if (answer === "true") return "shallow";
  if (answer === "false") return "full";
  return "unknown";
}

function stderrOf(error: unknown): string {
  return typeof error === "object" && error !== null && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
}

function ignoreStdinOfExitedGit(): undefined {
  return undefined;
}
