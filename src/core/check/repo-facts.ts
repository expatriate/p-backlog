import { isAbsolute, join, normalize, sep } from "node:path";
import {
  asGitRunner,
  commitHashOf,
  FIELD,
  literalPathspecs,
  objectIds,
  outputLine,
  outputLines,
  PARSED_DIFF_OPTIONS,
  RECORD,
  resolveCommits,
  runGit,
  runGitOutcome,
  type CommitHash,
  type GitOutcomeRunner,
  type GitRunner,
  type HeadAncestry,
} from "../git/run";
import type { LineRange } from "./anchor";
import { changedRanges, parseHunks, type Hunk } from "./diff-hunks";
import type { LandingOf } from "./landed-content";
import { currentBranchRewroteTipOf, type RewroteTip } from "./rewritten-branch";
import { SECOND_MS } from "../model/dates";
import { remembered } from "../remembered";
import { fileExists, lstatOrNull, attemptReportingFailure, readTextIfFile } from "../store/fs-utils";

type FileChange = { path: string; renamedFrom?: string };

export type Commit = { sha: string; shortSha: string; date: string; parents: string[]; subject: string; files: FileChange[] };

type NoHistory = { history: "not-a-repo" | "unreadable" } | { history: "unsafe-repo"; trustCommand: string };

export type RepoFacts = ({ history: "read" } | NoHistory) & {
  commits: Commit[];
  renames: Commit[];
  dirtyModifiedAt: ReadonlyMap<string, number>;
  branches: BranchHistory;
  existing: ReadonlySet<string>;
  texts: ReadonlyMap<string, string>;
  unreadable: ReadonlyMap<string, unknown>;
};

// git's dubious-ownership wording varies by version and locale; only its ready-to-run safe.directory command is stable, and a warning about a relative safe.directory may precede it
const TRUST_COMMAND = /^git config .*safe\.directory/;
const DIFF_LINE_LIMIT = 80;
const REFLOG_MOMENT = /\{(\d+)\}$/;
const STATUS_CODE_WIDTH = 3;
const RENAME_OR_COPY = /^[RC]/;
const DELETED_FILE_HEADER = /^deleted file mode /m;
const ORIGINAL_PATH_FOLLOWS = /^(?:[RC].|.[RC])/;
const BRANCH_REFS = ["refs/heads", "refs/remotes"];
const LOG_FORMAT = `--format=${RECORD}%H${FIELD}%h${FIELD}%cI${FIELD}%P${FIELD}%s`;

export type PathMarks = ReadonlyMap<string, number>;

export const FACTS_HISTORY_OPTIONS: readonly string[] = ["--full-history"];

type RepoLocation = { history: "read"; prefix: string; hasCommits: boolean } | NoHistory;

export async function locateRepo(repo: string, git: GitOutcomeRunner = runGitOutcome): Promise<RepoLocation> {
  const location = await git(repo, ["rev-parse", "--show-prefix", "--revs-only", "HEAD"]);
  if (location.status === "exited") {
    const trustCommand = trustCommandIn(location.stderr);
    return trustCommand === undefined ? { history: "not-a-repo" } : { history: "unsafe-repo", trustCommand };
  }
  if (location.status === "unfinished") return { history: "unreadable" };
  const [prefix = "", head = ""] = location.stdout.split("\n").map((line) => line.trim());
  return { history: "read", prefix, hasCommits: head !== "" };
}

function trustCommandIn(stderr: string): string | undefined {
  return stderr
    .split("\n")
    .map((line) => line.trim())
    .find((line) => TRUST_COMMAND.test(line));
}

export async function collectRepoFacts(repo: string, pathMarks: PathMarks, gitOutcome: GitOutcomeRunner = runGitOutcome): Promise<RepoFacts> {
  const git = asGitRunner(gitOutcome);
  const paths = [...pathMarks.keys()];
  const [location, files] = await Promise.all([locateRepo(repo, gitOutcome), sourceFiles(repo, paths)]);
  const withoutHistory = (noHistory: NoHistory): RepoFacts => ({ ...noHistory, commits: [], renames: [], dirtyModifiedAt: new Map(), branches: unknownBranches(noHistory.history), ...files });
  if (location.history !== "read") return withoutHistory(location);
  const { prefix, hasCommits } = location;
  const missing = paths.filter((path) => !files.existing.has(path) && !files.unreadable.has(path));
  const [log, renames, status, branches] = await Promise.all([
    hasCommits && paths.length > 0 ? pathLog(repo, [sinceEarliestMark(pathMarks, paths)], paths, git) : "",
    hasCommits && missing.length > 0 ? git(repo, [...logArgs([sinceEarliestMark(pathMarks, missing)]), "--diff-filter=R"]) : "",
    git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]),
    branchHistoryOf(repo, location, missing, git),
  ]);
  if (log === null || renames === null || status === null) return withoutHistory({ history: "unreadable" });
  const dirty = withinRepo(parseStatus(status), prefix);
  return { history: "read", commits: parseLog(log), renames: parseLog(renames), dirtyModifiedAt: await modificationTimes(repo, dirty), branches, ...files };
}

export type BranchHistory = { kind: "no-repo" } | { kind: "unreadable" } | { kind: "read"; committedHere: ReadonlySet<string>; onBranchTips: ReadonlySet<string> };

export async function branchHistoryOf(repo: string, location: RepoLocation, paths: readonly string[], git: GitRunner = runGit): Promise<BranchHistory> {
  if (location.history !== "read") return unknownBranches(location.history);
  const [here, onTips] = await Promise.all([location.hasCommits ? committedPaths(repo, "HEAD", paths, git) : [], pathsOnBranchTips(repo, paths, git)]);
  return here === null || onTips === null ? { kind: "unreadable" } : { kind: "read", committedHere: new Set(here), onBranchTips: new Set(onTips) };
}

async function pathsOnBranchTips(repo: string, paths: readonly string[], git: GitRunner): Promise<string[] | null> {
  const inside = paths.filter(isInsideRepo);
  if (inside.length === 0) return [];
  const tips = outputLines(await git(repo, ["for-each-ref", "--format=%(objectname)", ...BRANCH_REFS]));
  if (tips === null) return null;
  const uniqueTips = [...new Set(tips)];
  const atTip = (tip: string, path: string) => `${tip}:./${path}`;
  const ids = await objectIds(git, repo, [...uniqueTips, ...uniqueTips.flatMap((tip) => inside.map((path) => atTip(tip, path)))]);
  if (ids === null || !uniqueTips.every((tip) => ids.has(tip))) return null;
  return inside.filter((path) => uniqueTips.some((tip) => ids.has(atTip(tip, path))));
}

export type EverCommitted = { kind: "no-repo" } | { kind: "unreadable" } | { kind: "read"; committed: ReadonlySet<string> };

export async function pathsEverCommitted(repo: string, paths: readonly string[]): Promise<EverCommitted> {
  const location = await locateRepo(repo);
  if (location.history !== "read") return unknownBranches(location.history);
  const committed = await committedPaths(repo, "--all", paths);
  return committed === null ? { kind: "unreadable" } : { kind: "read", committed: new Set(committed) };
}

function unknownBranches(history: NoHistory["history"]): { kind: "no-repo" } | { kind: "unreadable" } {
  return history === "not-a-repo" ? { kind: "no-repo" } : { kind: "unreadable" };
}

function sinceEarliestMark(marks: PathMarks, paths: readonly string[]): string {
  return `--since=${new Date(Math.min(...paths.flatMap((path) => marks.get(path) ?? []))).toISOString()}`;
}

function logArgs(selection: readonly string[]): string[] {
  return ["log", ...selection, "--relative", LOG_FORMAT, "--name-status", "-M", "--diff-merges=first-parent", ...FACTS_HISTORY_OPTIONS, "-z"];
}

async function pathLog(repo: string, selection: readonly string[], paths: readonly string[], git: GitRunner): Promise<string | null> {
  const inside = paths.filter(isInsideRepo);
  if (inside.length === 0) return "";
  return git(repo, [...logArgs(selection), "--", ...literalPathspecs(inside)]);
}

export async function mainlineCommitsOff(repo: string, base: CommitHash, paths: readonly string[], git: GitRunner = runGit): Promise<Commit[] | null> {
  const log = await pathLog(repo, ["--first-parent", `${base}..HEAD`], paths, git);
  return log === null ? null : parseLog(log);
}

async function committedPaths(repo: string, revisions: string, paths: readonly string[], git: GitRunner = runGit): Promise<string[] | null> {
  const inside = paths.filter(isInsideRepo);
  if (inside.length === 0) return [];
  const names = await git(repo, ["log", revisions, "--relative", "--format=", "--name-only", ...FACTS_HISTORY_OPTIONS, "-z", "--", ...literalPathspecs(inside)]);
  return names === null ? null : names.split(/[\0\n]/).filter((name) => name !== "");
}

export function isInsideRepo(path: string): boolean {
  const normalized = normalize(path);
  return normalized !== "." && !isAbsolute(normalized) && normalized !== ".." && !normalized.startsWith(`..${sep}`);
}

export type DiffExcerpt = { text: string; omittedLines: number };

export type FileDiff = { excerpt: DiffExcerpt | undefined; changed: LineRange[] | null; hunks: Hunk[] | null };

export type DiffSince = (path: string, since: Date) => Promise<FileDiff | null>;

export type DiffFrom = (path: string, commit: string) => Promise<FileDiff | null>;

export function diffsSince(repo: string, git: GitRunner = runGit, diffFrom: DiffFrom = diffsFrom(repo, git)): DiffSince {
  const bases = new Map<number, Promise<string | null>>();
  const baseBefore = (since: Date): Promise<string | null> =>
    remembered(bases, since.getTime(), async () => outputLine(await git(repo, ["rev-list", "-1", "--first-parent", `--before=${since.toISOString()}`, "HEAD"])));
  return async (path, since) => {
    const base = await baseBefore(since);
    return base === null ? null : diffFrom(path, base);
  };
}

type HeadMove = { commit: string; at: number };

export type CommitLookup = { kind: "found"; commit: string } | { kind: "none" } | { kind: "unknown" };

type HeadCommitAt = (moment: Date) => Promise<CommitLookup>;

export function headCommitsAt(repo: string, git: GitRunner): HeadCommitAt {
  let moves: Promise<HeadMove[] | null> | undefined;
  return async (moment) => {
    moves ??= headMovesNewestFirst(repo, git);
    const known = await moves;
    if (known === null) return { kind: "unknown" };
    const move = known.find(({ at }) => at <= moment.getTime());
    return move === undefined ? { kind: "none" } : { kind: "found", commit: move.commit };
  };
}

export type HeadLine = "this-line" | "other-branch" | "missing" | "unknown";

type HeadLineOf = (commit: string) => Promise<HeadLine>;

export type HeadAncestryOf = (commit: string) => Promise<HeadAncestry>;

export function headLineOf(repo: string, gitOutcome: GitOutcomeRunner, ancestryOf: HeadAncestryOf, landing: LandingOf): HeadLineOf {
  const git = asGitRunner(gitOutcome);
  const rewroteTip = currentBranchRewroteTipOf(repo, gitOutcome);
  const answers = new Map<string, Promise<HeadLine>>();
  const lineFor: HeadLineOf = (commit) =>
    remembered(answers, commit, async () => {
      const tip = commitHashOf(commit);
      if (tip === null) {
        const fullHash = (await resolveCommits(git, repo, [commit]))?.get(commit);
        if (fullHash !== undefined) return lineFor(fullHash);
      }

      const ancestry = await ancestryOf(commit);
      switch (ancestry) {
        case "ancestor":
          return "this-line";
        case "not-ancestor":
          return tip === null ? "unknown" : lineOfNonAncestor(tip, rewroteTip, landing);
        case "missing":
        case "unknown":
          return ancestry;
      }
    });
  return lineFor;
}

async function lineOfNonAncestor(tip: CommitHash, rewroteTip: RewroteTip, landing: LandingOf): Promise<HeadLine> {
  const rewrite = await rewroteTip(tip);
  if (rewrite === "rewritten") return "this-line";
  switch (await landing(tip)) {
    case "landed":
      return "this-line";
    case "pending":
      return rewrite === "unknown" ? "unknown" : "other-branch";
    case "unknown":
      return "unknown";
  }
}

async function headMovesNewestFirst(repo: string, git: GitRunner): Promise<HeadMove[] | null> {
  const reflog = await git(repo, ["log", "--ignore-missing", "--walk-reflogs", "--date=unix", `--format=%H${FIELD}%gd`, "HEAD"]);
  if (reflog === null) return null;
  return reflog.split("\n").flatMap((line): HeadMove[] => {
    const [commit = "", selector = ""] = line.split(FIELD);
    const seconds = REFLOG_MOMENT.exec(selector)?.[1];
    return seconds === undefined ? [] : [{ commit, at: Number(seconds) * SECOND_MS }];
  });
}

export function diffsFrom(repo: string, git: GitRunner): DiffFrom {
  const diffs = new Map<string, Promise<FileDiff | null>>();
  const tracked = new Map<string, Promise<boolean>>();
  const isConfirmedTracked = (path: string) => remembered(tracked, path, async () => outputLine(await git(repo, ["ls-files", "--", ...literalPathspecs([path])])) !== null);
  return (path, commit) =>
    remembered(diffs, `${commit} ${path}`, async () => {
      const diff = await git(repo, ["diff", ...PARSED_DIFF_OPTIONS, "--unified=3", commit, "--", ...literalPathspecs([path])]);
      if (diff === null) return null;
      const mayBeUntracked = diff === "" || DELETED_FILE_HEADER.test(diff);
      if (mayBeUntracked && !(await isConfirmedTracked(path))) return { excerpt: undefined, changed: null, hunks: null };
      const hunks = parseHunks(diff);
      return { excerpt: excerptOf(diff), changed: hunks === null ? null : changedRanges(hunks), hunks };
    });
}

function excerptOf(diff: string): DiffExcerpt | undefined {
  if (diff.trim() === "") return undefined;
  const lines = diff.trimEnd().split("\n");
  return { text: lines.slice(0, DIFF_LINE_LIMIT).join("\n"), omittedLines: Math.max(0, lines.length - DIFF_LINE_LIMIT) };
}

type SourceFiles = Pick<RepoFacts, "existing" | "texts" | "unreadable">;

type SourceFile = { kind: "missing"; path: string } | { kind: "present"; path: string; text: string | null };

async function sourceFiles(repo: string, paths: readonly string[]): Promise<SourceFiles> {
  const unreadable = new Map<string, unknown>();
  const recordUnreadable = (path: string, error: unknown) => {
    unreadable.set(path, error);
  };
  const read = await Promise.all(paths.map((path) => attemptReportingFailure(path, (relative) => sourceFile(repo, relative), recordUnreadable)));
  const present = read.flatMap((file) => (file?.kind === "present" ? [file] : []));
  return {
    existing: new Set(present.map((file) => file.path)),
    texts: new Map(present.flatMap((file): [string, string][] => (file.text === null ? [] : [[file.path, file.text]]))),
    unreadable,
  };
}

async function sourceFile(repo: string, path: string): Promise<SourceFile> {
  const absolute = join(repo, path);
  if (!(await fileExists(absolute))) return { kind: "missing", path };
  return { kind: "present", path, text: await readTextIfFile(absolute) };
}

function parseLog(output: string): Commit[] {
  return output
    .split(RECORD)
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const headerEnd = record.includes("\0") ? record.indexOf("\0") : record.length;
      const [sha = "", shortSha = "", date = "", parents = "", subject = ""] = record.slice(0, headerEnd).trim().split(FIELD);
      return {
        sha,
        shortSha,
        date,
        parents: parents.split(" ").filter((parent) => parent !== ""),
        subject,
        files: parseNameStatus(
          record
            .slice(headerEnd + 1)
            .replace(/^\n/, "")
            .split("\0"),
        ),
      };
    });
}

function parseNameStatus(tokens: readonly string[]): FileChange[] {
  const files: FileChange[] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index] ?? "";
    const first = tokens[index + 1] ?? "";
    if (status === "" || first === "") break;
    if (RENAME_OR_COPY.test(status)) {
      files.push({ path: tokens[index + 2] ?? first, renamedFrom: first });
      index += 3;
    } else {
      files.push({ path: first });
      index += 2;
    }
  }
  return files;
}

function parseStatus(output: string): string[] {
  const entries = output.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] ?? "";
    if (entry.length <= STATUS_CODE_WIDTH) continue;
    paths.push(entry.slice(STATUS_CODE_WIDTH));
    if (ORIGINAL_PATH_FOLLOWS.test(entry)) index++;
  }
  return paths;
}

function withinRepo(gitRootPaths: readonly string[], prefix: string): string[] {
  return gitRootPaths.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
}

async function modificationTimes(repo: string, paths: readonly string[]): Promise<Map<string, number>> {
  const entries = await Promise.all(
    paths.map(async (path): Promise<[string, number][]> => {
      const info = await lstatOrNull(join(repo, path));
      return info === null ? [] : [[path, info.mtimeMs]];
    }),
  );
  return new Map(entries.flat());
}
