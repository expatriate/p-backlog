import { useEffect, useRef, type ChangeEvent, type KeyboardEvent } from "react";
import { Link, type To } from "react-router";
import { formatDate } from "../../core/i18n/format";
import type { Language } from "../../core/i18n/language";
import type { SortDirection, SortKey, TaskSort } from "../../core/model/query";
import { scheduledDeletion } from "../../core/model/lifecycle";
import type { Task } from "../../core/model/types";
import { DIRECTION_MARKS, NO_VALUE } from "../labels";
import { useLanguage, useMessages } from "../i18n";
import { DeletionBar } from "../ui/Deletion";
import { PriorityLabel } from "../ui/PriorityLabel";
import { BlockedMarker } from "./BlockedMarker";
import { taskIdAttribute, useOpenedTaskInView } from "./task-elements";
import { StatusBadge } from "../ui/StatusBadge";
import { TaskIdLink } from "../ui/TaskId";
import { useAllTasks } from "../app/all-tasks";
import { useTaskHref } from "../app/use-task-href";
import { cx } from "../ui/cx";
import { toneOf } from "../ui/epic-tone";
import { useNow } from "../ui/use-now";
import type { DateColumn } from "../app/list-params";
import { TagCell } from "./TagCell";
import type { TaskSelection } from "./use-task-selection";
import styles from "./TaskTable.module.css";

export type TaskTableProps = {
  tasks: Task[];
  sort: TaskSort;
  dateColumn: DateColumn;
  openedId?: string | undefined;
  selectedTags: readonly string[];
  onToggleTag: (tag: string) => void;
  onSort: (key: SortKey) => void;
  isNew: (task: Task) => boolean;
  selection: Pick<TaskSelection, "selected" | "allVisibleState" | "toggle" | "setAllVisible">;
  describedBy?: string | undefined;
};

const ARIA_SORT: Record<SortDirection, "ascending" | "descending"> = { asc: "ascending", desc: "descending" };

export function TaskTable({ tasks, sort, dateColumn, openedId, onSort, isNew, selectedTags, onToggleTag, selection, describedBy }: TaskTableProps) {
  const { list } = useMessages();
  const { tones } = useAllTasks();
  const taskHref = useTaskHref();
  const language = useLanguage();
  const now = useNow();
  const rows = useRef<HTMLTableSectionElement>(null);
  useOpenedTaskInView(rows, openedId);

  return (
    <>
      <div role="group" aria-label={list.sort} className={styles.compactSort}>
        <SortButton sort={sort} onSort={onSort} column="priority" label={list.priority} compact />
        <SortButton sort={sort} onSort={onSort} column={dateColumn} label={list[dateColumn]} compact />
      </div>
      <table className={styles.table} aria-describedby={describedBy}>
        <TaskTableHead sort={sort} onSort={onSort} dateColumn={dateColumn} selection={selection} />
        <tbody ref={rows}>
          {tasks.map((task) => {
            const opened = task.id === openedId;
            return (
              <tr
                key={task.id}
                {...taskIdAttribute(task.id)}
                className={cx(styles.row, opened && styles.opened)}
                data-epic-tone={toneOf(task, tones)}
                onKeyDown={(event) => {
                  if (!isSpaceOnLink(event)) return;
                  event.preventDefault();
                  selection.toggle(task.id, { range: event.shiftKey });
                }}
              >
                <td className={styles.pick}>
                  <label className={styles.pickTarget}>
                    <input type="checkbox" checked={selection.selected.has(task.id)} aria-label={list.selectTask(task.id)} onChange={(event) => selection.toggle(task.id, { range: isShiftClick(event) })} />
                  </label>
                </td>
                <td className={styles.idCell}>
                  <TaskIdLink id={task.id} to={taskHref(task.id)} />
                </td>
                <TaskTitleCell task={task} href={taskHref(task.id)} opened={opened} isNew={isNew(task)} now={now} />
                <td className={styles.tags}>
                  <TagCell tags={task.tags} selected={selectedTags} onToggle={onToggleTag} />
                </td>
                <td className={styles.statusCell}>
                  <StatusBadge status={task.status} />
                </td>
                <td className={styles.priorityCell}>
                  <PriorityLabel priority={task.priority} />
                </td>
                <td className={styles.date}>{formatTaskDate(task, dateColumn, language)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

type SortButtonProps = Pick<TaskTableProps, "sort" | "onSort"> & { column: SortKey; label: string; compact?: boolean };

function SortButton({ sort, onSort, column, label, compact = false }: SortButtonProps) {
  const { list } = useMessages();
  const active = sort.key === column;
  return (
    <button type="button" className={cx(styles.sortButton, active && styles.sorted, compact && column === "priority" && styles.compactPriority)} onClick={() => onSort(column)}>
      {label}
      <span className={styles.sortMark} aria-hidden="true">
        {active && DIRECTION_MARKS[sort.direction]}
      </span>
      {compact && active && <span className="visually-hidden">{list[ARIA_SORT[sort.direction]]}</span>}
    </button>
  );
}

function TaskTableHead({ sort, onSort, dateColumn, selection }: Pick<TaskTableProps, "sort" | "onSort" | "dateColumn" | "selection">) {
  const { list } = useMessages();
  const sortableHeader = (key: SortKey, label: string, className?: string) => {
    const active = sort.key === key;
    return (
      <th className={className} scope="col" aria-sort={active ? ARIA_SORT[sort.direction] : undefined}>
        <SortButton sort={sort} onSort={onSort} column={key} label={label} />
      </th>
    );
  };

  return (
    <thead>
      <tr>
        <th className={styles.pick} scope="col">
          <SelectAllCheckbox state={selection.allVisibleState} label={list.selectAllVisible} onChange={selection.setAllVisible} />
        </th>
        {sortableHeader("id", "ID")}
        {sortableHeader("title", list.task)}
        <th className={styles.tags} scope="col">
          {list.tags}
        </th>
        {sortableHeader("status", list.status, styles.statusCell)}
        {sortableHeader("priority", list.priority, styles.priorityCell)}
        {sortableHeader(dateColumn, list[dateColumn], styles.date)}
      </tr>
    </thead>
  );
}

function TaskTitleCell({ task, href, opened, isNew, now }: { task: Task; href: To; opened: boolean; isNew: boolean; now: Date }) {
  const { list, core } = useMessages();
  const { index } = useAllTasks();
  const epic = task.epic === undefined ? undefined : index.byId.get(task.epic);
  return (
    <td>
      <DeletionBar schedule={scheduledDeletion(task, index)} now={now} />
      {isNew && <span className={styles.newBadge}>{list.newBadge}</span>}
      <Link to={href} className={styles.title} aria-current={opened ? "true" : undefined}>
        {task.title}
      </Link>
      {task.type === "epic" && <span className={cx(styles.marker, styles.epicMarker)}>{list.epicBadge}</span>}
      <BlockedMarker task={task} className={styles.marker} />
      {task.resolution !== undefined && (
        <span className={styles.marker} title={task.reason}>
          {core.resolutionLabel(task.resolution)}
          {task.reason !== undefined && <span className="visually-hidden">: {task.reason}</span>}
        </span>
      )}
      {epic && (
        <span className={cx(styles.marker, styles.epicMarker)} title={epic.title}>
          {epic.id}
        </span>
      )}
    </td>
  );
}

function SelectAllCheckbox({ state, label, onChange }: { state: TaskSelection["allVisibleState"]; label: string; onChange: (on: boolean) => void }) {
  const checkbox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label className={styles.pickTarget}>
      <input ref={checkbox} type="checkbox" checked={state === "all"} aria-label={label} onChange={() => onChange(state !== "all")} />
    </label>
  );
}

function isSpaceOnLink(event: KeyboardEvent): boolean {
  return event.key === " " && event.target instanceof HTMLAnchorElement;
}

function isShiftClick(event: ChangeEvent): boolean {
  return event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey;
}

function formatTaskDate(task: Task, column: DateColumn, language: Language): string {
  const iso = column === "closed" ? task.closed : task.created;
  return iso === undefined ? NO_VALUE : formatDate(language, iso);
}
