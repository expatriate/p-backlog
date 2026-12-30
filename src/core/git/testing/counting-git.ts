import { runGit, type GitRunner } from "../run";

export function countingGit(): { git: GitRunner; processes: () => number; reset: () => void } {
  let processes = 0;
  return {
    git: (...args) => {
      processes++;
      return runGit(...args);
    },
    processes: () => processes,
    reset: () => {
      processes = 0;
    },
  };
}
