import { groupBy } from "../collections";
import { literalPathspecs, type GitRunner } from "../git/run";
import { historyLog, type HistoryRange } from "./git-code";

export type SquashCandidate = { full: string; date: string; subject: string; paths: readonly string[] };

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const LIST_BULLET = "([*-][[:space:]]+)?";
const PULL_REQUEST_SUFFIX = "([[:space:]]*\\(#[0-9]+\\))?";

export async function squashDates(git: GitRunner, repo: string, range: HistoryRange, candidates: SquashCandidate[]): Promise<Map<string, string>> {
  let individual = candidates;
  const dates = new Map<string, string>();
  if (candidates.length > 1) {
    const since = candidates.reduce((a, b) => (Date.parse(a.date) < Date.parse(b.date) ? a : b)).date;
    const history = await historyLog(git, repo, range, ["--first-parent", `--since=${since}`, "--format=%x00%cI%x00%B", "--name-only", "--diff-merges=first-parent", "--no-renames", "--relative", "-z", "--"]);
    if (history !== null) {
      individual = candidates.filter(({ subject }) => subject.trim() !== subject);
      matchSquashes(history, candidates, dates);
    }
  }
  await Promise.all(
    individual.map(async ({ full, date, subject, paths }) => {
      const escaped = subject.replace(REGEX_SPECIAL, "\\$&");
      const pattern = `^[[:space:]]*${LIST_BULLET}${escaped}${PULL_REQUEST_SUFFIX}[[:space:]]*$`;
      const result = await historyLog(git, repo, range, ["--first-parent", `--since=${date}`, "--extended-regexp", `--grep=${pattern}`, "--format=tformat:%cI", "--", ...literalPathspecs(paths)]);
      const landed = result?.trim().split("\n").at(-1);
      if (landed) dates.set(full, landed);
    }),
  );
  return dates;
}

function matchSquashes(history: string, candidates: SquashCandidate[], dates: Map<string, string>): void {
  const bySubject = groupBy(candidates, (candidate) => candidate.subject);
  let oldest = Infinity;
  for (const { date, message, paths } of firstParentChanges(history)) {
    oldest = Math.min(oldest, Date.parse(date));
    for (const subject of subjectVariants(message)) {
      for (const fix of bySubject.get(subject) ?? []) {
        if (Date.parse(fix.date) <= oldest && fix.paths.some((path) => paths.has(path))) dates.set(fix.full, date);
      }
    }
  }
}

function subjectVariants(message: string): Set<string> {
  const subjects = new Set<string>();
  const withoutPr = (text: string) => text.replace(/\s*\(#\d+\)$/, "");
  for (const line of message.split("\n")) {
    const subject = line.trim();
    const plain = subject.replace(/^[*-]\s+/, "");
    subjects.add(subject);
    subjects.add(plain);
    subjects.add(withoutPr(subject));
    if (plain !== subject) subjects.add(withoutPr(plain));
  }
  return subjects;
}

function* firstParentChanges(history: string) {
  const fields = history.split("\0");
  let index = 1;
  while (index < fields.length) {
    const date = fields[index++];
    const message = fields[index++];
    if (!date || message === undefined) break;
    const paths = new Set<string>();
    while (fields[index]) {
      const path = fields[index++] ?? "";
      paths.add(paths.size === 0 ? path.replace(/^\n/, "") : path);
    }
    index++;
    yield { date, message, paths };
  }
}
