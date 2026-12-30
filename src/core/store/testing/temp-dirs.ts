import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { onTestFinished } from "vitest";

export { taskFile } from "./task-file-text.ts";

export async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "backlog-test-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export function gitTrustCommand(repo: string): string {
  const { stderr } = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: repo, encoding: "utf8" });
  const command = /git config --global --add safe\.directory .+/.exec(stderr)?.[0];
  if (!command) throw new Error(stderr);
  return command;
}

export const ISOLATED_GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } as const;

export async function makeGitRepo(parent: string, name: string): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "master"], { cwd: dir });
  return dir;
}

const TEST_COMMITTER = ["-c", "user.name=backlog-test", "-c", "user.email=test@backlog.local", "-c", "commit.gpgsign=false"];

export function gitCommitAll(repo: string, message: string, isoDate: string): void {
  const env = { ...process.env, GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate };
  execFileSync("git", ["add", "-A"], { cwd: repo, env });
  execFileSync("git", [...TEST_COMMITTER, "commit", "-q", "-m", message], { cwd: repo, env });
}

export function gitMergeNoFastForward(repo: string, branch: string, isoDate: string): void {
  const env = { ...process.env, GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate };
  execFileSync("git", [...TEST_COMMITTER, "merge", "-q", "--no-ff", "-m", `Слить ${branch}`, branch], { cwd: repo, env });
}

export function gitMergeSquash(repo: string, branch: string): void {
  execFileSync("git", [...TEST_COMMITTER, "merge", "--squash", "-q", branch], { cwd: repo, stdio: "pipe" });
}

export function gitAmend(repo: string, message: string, isoDate: string): void {
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", [...TEST_COMMITTER, "commit", "-q", "--amend", "-m", message], { cwd: repo, env: committerEnv(isoDate) });
}

export function gitRebase(repo: string, onto: string, isoDate: string): void {
  execFileSync("git", [...TEST_COMMITTER, "rebase", "-q", onto], { cwd: repo, stdio: "pipe", env: committerEnv(isoDate) });
}

export function pullRebaseFromItself(repo: string, branch: string): string[] {
  return ["pull", "-q", "--rebase", pathToFileURL(repo).href, branch];
}

export function gitRun(repo: string, command: readonly string[], isoDate: string): void {
  execFileSync("git", [...TEST_COMMITTER, ...command], { cwd: repo, stdio: "pipe", env: editorsAcceptingEnv(isoDate) });
}

export function gitRunStoppedByConflict(repo: string, command: readonly string[], isoDate: string): void {
  if (spawnSync("git", [...TEST_COMMITTER, ...command], { cwd: repo, env: editorsAcceptingEnv(isoDate) }).status === 0) throw new Error(`git ${command.join(" ")} прошёл без конфликта`);
}

export async function gitRunResolvingConflict(repo: string, command: readonly string[], isoDate: string, resolution: Record<string, string>): Promise<void> {
  gitRunStoppedByConflict(repo, command, isoDate);
  await writeFiles(repo, resolution);
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", [...TEST_COMMITTER, "rebase", "--continue"], { cwd: repo, stdio: "pipe", env: editorsAcceptingEnv(isoDate) });
}

function editorsAcceptingEnv(isoDate: string): NodeJS.ProcessEnv {
  return { ...committerEnv(isoDate), GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" };
}

export function gitRebaseMerge(repo: string, branch: string, isoDate: string): void {
  execFileSync("git", [...TEST_COMMITTER, "cherry-pick", `HEAD..${branch}`], { cwd: repo, env: committerEnv(isoDate) });
}

function committerEnv(at: string | undefined): NodeJS.ProcessEnv {
  return at === undefined ? process.env : { ...process.env, GIT_COMMITTER_DATE: at };
}

export function gitCheckout(repo: string, branch: string, { create = false, at }: { create?: boolean; at?: string } = {}): void {
  execFileSync("git", ["checkout", "-q", ...(create ? ["-b"] : []), branch], { cwd: repo, env: committerEnv(at) });
}

export function gitMergeFastForward(repo: string, branch: string, isoDate: string): void {
  execFileSync("git", ["merge", "-q", "--ff-only", branch], { cwd: repo, env: committerEnv(isoDate) });
}

export function gitHead(repo: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
}

export function gitShortHead(repo: string): string {
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
}

export function gitAddWorktree(repo: string, path: string, branch: string, at?: string): void {
  execFileSync("git", ["worktree", "add", "-q", "-b", branch, path], { cwd: repo, env: committerEnv(at) });
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  }
}

export function projectFile(prefix: string, repos: string[] = [], { active = true }: { active?: boolean } = {}): string {
  const activeLine = active ? "" : "active: false\n";
  return `---\nname: ${prefix.toLowerCase()}\nprefix: ${prefix}\nrepos: [${repos.join(", ")}]\n${activeLine}---\n`;
}
