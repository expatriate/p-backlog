import { firstParentLanding, recentLandingDates, type LandingDates } from "../git/landing";
import { FIELD, RECORD, resolveCommits, type GitRunner } from "../git/run";
import { CHURN_EXCLUDES, numstatLines, records } from "./git-code";
import { squashDates, type SquashCandidate } from "./squash-dates";
import { isTestPath } from "./test-paths";
import type { FixCommit } from "./types";

const AGENT_TRAILER = /^claude/i;
const RENAME_ARROW = " => ";

export type FixCommitsRequest = { hashes: readonly string[]; mainCommit: string | null };

export async function readFixCommits(git: GitRunner, repo: string, { hashes, mainCommit }: FixCommitsRequest): Promise<Map<string, FixCommit> | null> {
  const fullHashes = await resolveCommits(git, repo, hashes);
  if (fullHashes === null) return null;
  return fullHashes.size === 0 ? new Map() : readFixBatch(git, repo, fullHashes, mainCommit);
}

type FixHeader = { full: string; date: string; subject: string; byAgent: boolean };

type FixChanges = { lines: number; testLines: number; paths: string[] };

type LandingQuestion = { fix: FixHeader; mainCommit: string; landings: LandingDates | null };

async function readFixBatch(git: GitRunner, repo: string, fullHashes: ReadonlyMap<string, string>, mainCommit: string | null): Promise<Map<string, FixCommit> | null> {
  const commits = [...new Set(fullHashes.values())];
  const [landings, headers, stats] = await Promise.all([
    mainCommit !== null && commits.length > 1 ? recentLandingDates(git, repo, mainCommit) : null,
    git(repo, ["log", "--no-walk=unsorted", ...commits, `--format=tformat:${RECORD}%H${FIELD}%cI${FIELD}%s${FIELD}%(trailers:key=Co-authored-by,valueonly,separator=${FIELD})`, "--"]),
    git(repo, ["log", "--no-walk=unsorted", ...commits, `--format=tformat:${RECORD}%H`, "--numstat", "--diff-merges=first-parent", "--relative", "--", ".", ...CHURN_EXCLUDES]),
  ]);
  if (headers === null || stats === null) return null;
  const changedLines = new Map(parseFixStats(stats));
  const candidates: SquashCandidate[] = [];
  const byFullHash = new Map(
    await Promise.all(
      parseFixHeaders(headers).map(async (header): Promise<[string, FixCommit]> => {
        const { lines, testLines, paths } = changedLines.get(header.full) ?? { lines: 0, testLines: 0, paths: [] };
        const landedAt = mainCommit === null ? undefined : await landingDate(git, repo, { fix: header, mainCommit, landings });
        if (mainCommit !== null && landedAt === undefined && header.subject && paths.length) candidates.push({ ...header, paths });
        return [header.full, { date: header.date, byAgent: header.byAgent, lines, testLines, ...(landedAt === undefined ? {} : { landedAt }) }];
      }),
    ),
  );
  const squashes = mainCommit === null ? null : await squashDates(git, repo, mainCommit, candidates);
  return new Map(
    [...fullHashes].flatMap(([hash, full]): [string, FixCommit][] => {
      const commit = byFullHash.get(full);
      if (commit === undefined) return [];
      const landedAt = squashes?.get(full);
      return [[hash, landedAt ? { ...commit, landedAt } : commit]];
    }),
  );
}

function parseFixHeaders(output: string): FixHeader[] {
  return records(output).map((record) => {
    const [full = "", date = "", subject = "", ...trailers] = record.split("\n")[0]?.split(FIELD) ?? [];
    return { full, date, subject, byAgent: trailers.some((trailer) => AGENT_TRAILER.test(trailer.trim())) };
  });
}

async function landingDate(git: GitRunner, repo: string, { fix, mainCommit, landings }: LandingQuestion): Promise<string | undefined> {
  if (fix.full === mainCommit) return fix.date;
  const known = landings?.dates.get(fix.full);
  if (known !== undefined) return known;
  const landing = landings?.complete ? null : await firstParentLanding(git, repo, fix.full, mainCommit);
  if (landing !== null) return landing.firstParent === fix.full ? fix.date : landing.committedAt;
  return undefined;
}

function parseFixStats(output: string): [string, FixChanges][] {
  return records(output).map((record): [string, FixChanges] => {
    const [full = "", ...rows] = record.split("\n");
    const paths = rows.map((row) => row.split("\t")[2] ?? "").filter((path) => path !== "" && !path.includes(RENAME_ARROW));
    return [full.trim(), { lines: numstatLines(rows), testLines: numstatLines(rows.filter((row) => isTestPath(row.split("\t")[2] ?? ""))), paths }];
  });
}
