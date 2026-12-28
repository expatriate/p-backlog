import type { Messages } from "./messages.ru";

export const en: Messages = {
  project: "Project",
  status: "Status",
  priority: "Priority",
  all: "All",
  invalidRoot: "Enter an absolute backlog directory or a path starting with ~/.",
  unavailable: "Task no longer available. Refresh the list.",
  duplicate: "Duplicate task IDs. Check the project prefixes in your backlog.",
  incomplete: "Some backlog files could not be read. Check them with backlog list --all-projects.",
  closed: "This task is closed.",
  epic: "Pick a task from this epic to start work.",
  blocked: "This task is blocked.",
  blockers: (ids) => `Blocked by: ${ids}`,
  repo: "Starting work requires exactly one project repository with an absolute path.",
  prompt: (id, root) => `Use ${root} as BACKLOG_DIR. Read the repository instructions and run backlog take ${id}. If refused, stop and report why.`,
};
