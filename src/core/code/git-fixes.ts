import { firstParentLanding, recentLandingDates, type LandingDates } from "../git/landing";
import { FIELD, RECORD, type GitRunner } from "../git/run";
import { readFixChanges, type FixChangesCache } from "./fix-changes";
import { resolveFixCommits, type MissingFixes } from "./missing-fixes";
import { shallowBoundaries } from "./shallow";
import { records } from "./git-code";
import { squashDates, type SquashCandidate } from "./squash-dates";
import type { FixCommit } from "./types";

const AGENT_TRAILER = /^claude/i;

export type FixCommitsRequest = { hashes: readonly string[]; mainCommit: string | null; shallow?: string; changes?: FixChangesCache; missing?: MissingFixes };

export async function readFixCommits(git: GitRunner, repo: string, { hashes, mainCommit, shallow = "", changes = new Map(), missing }: FixCommitsRequest): Promise<Map<string, FixCommit> | null> {
  const fullHashes = await resolveFixCommits(git, repo, hashes, missing);
  if (fullHashes === null) return null;
  return fullHashes.size === 0 ? new Map() : readFixBatch(git, repo, { fullHashes, mainCommit, shallow, changes });
}

type FixHeader = { full: string; root: boolean; date: string; subject: string; byAgent: boolean };

type FixBatch = { fullHashes: ReadonlyMap<string, string>; mainCommit: string | null; shallow: string; changes: FixChangesCache };

type LandingQuestion = { fix: FixHeader; mainCommit: string; landings: LandingDates | null };

async function readFixBatch(git: GitRunner, repo: string, { fullHashes, mainCommit, shallow, changes }: FixBatch): Promise<Map<string, FixCommit> | null> {
  const commits = [...new Set(fullHashes.values())];
  const [landings, details] = await Promise.all([mainCommit !== null && commits.length > 1 ? recentLandingDates(git, repo, mainCommit) : null, readFixDetails(git, repo, { commits, fullHashes, changes })]);
  if (details === null) return null;
  const { headers, changedLines } = details;
  const candidates: SquashCandidate[] = [];
  const byFullHash = new Map(
    await Promise.all(
      headers.map(async (header): Promise<[string, FixCommit]> => {
        const { lines, testLines, paths } = changedLines.get(header.full) ?? { lines: 0, testLines: 0, paths: [] };
        const landedAt = mainCommit === null ? undefined : await landingDate(git, repo, { fix: header, mainCommit, landings });
        if (mainCommit !== null && landedAt === undefined && header.subject && paths.length) candidates.push({ ...header, paths });
        return [header.full, { date: header.date, byAgent: header.byAgent, lines, testLines, ...(landedAt === undefined ? {} : { landedAt }) }];
      }),
    ),
  );
  const squashes = mainCommit === null ? null : await squashDates(git, repo, { tip: mainCommit, shallow }, candidates);
  return new Map(
    [...fullHashes].flatMap(([hash, full]): [string, FixCommit][] => {
      const commit = byFullHash.get(full);
      if (commit === undefined) return [];
      const landedAt = squashes?.get(full);
      return [[hash, landedAt ? { ...commit, landedAt } : commit]];
    }),
  );
}

async function readFixDetails(git: GitRunner, repo: string, { commits, fullHashes, changes }: Omit<FixBatch, "mainCommit" | "shallow"> & { commits: string[] }) {
  const output = await git(
    repo,
    ["log", "--no-walk=unsorted", "--stdin", `--format=tformat:${RECORD}%H${FIELD}%P${FIELD}%cI${FIELD}%s${FIELD}%(trailers:key=Co-authored-by,valueonly,separator=${FIELD})`, "--"],
    commits.join("\n") + "\n",
  );
  if (output === null) return null;
  const headers = parseFixHeaders(output);
  const roots = headers.filter(({ root }) => root).map(({ full }) => full);
  const shallow = await shallowBoundaries(git, repo, roots);
  if (shallow === null) return null;
  const boundaries = new Set(shallow);
  const changedLines = await readFixChanges(git, repo, { hashes: fullHashes, cache: changes, boundaries });
  return changedLines === null ? null : { headers: headers.filter(({ full }) => !boundaries.has(full)), changedLines };
}

function parseFixHeaders(output: string): FixHeader[] {
  return records(output).map((record) => {
    const [full = "", parents, date = "", subject = "", ...trailers] = record.split("\n")[0]?.split(FIELD) ?? [];
    return { full, root: !parents, date, subject, byAgent: trailers.some((trailer) => AGENT_TRAILER.test(trailer.trim())) };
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
