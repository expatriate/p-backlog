import { formatWhole } from "../../core/i18n/format";
import { NBSP, pluralEn } from "../../core/i18n/plural";
import type { LayoutMessages } from "./messages.ru";

const graphNotesEn: LayoutMessages["graphNotes"] = {
  none: { title: "No code graph", hint: [{ code: "code-review-graph build" }, { text: " makes check candidates more precise" }] },
  stale: {
    title: "Code graph is stale",
    hint: [{ code: "code-review-graph watch" }, { text: " or the " }, { code: "update" }, { text: " hook — without them the check can't see symbols" }],
  },
  unreadable: { title: "Code graph unreadable", hint: [{ code: "code-review-graph build" }, { text: " again — the database is from a different version or path" }] },
};

export const layoutEn: LayoutMessages = {
  skipLink: "Skip to content",
  sidebarNav: "Navigation",
  brand: "backlog",
  sectionsLabel: "Sections",
  tasksNav: "Tasks",
  statsNav: "Statistics",
  signalsUnavailable: "Could not load alerts",
  signalsHidden: (n) => `, alerts: ${n}`,
  collapseSidebar: "Collapse navigation",
  expandSidebar: "Expand navigation",
  chooseProject: "Choose a project",
  findProject: "Find a project",
  noProjectsFound: "No projects found",
  collapseProjects: "Collapse project list",
  expandProjects: "Expand project list",
  projects: "Projects",
  openTasks: (n) => `Open tasks: ${formatWhole("en", n)}`,
  taskWord: (n) => pluralEn(n, "task", "tasks"),
  checkedSuffix: `${NBSP}— checked`,
  languageSwitchLabel: "Interface language",
  languageSwitchFailed: "Failed to change the language",
  graphNotes: graphNotesEn,
  checkboxLabel: (name) => `Include project ${name} in the “Projects” scope`,
  setActiveFailed: (active) => (active ? "Failed to include the project" : "Failed to exclude the project"),
  deletingProject: (name) => `Deleting project ${name}…`,
  deleteButtonLabel: (name) => `Delete project ${name}`,
  deleteButtonTitle: "Delete project",
  deleteFailed: "Failed to delete the project",
  deleteDialogTitle: (name) => `Delete project “${name}”?`,
  deleteDialogDescriptionUnknown: "The project directory will be deleted along with all its tasks; this cannot be undone.",
  deleteDialogDescription: (taskCount) => `Tasks: ${taskCount}. The project directory will be deleted along with them; this cannot be undone.`,
  confirmWordLabel: (id) => `Type the project id: ${id}`,
  confirmLabel: "Delete",
};
