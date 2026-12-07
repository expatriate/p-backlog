import type { DuplicateMatch } from "../journal/events";
import { isClosed } from "../model/graph";
import type { Task } from "../model/types";
import { taskRef, type Candidate, type TaskRef } from "./candidates";
import { nearlySameTitles, similarTitles, titleStems, type TitleStems } from "./similar-titles";
import { lineSuffix, sourcePath } from "../model/source";

type SourceTitleMatch = Exclude<DuplicateMatch, "symbol">;

export type SimilarTask = { task: TaskRef; match: SourceTitleMatch };

type Place = { path: string; lines: string; repo: string | null | undefined };

type Fingerprint = { place: Place | undefined; stems: TitleStems };

type TaskFingerprint = Fingerprint & { task: Task };
type SourceRepos = ReadonlyMap<string, string>;
type DraftRepos = { draft: string | undefined; tasks: SourceRepos };

export function isSimilarTaskCandidate(task: Task): boolean {
  return task.type === "task" && !isClosed(task.status);
}

export function findSimilarTask(draft: { title: string; source?: string | undefined }, tasks: readonly Task[], repos?: DraftRepos): SimilarTask | null {
  const draftFingerprint = { place: placeOf(draft.source, repos === undefined ? undefined : (repos.draft ?? null)), stems: titleStems(draft.title) };
  const similar = tasks.filter(isSimilarTaskCandidate).flatMap((task): SimilarTask[] => {
    const current = fingerprintOf(task, repos?.tasks);
    const match = separateSources(draftFingerprint.place, current.place) ? null : sourceTitleMatch(draftFingerprint, current);
    return match === null ? [] : [{ task: taskRef(task), match }];
  });
  return similar.find((found) => found.match === "source") ?? similar[0] ?? null;
}

export type SymbolOf = (task: Task) => string | null;

export function duplicateCandidates(tasks: readonly Task[], symbolOf: SymbolOf = () => null, repos?: SourceRepos): Candidate[] {
  const fingerprints = tasks.map((task) => fingerprintOf(task, repos));
  return fingerprints.flatMap((current, index) =>
    fingerprints.slice(0, index).flatMap((older): Candidate[] => {
      const match = duplicateMatch(current, older, symbolOf);
      return match === null ? [] : [{ kind: "duplicate", task: taskRef(current.task), other: taskRef(older.task), match }];
    }),
  );
}

function fingerprintOf(task: Task, repos: SourceRepos | undefined): TaskFingerprint {
  return { task, place: placeOf(task.source, repos === undefined ? undefined : (repos.get(task.id) ?? null)), stems: titleStems(task.title) };
}

function duplicateMatch(current: TaskFingerprint, older: TaskFingerprint, symbolOf: SymbolOf): DuplicateMatch | null {
  if (separateSources(current.place, older.place)) return null;
  if (linked(current.task, older.task) || bothConfirmedAfterCreation(current.task, older.task)) return null;
  const match = sourceTitleMatch(current, older);
  if (match === "source") return match;
  return titlesMatch(current, older) && inOneSymbol(current.task, older.task, symbolOf) ? "symbol" : match;
}

function sourceTitleMatch(left: Fingerprint, right: Fingerprint): SourceTitleMatch | null {
  const place = sharedPlace(left.place, right.place);
  if (place === null) return nearlySameTitles(left.stems, right.stems) ? "title" : null;
  if (!titlesMatch(left, right)) return null;
  return place === "line" ? "source" : "title";
}

function titlesMatch(left: Fingerprint, right: Fingerprint): boolean {
  return similarTitles(left.stems, right.stems) || nearlySameTitles(left.stems, right.stems);
}

function placeOf(source: string | undefined, repo: Place["repo"]): Place | undefined {
  return source === undefined ? undefined : { path: sourcePath(source), lines: lineSuffix(source), repo };
}

function separateSources(a: Place | undefined, b: Place | undefined): boolean {
  if (a?.repo === undefined || b?.repo === undefined) return false;
  return a.repo === null || b.repo === null ? a.path === b.path : a.repo !== b.repo;
}

function sharedPlace(a: Place | undefined, b: Place | undefined): "line" | "file" | null {
  if (a === undefined || b === undefined || a.path !== b.path) return null;
  return a.lines === b.lines ? "line" : "file";
}

function inOneSymbol(a: Task, b: Task, symbolOf: SymbolOf): boolean {
  const symbol = symbolOf(a);
  return symbol !== null && symbol === symbolOf(b);
}

function linked(a: Task, b: Task): boolean {
  return a.related.includes(b.id) || b.related.includes(a.id);
}

function bothConfirmedAfterCreation(a: Task, b: Task): boolean {
  const createdLast = Math.max(Date.parse(a.created), Date.parse(b.created));
  return [a, b].every((task) => task.verified !== undefined && Date.parse(task.verified) > createdLast);
}
