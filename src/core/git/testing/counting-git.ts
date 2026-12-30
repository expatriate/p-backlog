import { asGitRunner, runGitOutcome, type GitOutcomeRunner, type GitRunner } from "../run";

export function countingGit(): { git: GitRunner; outcome: GitOutcomeRunner; processes: () => number; reset: () => void } {
  let processes = 0;
  const outcome: GitOutcomeRunner = (...args) => {
    processes++;
    return runGitOutcome(...args);
  };
  return {
    git: asGitRunner(outcome),
    outcome,
    processes: () => processes,
    reset: () => {
      processes = 0;
    },
  };
}
