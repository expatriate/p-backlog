import { useId, useRef, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { formatWhole } from "../../core/i18n/format";
import type { ProjectView } from "../../core/api/contract";
import { useProjects } from "../app/queries";
import { RequestFailure } from "../app/RequestFailure";
import { useFailureKeptWhileRefetching } from "../app/use-failure-kept-while-refetching";
import { scopeNote } from "../app/scope";
import { useLanguage, useMessages } from "../i18n";
import { NO_VALUE } from "../labels";
import { cx } from "../ui/cx";
import { IconButton } from "../ui/IconButton";
import { useStatusFocus } from "../ui/use-status-focus";
import { ProjectCheckbox, ProjectDeleteButton } from "./ProjectControls";
import rows from "./SidebarRows.module.css";
import styles from "./ProjectsScope.module.css";

const PROJECT_LIST_ID = "sidebar-projects";

type ProjectsScopeProps = { projectId: string | undefined; scopePath: (id?: string) => string; search: string };

export function ProjectsScope({ projectId, scopePath, search }: ProjectsScopeProps) {
  const { app, layout } = useMessages();
  const projects = useProjects();
  const projectsFailure = useFailureKeptWhileRefetching(projects);
  const allProjects = projects.data ?? [];
  const scopeOpen = projects.data?.reduce((total, project) => (project.active ? total + project.openTasks : total), 0);
  const [listOpen, setListOpen] = useState(true);
  const scopeLink = useRef<HTMLAnchorElement>(null);
  const navigate = useNavigate();
  const { status: failureBlock, keepFocus } = useStatusFocus(projects.data !== undefined, scopeLink);
  const retryProjects = () => {
    keepFocus();
    return projects.refetch();
  };

  return (
    <div className={styles.scope}>
      <div className={cx(rows.item, styles.row, styles.scopeRow)}>
        <IconButton
          label={listOpen ? layout.collapseProjects : layout.expandProjects}
          tone="muted"
          aria-expanded={listOpen}
          aria-controls={listOpen ? PROJECT_LIST_ID : undefined}
          onClick={() => setListOpen(!listOpen)}
        >
          <Chevron open={listOpen} />
        </IconButton>
        <Link ref={scopeLink} to={{ pathname: scopePath(), search }} aria-current={projectId === undefined ? "true" : undefined} className={cx(styles.rowLink, styles.scopeName)}>
          {layout.projects}
        </Link>
        <ScopeOpenCount count={scopeOpen} />
      </div>
      {projects.data !== undefined && (
        <p className={styles.scopeNote}>
          {scopeNote(allProjects, app)}
          {listOpen && layout.checkedSuffix}
        </p>
      )}
      {projectsFailure !== null && (
        <div ref={failureBlock} className={styles.projectsFailure}>
          <RequestFailure error={projectsFailure} onRetry={retryProjects} />
        </div>
      )}
      {listOpen && (
        <ProjectList
          projects={allProjects}
          scopePath={scopePath}
          search={search}
          onDeleted={(project) => {
            if (project.id === projectId) void navigate(scopePath());
            scopeLink.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function ScopeOpenCount({ count }: { count: number | undefined }) {
  const { layout } = useMessages();
  const language = useLanguage();
  return (
    <span className={rows.count}>
      {count === undefined ? (
        NO_VALUE
      ) : (
        <>
          <span className={styles.number}>{formatWhole(language, count)}</span> {layout.taskWord(count)}
        </>
      )}
    </span>
  );
}

type ProjectListProps = Pick<ProjectsScopeProps, "scopePath" | "search"> & { projects: readonly ProjectView[]; onDeleted: (project: ProjectView) => void };

function ProjectList({ projects, scopePath, search, onDeleted }: ProjectListProps) {
  const { layout } = useMessages();
  return (
    <ul className={rows.list} id={PROJECT_LIST_ID} aria-label={layout.projects}>
      {projects.map((project) => (
        <ProjectRow key={project.id} project={project} to={scopePath(project.id)} search={search} onDeleted={() => onDeleted(project)} />
      ))}
    </ul>
  );
}

type ProjectRowProps = { to: string; search: string; project: ProjectView; onDeleted: () => void };

function ProjectRow({ to, search, project, onDeleted }: ProjectRowProps) {
  const { layout } = useMessages();
  const language = useLanguage();
  const countId = useId();
  return (
    <li className={cx(rows.item, styles.row, !project.active && rows.muted)}>
      <ProjectCheckbox project={project} />
      <NavLink aria-describedby={countId} to={{ pathname: to, search }} aria-current="true" className={cx(styles.rowLink)}>
        <span className={rows.name} title={project.name}>
          {project.name}
        </span>
      </NavLink>
      <span className={rows.count} aria-hidden="true">
        {formatWhole(language, project.openTasks)}
      </span>
      <span id={countId} hidden>
        {layout.openTasks(project.openTasks)}
      </span>
      <ProjectDeleteButton project={project} taskCount={project.taskCount} onDeleted={onDeleted} />
    </li>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {open ? <path d="M4 6.5 8 10.5l4-4" /> : <path d="M6 4l4 4-4 4" />}
    </svg>
  );
}
