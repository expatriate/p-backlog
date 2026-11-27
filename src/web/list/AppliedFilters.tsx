import type { CoreMessages } from "../../core/messages";
import { MAX_PROBABILITY } from "../../core/model/probability";
import { DEFAULT_FILTER, isDefaultFilter, type ListParams } from "../app/list-params";
import { useMessages } from "../i18n";
import { tagLabel } from "../labels";
import { Button } from "../ui/Button";
import { CloseIcon } from "../ui/CloseIcon";
import type { EpicChoices } from "./epic-choices";
import { toggledOrUnset } from "./filter-toggle";
import type { ListMessages } from "./messages.ru";
import styles from "./Toolbar.module.css";

type Filter = ListParams["filter"];
type AppliedFilter = { id: string; isTag?: true; label: string; reset: Partial<Filter> };

export function probabilityLabel(list: ListMessages, value: Filter["probability"]): string {
  if (value === "none") return list.probabilityUnestimated;
  return value === undefined ? list.probability : list.probabilityRange(value.min ?? 0, value.max ?? MAX_PROBABILITY);
}

export function epicLabel(list: ListMessages, choices: EpicChoices, value: Filter["epic"]): string {
  if (typeof value === "string") return list.epicPrefix(choices.epics.find((epic) => epic.id === value)?.title ?? value);
  return list.epicPrefix(value === null ? list.noEpicLabel : list.anyEpicLabel);
}

export function appliedFiltersOf(filter: Filter, choices: EpicChoices, list: ListMessages, core: CoreMessages): AppliedFilter[] {
  const active: AppliedFilter[] = (filter.tags ?? []).map((tag) => ({ id: "tag:" + tag, isTag: true, label: tagLabel(tag), reset: { tags: toggledOrUnset(filter.tags, tag) } }));
  if (!isDefaultFilter({ statuses: filter.statuses })) {
    const value = filter.statuses?.map(core.statusLabel).join(", ");
    const label = value === undefined ? list.allStatuses : value || list.noStatuses;
    active.push({ id: "status", label: list.filterValue(list.status, label), reset: { statuses: DEFAULT_FILTER.statuses } });
  }
  for (const priority of filter.priorities ?? []) {
    active.push({ id: "priority:" + priority, label: core.priorityLabel(priority), reset: { priorities: toggledOrUnset(filter.priorities, priority) } });
  }
  if (filter.probability !== undefined) active.push({ id: "probability", label: probabilityLabel(list, filter.probability), reset: { probability: undefined } });
  if (filter.epic !== undefined) active.push({ id: "epic", label: epicLabel(list, choices, filter.epic), reset: { epic: undefined } });
  if (filter.type !== undefined) active.push({ id: "type", label: core.typeLabel(filter.type), reset: { type: undefined } });
  if (filter.onlyUnblocked) active.push({ id: "unblocked", label: list.withoutBlockers, reset: { onlyUnblocked: undefined } });
  if (filter.onlyAutoClosed) active.push({ id: "autoClosed", label: list.autoClosedChip, reset: { onlyAutoClosed: undefined } });
  return active;
}

export function AppliedFilters({ filters, onRemove, onReset }: { filters: AppliedFilter[]; onRemove: (filter: AppliedFilter) => void; onReset: () => void }) {
  const { list } = useMessages();
  return (
    <div className={styles.line} role="group" aria-label={list.activeFilters}>
      {filters.map((filter) => (
        <Button key={filter.id} className={styles.appliedFilter} aria-label={list.removeFilter(filter.label)} onClick={() => onRemove(filter)}>
          <span>{filter.label}</span>
          <CloseIcon />
        </Button>
      ))}
      <Button className={styles.resetFilters} onClick={onReset}>
        {list.resetFilters}
      </Button>
    </div>
  );
}
