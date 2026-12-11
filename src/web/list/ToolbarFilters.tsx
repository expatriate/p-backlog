import { useLayoutEffect, useRef, useState } from "react";
import { formatProbabilityFilter } from "../../core/model/probability";
import { PRIORITIES, TASK_STATUSES, TASK_TYPES, type TaskStatus } from "../../core/model/types";
import { AUTO_CLOSED_VIEW, type ListParams } from "../app/list-params";
import { useMessages } from "../i18n";
import { Button } from "../ui/Button";
import { ToggleChip } from "../ui/Chip";
import { POPOVER_INITIAL_FOCUS } from "../ui/Popover";
import { epicLabel, probabilityLabel } from "./AppliedFilters";
import type { EpicChoices } from "./epic-choices";
import { EpicOptions } from "./EpicPicker";
import { toggled, toggledOrUnset } from "./filter-toggle";
import { ProbabilityForm } from "./ProbabilityPicker";
import styles from "./Toolbar.module.css";

type Filter = ListParams["filter"];
type SetFilter = (patch: Partial<Filter>, sort?: ListParams["sort"]) => void;
type FilterView = "probability" | "epic";

export function ToolbarFilters({ filter, epicChoices, autoClosedCount, setFilter }: { filter: Filter; epicChoices: EpicChoices; autoClosedCount: number; setFilter: SetFilter }) {
  const { list } = useMessages();
  const [view, setView] = useState<FilterView>();
  const previous = useRef<HTMLButtonElement>(null);
  const overview = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (view === undefined && previous.current !== null) (previous.current.isConnected ? previous.current : overview.current)?.focus();
  }, [view]);

  const open = (next: FilterView, trigger: HTMLButtonElement) => {
    previous.current = trigger;
    setView(next);
  };

  return (
    <div className={styles.filterOptions} data-quiet-scrollbar>
      <div hidden={view !== undefined}>
        <div ref={overview} className={styles.filterGroups} tabIndex={-1} {...POPOVER_INITIAL_FOCUS} aria-label={list.filters}>
          <BasicFilters filter={filter} autoClosedCount={autoClosedCount} setFilter={setFilter} />
          <div className={styles.line}>
            <Button onClick={(event) => open("probability", event.currentTarget)}>{probabilityLabel(list, filter.probability)}</Button>
            {(epicChoices.epics.length > 0 || filter.epic !== undefined) && (
              <Button className={styles.epicTrigger} onClick={(event) => open("epic", event.currentTarget)}>
                {epicLabel(list, epicChoices, filter.epic)}
              </Button>
            )}
          </div>
        </div>
      </div>
      {view !== undefined && (
        <div className={styles.filterGroups}>
          <Button autoFocus className={styles.backToFilters} onClick={() => setView(undefined)}>
            {list.backToFilters}
          </Button>
          {view === "epic" ? (
            <EpicOptions choices={epicChoices} selected={filter.epic} onSelect={(epic) => setFilter({ epic })} />
          ) : (
            <ProbabilityForm key={filter.probability === undefined ? "" : formatProbabilityFilter(filter.probability)} selected={filter.probability} onSelect={(probability) => setFilter({ probability })} />
          )}
        </div>
      )}
    </div>
  );
}

function BasicFilters({ filter, autoClosedCount, setFilter }: { filter: Filter; autoClosedCount: number; setFilter: SetFilter }) {
  const { list, core } = useMessages();
  const pressedStatuses = filter.statuses ?? TASK_STATUSES;
  const onlyPressedStatus = pressedStatuses.length === 1 ? pressedStatuses[0] : undefined;
  const toggleStatus = (status: TaskStatus) => {
    const statuses = toggled(pressedStatuses, status);
    setFilter({ statuses: statuses.length === TASK_STATUSES.length ? undefined : statuses });
  };
  const toggleAutoClosed = () => {
    if (filter.onlyAutoClosed) setFilter({ onlyAutoClosed: undefined });
    else setFilter(AUTO_CLOSED_VIEW.filter, AUTO_CLOSED_VIEW.sort);
  };
  return (
    <>
      <FilterGroup label={list.status}>
        {TASK_STATUSES.map((status) => (
          <ToggleChip key={status} pressed={pressedStatuses.includes(status)} unavailable={status === onlyPressedStatus} onToggle={() => toggleStatus(status)}>
            {core.statusLabel(status)}
          </ToggleChip>
        ))}
      </FilterGroup>
      <FilterGroup label={list.priority}>
        {PRIORITIES.map((priority) => (
          <ToggleChip key={priority} pressed={filter.priorities?.includes(priority) ?? false} onToggle={() => setFilter({ priorities: toggledOrUnset(filter.priorities, priority) })}>
            {core.priorityLabel(priority)}
          </ToggleChip>
        ))}
      </FilterGroup>
      <FilterGroup label={list.type}>
        {TASK_TYPES.map((type) => (
          <ToggleChip key={type} pressed={filter.type === type} onToggle={() => setFilter({ type: filter.type === type ? undefined : type })}>
            {core.typeLabel(type)}
          </ToggleChip>
        ))}
      </FilterGroup>
      <div className={styles.line}>
        <ToggleChip pressed={filter.onlyUnblocked === true} onToggle={() => setFilter({ onlyUnblocked: filter.onlyUnblocked ? undefined : true })}>
          {list.withoutBlockers}
        </ToggleChip>
        <ToggleChip pressed={filter.onlyAutoClosed === true} onToggle={toggleAutoClosed}>
          {list.autoClosedChip} <span className={styles.count}>{autoClosedCount}</span>
        </ToggleChip>
      </div>
    </>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.filterGroup} role="group" aria-label={label}>
      <span className={styles.filterLabel}>{label}</span>
      <div className={styles.line}>{children}</div>
    </div>
  );
}
