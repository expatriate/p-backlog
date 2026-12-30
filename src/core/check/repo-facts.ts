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
  type RepoGit,
  type HeadAncestry,
} from "../git/run";
import { shallowBoundaries } from "../code/shallow";
import { isWithin } from "../model/source";
import type { LineRange } from "./anchor";
import { changedRanges, parseHunks, type Hunk } from "./diff-hunks";
import type { LandingOf } from "./landed-content";
import { currentBranchRewroteTipOf, type RewroteTip } from "./rewritten-branch";
import { SECOND_MS } from "../model/dates";
import { remembered } from "../remembered";
import { fileExists, lstatOrNull, realpathOrNull, attemptReportingFailure, readTextIfFile } from "../store/fs-utils";

type FileChange = { path: string; renamedFrom?: string };

export type Commit = { sha: string; shortSha: string; date: string; parents: string[]; subject: string; files: FileChange[] };

type NoHistory = { history: "not-a-repo" | "unreadable" } | { history: "unsafe-repo"; trustCommand: string };

export type RepoFacts = ({ history: "read"; branches: BranchHistory } | NoHistory) & {
  commits: Commit[];
  renames: Commit[];
  dirtyModifiedAt: ReadonlyMap<string, number>;
  shallowUntil?: ReadonlyMap<string, number>;
  trackedPaths?: ReadonlyMap<string, string>;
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

type RepoLocation = { history: "read"; prefix: string; hasCommits: boolean; shallow: boolean } | NoHistory;

export async function locateRepo(repo: string, git: GitOutcomeRunner = runGitOutcome): Promise<RepoLocation> {
  const location = await git(repo, ["rev-parse", "--show-prefix", "--is-shallow-repository", "--revs-only", "HEAD"]);
  if (location.status === "exited") {
    const trustCommand = trustCommandIn(location.stderr);
    if (trustCommand !== undefined) return { history: "unsafe-repo", trustCommand };
    return /^fatal: not a git repository\b/im.test(location.stderr) ? { history: "not-a-repo" } : { history: "unreadable" };
  }
  if (location.status === "unfinished") return { history: "unreadable" };
  const [prefix = "", shallow, head = ""] = location.stdout.split("\n").map((line) => line.trim());
  return { history: "read", prefix, shallow: shallow === "true", hasCommits: head !== "" };
}

function trustCommandIn(stderr: string): string | undefined {
  return stderr
    .split("\n")
    .map((line) => line.trim())
    .find((line) => TRUST_COMMAND.test(line));
}

export async function collectRepoFacts(
  repo: string,
  pathMarks: PathMarks,
  { git: gitOutcome = runGitOutcome, readText = readTextIfFile }: { git?: GitOutcomeRunner; readText?: typeof readTextIfFile } = {},
): Promise<RepoFacts> {
  const git = asGitRunner(gitOutcome);
  const view = { git, repo };
  const paths = [...pathMarks.keys()];
  const [location, files] = await Promise.all([locateRepo(repo, gitOutcome), sourceFiles(repo, paths, readText)]);
  const withoutHistory = (noHistory: NoHistory): RepoFacts => ({ ...noHistory, commits: [], renames: [], dirtyModifiedAt: new Map(), ...files });
  if (location.history !== "read") return withoutHistory(location);
  const { prefix, hasCommits, shallow } = location;
  const [index, status] = await Promise.all([paths.length > 0 ? git(repo, ["ls-files", "--stage", "-z"]) : "", git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=no"])]);
  if (index === null || status === null) return withoutHistory({ history: "unreadable" });
  const trackedPaths = matchIndex(repo, index, paths, files);
  const readable = paths.filter((path) => !files.unreadable.has(path));
  const missing = readable.filter((path) => !files.existing.has(path));
  const shallowUntil = new Map<string, number>();
  const [commits, branches] = await Promise.all([
    hasCommits && readable.length > 0
      ? pathLog(
          view,
          [sinceEarliestMark(pathMarks, readable)],
          readable.map((path) => trackedPaths.get(path) ?? path),
          shallow ? shallowUntil : undefined,
        )
      : [],
    branchHistoryOf(repo, location, missing, git),
  ]);
  if (commits === null) return withoutHistory({ history: "unreadable" });
  const touched = new Set(commits.flatMap((commit) => commit.files.map((file) => file.renamedFrom ?? file.path)));
  const possibleMoves = missing.filter((path) => touched.has(path));
  const renames = possibleMoves.length > 0 ? await git(repo, [...logArgs([sinceEarliestMark(pathMarks, possibleMoves)]), "--diff-filter=R", "--"]) : "";
  if (renames === null) return withoutHistory({ history: "unreadable" });
  const dirty = withinRepo(parseStatus(status), prefix);
  return { history: "read", commits, shallowUntil, renames: parseLog(renames), dirtyModifiedAt: await modificationTimes(repo, dirty), branches, trackedPaths, ...files };
}

function matchIndex(repo: string, index: string, paths: readonly string[], files: SourceFiles): Map<string, string> {
  const submodules: string[] = [];
  const requested = new Set(paths.map((path) => path.toLowerCase()));
  const tracked = new Map<string, string>();
  for (const entry of index.split("\0")) {
    const path = entry.slice(entry.indexOf("\t") + 1);
    if (entry.startsWith("160000 ")) submodules.push(path);
    const key = path.toLowerCase();
    if (requested.has(key) && (!tracked.has(key) || files.existing.has(path))) tracked.set(key, path);
  }
  const aliases = new Map<string, string>();
  for (const path of paths) {
    const module = submodules.find((root) => root !== path && isWithin(path, root));
    if (module !== undefined) files.unreadable.set(path, new Error(`Git submodule: ${module}`));
    const actual = tracked.get(path.toLowerCase());
    if (!actual || actual === path || !files.existing.has(path)) continue;
    if (realpathOrNull(join(repo, path)) !== realpathOrNull(join(repo, actual))) continue;
    aliases.set(path, actual);
    files.existing.add(actual);
    const text = files.texts.get(path);
    if (text !== undefined) files.texts.set(actual, text);
  }
  return aliases;
}

export function branchesOf(facts: RepoFacts): BranchHistory {
  return facts.history === "read" ? facts.branches : unknownBranches(facts.history);
}

export type BranchHistory = { kind: "no-repo" } | { kind: "unreadable" } | { kind: "read"; committedHere: ReadonlySet<string>; onBranchTips: ReadonlySet<string> };

export async function branchHistoryOf(repo: string, location: RepoLocation, paths: readonly string[], git: GitRunner = runGit): Promise<BranchHistory> {
  if (location.history !== "read") return unknownBranches(location.history);
  const [here, onTips] = await Promise.all([location.hasCommits ? committedPaths({ repo, git }, "HEAD", paths) : [], pathsOnBranchTips({ repo, git }, paths)]);
  return here === null || onTips === null ? { kind: "unreadable" } : { kind: "read", committedHere: new Set(here), onBranchTips: new Set(onTips) };
}

async function pathsOnBranchTips({ repo, git }: RepoGit, paths: readonly string[]): Promise<string[] | null> {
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
  const committed = await committedPaths({ repo, git: runGit }, "--all", paths);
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

function logForPaths({ repo, git }: RepoGit, args: string[], paths: readonly string[]): Promise<string | null> {
  const specs = literalPathspecs(paths.filter(isInsideRepo));
  if (specs.length === 0) return Promise.resolve("");
  if (specs.some((path) => /[\r\n]/u.test(path))) return git(repo, [...args, "--", ...specs]);
  return git(repo, [...args, "--stdin", "--"], `--\n${specs.join("\n")}\n`);
}

async function pathLog(view: RepoGit, selection: readonly string[], paths: readonly string[], shallowUntil?: Map<string, number>): Promise<Commit[] | null> {
  const log = await logForPaths(view, logArgs(selection), paths);
  if (log === null) return null;
  const commits = parseLog(log);
  if (!shallowUntil) return commits;
  const roots = commits.filter(({ parents }) => !parents.length).map(({ sha }) => sha);
  const boundaries = await shallowBoundaries(view.git, view.repo, roots);
  if (boundaries === null) return null;
  return commits.filter(({ sha, files, date }) => {
    if (!boundaries.includes(sha)) return true;
    for (const { path } of files) shallowUntil.set(path, Math.max(shallowUntil.get(path) ?? 0, Date.parse(date)));
    return false;
  });
}

export function mainlineCommitsOff(view: RepoGit, base: CommitHash, paths: readonly string[]): Promise<Commit[] | null> {
  return pathLog(view, ["--first-parent", `${base}..HEAD`], paths);
}

async function committedPaths(view: RepoGit, revisions: string, paths: readonly string[]): Promise<string[] | null> {
  const names = await logForPaths(view, ["log", revisions, "--relative", "--format=", "--name-only", ...FACTS_HISTORY_OPTIONS, "-z"], paths);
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
    remembered(bases, since.getTime(), async () => outputLine(await git(repo, ["rev-list", "-1", "--first-parent", `--before=${since.toISOString()}`, "HEAD", "--"])));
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
  const reflog = await git(repo, ["log", "--ignore-missing", "--walk-reflogs", "--date=unix", `--format=%H${FIELD}%gd`, "HEAD", "--"]);
  if (reflog === null) return null;
  return reflog.split("\n").flatMap((line): HeadMove[] => {
    const [commit = "", selector = ""] = line.split(FIELD);
    const seconds = REFLOG_MOMENT.exec(selector)?.[1];
    return seconds === undefined ? [] : [{ commit, at: Number(seconds) * SECOND_MS }];
  });
}

export async function renamesFrom({ repo, git }: RepoGit, commit: string): Promise<Map<string, string>> {
  const diff = await git(repo, ["diff", ...PARSED_DIFF_OPTIONS, "--relative", "--name-status", "-z", "-M", "--diff-filter=R", commit, "HEAD", "--"]);
  return new Map(parseNameStatus(diff?.split("\0") ?? []).flatMap(({ path, renamedFrom }) => (renamedFrom ? [[renamedFrom, path] as const] : [])));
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

type SourceFiles = { existing: Set<string>; texts: Map<string, string>; unreadable: Map<string, unknown> };

type SourceFile = { kind: "missing"; path: string } | { kind: "present"; path: string; text: string | null };

async function sourceFiles(repo: string, paths: readonly string[], readText: typeof readTextIfFile): Promise<SourceFiles> {
  const unreadable = new Map<string, unknown>();
  const recordUnreadable = (path: string, error: unknown) => {
    unreadable.set(path, error);
  };
  const read = await Promise.all(paths.map((path) => attemptReportingFailure(path, (relative) => sourceFile(repo, relative, readText), recordUnreadable)));
  const present = read.flatMap((file) => (file?.kind === "present" ? [file] : []));
  return {
    existing: new Set(present.map((file) => file.path)),
    texts: new Map(present.flatMap((file): [string, string][] => (file.text === null ? [] : [[file.path, file.text]]))),
    unreadable,
  };
}

async function sourceFile(repo: string, path: string, readText: typeof readTextIfFile): Promise<SourceFile> {
  const absolute = join(repo, path);
  if (!(await fileExists(absolute))) return { kind: "missing", path };
  return { kind: "present", path, text: await readText(absolute) };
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
