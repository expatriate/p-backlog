import { join } from "node:path";
import { errorText, warnPathErrors } from "../errors";
import type { GitOutcomeRunner } from "../git/run";
import { candidateEvents, candidateGoneEvents, episodeStates, filteredEvents } from "../journal/episodes";
import type { CandidateSighting, CheckMode, FilteredSighting, TaskEvidence } from "../journal/events";
import type { CoreMessages } from "../messages";
import type { Project, Task } from "../model/types";
import { appendDerivedJournalEvents } from "../store/journal";
import { loadBacklog, type LoadedBacklog } from "../store/load";
import type { GitRoots, RepoContext } from "../store/resolve-project";
import type { Candidate, ReportedCandidate } from "./candidates";
import { isReviewable } from "./reviewed-task";
import { applyAnchorPlans, applyFixes, type FixOutcome } from "./check-fixes";
import { createCheckLandingCache } from "./check-landing-cache";
import { findProblems } from "./find-problems";
import type { CheckFix, CheckProblem } from "./findings";
import { projectCheckouts } from "./project-repo";
import { projectReview, readMarkCommits, type ProjectReview } from "./project-review";

type CheckTexts = Pick<CoreMessages, "epicDoneReason" | "candidatesRecordFailed" | "markCommitsReadFailed">;

export type CheckRequest = {
  projectIds: readonly string[];
  mode: CheckMode;
  now: Date;
  context: RepoContext;
  messages: CheckTexts;
  warn: (line: string) => void;
  workingRoots: GitRoots | null;
  git?: GitOutcomeRunner | undefined;
  model?: string | undefined;
};

export type CheckReport = { fixed: CheckFix[]; problems: CheckProblem[]; candidates: ReportedCandidate[] };

const NO_FIXES: FixOutcome = { fixed: [], failed: [] };

export async function checkBacklog(root: string, loaded: LoadedBacklog, request: CheckRequest): Promise<CheckReport> {
  const inScope = (projectId: string) => request.projectIds.includes(projectId);
  const full = request.mode === "full";
  const writes = { now: request.now, onError: warnPathErrors(request.warn) };
  const fixes = full ? await applyFixes(loaded, inScope, { ...writes, messages: request.messages }) : NO_FIXES;
  const current = fixes.fixed.length > 0 ? await loadBacklog(root) : loaded;
  const projects = current.projects.filter((project) => inScope(project.id));
  const checked = await reviewProjects(root, current.tasks, projects, request);
  const reviews = checked.map(({ review }) => review);
  const anchors = await applyAnchorPlans(
    current,
    reviews.flatMap((review) => review.plans),
    writes,
  );
  const outcome = candidateOutcome(reviews);
  await recordCandidates(root, current.tasks, outcome, request);
  const withCheckout = new Set(checked.filter(({ hasCheckout }) => hasCheckout).map(({ review }) => review.projectId));
  const problems = full ? [...fixes.failed, ...anchors.failed, ...findProblems(current, projects, withCheckout, inScope), ...reviews.flatMap((review) => review.problems)] : [];
  return { fixed: [...fixes.fixed, ...anchors.fixed], problems, candidates: outcome.candidates };
}

type CheckedProject = { review: ProjectReview; hasCheckout: boolean };

async function reviewProjects(root: string, tasks: readonly Task[], projects: readonly Project[], request: CheckRequest): Promise<CheckedProject[]> {
  const marksOf = (projectId: string) => readMarkCommits(root, projectId, (error) => request.warn(request.messages.markCommitsReadFailed(projectId, errorText(error))));
  const landingCache = createCheckLandingCache(root);
  const checked = await Promise.all(
    projects.map(async (project) => {
      const checkouts = await projectCheckouts(project, { ...request.context, workingRoots: request.workingRoots });
      return {
        review: await projectReview(project, tasks, {
          checkouts,
          marks: await marksOf(project.id),
          mode: request.mode,
          onUnreadable: request.context.onUnreadable,
          git: request.git,
          landingCache: landingCache.compare,
        }),
        hasCheckout: checkouts.length > 0,
      };
    }),
  );
  await landingCache.save();
  return checked;
}

type CandidateOutcome = { candidates: ReportedCandidate[]; filtered: readonly FilteredSighting[]; unchecked: ReadonlyMap<string, readonly TaskEvidence[]>; unjudged: ReadonlySet<string> };

function candidateOutcome(reviews: readonly ProjectReview[]): CandidateOutcome {
  return {
    candidates: reviews.flatMap((review) => review.candidates),
    filtered: reviews.flatMap((review) => review.filtered),
    unchecked: new Map(reviews.map((review) => [review.projectId, review.unchecked])),
    unjudged: new Set(reviews.flatMap((review) => [...review.awaitingMerge, ...review.skipped])),
  };
}

async function recordCandidates(
  root: string,
  tasks: readonly Task[],
  { candidates, filtered, unchecked, unjudged }: CandidateOutcome,
  { mode, now, projectIds, messages, warn, model }: CheckRequest,
): Promise<void> {
  const projectOf = new Map(tasks.map((task) => [task.id, task.projectId]));
  const endsGone = mode === "full";
  for (const projectId of projectIds) {
    const sightings = candidates.filter((candidate) => projectOf.get(candidate.task.id) === projectId).map(sightingOf);
    const filteredHere = filtered.filter((sighting) => projectOf.get(sighting.task) === projectId);
    const reviewed = tasks.filter((task) => task.projectId === projectId && isReviewable(task) && !unjudged.has(task.id)).map((task) => task.id);
    if (sightings.length === 0 && filteredHere.length === 0 && (!endsGone || reviewed.length === 0)) continue;
    await appendDerivedJournalEvents(
      join(root, projectId),
      (events) => {
        const states = episodeStates(events);
        const gone = endsGone ? candidateGoneEvents({ sightings, reviewed, unchecked: unchecked.get(projectId) ?? [] }, states, now) : [];
        return [...candidateEvents(sightings, states, now, mode, model), ...gone, ...filteredEvents(filteredHere, states, now)];
      },
      (_path, error) => warn(messages.candidatesRecordFailed(projectId, errorText(error))),
    );
  }
}

function sightingOf(candidate: Candidate): CandidateSighting {
  const sighting = { task: candidate.task.id, evidence: candidate.kind };
  if (candidate.kind === "source-changed") return { ...sighting, method: candidate.method };
  if (candidate.kind === "duplicate") return { ...sighting, match: candidate.match };
  return sighting;
}
