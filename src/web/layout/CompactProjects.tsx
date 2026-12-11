import { useRef, useState } from "react";
import { NavLink } from "react-router";
import { useProjects } from "../app/queries";
import { RequestFailure } from "../app/RequestFailure";
import { useFailureKeptWhileRefetching } from "../app/use-failure-kept-while-refetching";
import { useMessages } from "../i18n";
import { cx } from "../ui/cx";
import { MenuOptions } from "../ui/Menu";
import { Popover, POPOVER_INITIAL_FOCUS, useClosePopover } from "../ui/Popover";
import { useStatusFocus } from "../ui/use-status-focus";
import rows from "./SidebarRows.module.css";
import styles from "./AppLayout.module.css";

type ProjectLinksProps = { projectId: string | undefined; scopePath: (projectId?: string) => string; search: string };

export function CompactProjects(props: ProjectLinksProps) {
  const { layout } = useMessages();
  return (
    <Popover triggerProps={{ "aria-label": layout.chooseProject, title: layout.chooseProject, className: styles.compactControl }} trigger={<ProjectIcon />}>
      <ProjectLinks {...props} />
    </Popover>
  );
}

function ProjectLinks({ projectId, scopePath, search }: ProjectLinksProps) {
  const { layout } = useMessages();
  const projects = useProjects();
  const close = useClosePopover();
  const failure = useFailureKeptWhileRefetching(projects);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { status, keepFocus } = useStatusFocus(failure === null, input);
  const needle = query.trim().toLocaleLowerCase();
  const matches = projects.data?.filter(({ id, name }) => `${name} ${id}`.toLocaleLowerCase().includes(needle));
  const className = cx(rows.item, styles.sectionLink);
  return (
    <>
      <input
        ref={input}
        className={styles.projectSearch}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={layout.findProject}
        placeholder={layout.findProject}
        {...POPOVER_INITIAL_FOCUS}
      />
      <MenuOptions>
        <NavLink end to={{ pathname: scopePath(), search }} className={className} onClick={close}>
          {layout.projects}
        </NavLink>
        {matches?.map(({ id, name }) => (
          <NavLink key={id} to={{ pathname: scopePath(id), search }} className={className} onClick={close} aria-current={id === projectId ? "page" : undefined}>
            <span className={rows.name} title={name}>
              {name}
            </span>
          </NavLink>
        ))}
        {matches?.length === 0 && needle !== "" && <p className={styles.noProjects}>{layout.noProjectsFound}</p>}
        {failure !== null && (
          <div ref={status}>
            <RequestFailure
              error={failure}
              onRetry={() => {
                keepFocus();
                return projects.refetch();
              }}
            />
          </div>
        )}
      </MenuOptions>
    </>
  );
}

function ProjectIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 5V3.5h4.5L8 5h6v7.5H2V5Z" />
    </svg>
  );
}
