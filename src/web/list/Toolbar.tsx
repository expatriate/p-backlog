import { useRef, useState } from "react";
import { normalizeText } from "../../core/model/query";
import { DEFAULT_FILTER, type ListParams } from "../app/list-params";
import { useMessages } from "../i18n";
import { tagLabel } from "../labels";
import { MenuOption, MenuOptions } from "../ui/Menu";
import { Popover, POPOVER_INITIAL_FOCUS } from "../ui/Popover";
import { AppliedFilters, appliedFiltersOf } from "./AppliedFilters";
import type { EpicChoices } from "./epic-choices";
import { withTagToggled } from "./filter-toggle";
import { ToolbarFilters } from "./ToolbarFilters";
import styles from "./Toolbar.module.css";

export type ToolbarProps = {
  params: ListParams;
  onChange: (params: ListParams) => void;
  tags: string[];
  epicChoices: EpicChoices;
  autoClosedCount: number;
};

export function Toolbar({ params, onChange, tags, epicChoices, autoClosedCount }: ToolbarProps) {
  const { list, core } = useMessages();
  const { filter } = params;
  const setFilter = (patch: Partial<ListParams["filter"]>, sort = params.sort) => onChange({ filter: { ...filter, ...patch }, sort });
  const filtersTrigger = useRef<HTMLButtonElement>(null);
  const tagsTrigger = useRef<HTMLButtonElement>(null);
  const active = appliedFiltersOf(filter, epicChoices, list, core);
  const filtersCount = active.filter(({ isTag }) => !isTag).length;
  const selectedTags = filter.tags ?? [];
  const removeFilter = (item: (typeof active)[number]) => {
    const keepTagsButton = tags.length > 0 || selectedTags.length > 1;
    (item.isTag && keepTagsButton ? tagsTrigger.current : filtersTrigger.current)?.focus();
    setFilter(item.reset);
  };
  const toggleTag = (tag: string) => {
    const next = withTagToggled(params, tag);
    if (tags.length === 0 && next.filter.tags === undefined) filtersTrigger.current?.focus();
    onChange(next);
  };
  const resetFilters = () => {
    filtersTrigger.current?.focus();
    onChange({ ...params, filter: { ...DEFAULT_FILTER, query: filter.query } });
  };

  return (
    <div className={styles.toolbar}>
      <div className={styles.controls}>
        <SearchField query={filter.query ?? ""} onChange={(query) => setFilter({ query: query || undefined })} />
        <div className={styles.actions}>
          {(tags.length > 0 || selectedTags.length > 0) && (
            <Popover triggerRef={tagsTrigger} triggerProps={{ className: styles.filterTrigger }} trigger={list.tagCount(selectedTags.length)}>
              <TagOptions tags={tags} selected={selectedTags} onToggle={toggleTag} />
            </Popover>
          )}
          <Popover triggerRef={filtersTrigger} triggerProps={{ className: styles.filterTrigger }} trigger={list.filterCount(filtersCount)}>
            <ToolbarFilters filter={filter} epicChoices={epicChoices} autoClosedCount={autoClosedCount} setFilter={setFilter} />
          </Popover>
        </div>
      </div>
      {active.length > 0 && <AppliedFilters filters={active} onRemove={removeFilter} onReset={resetFilters} />}
    </div>
  );
}

type SearchEditing = { text: string; awaitingEcho: readonly string[] };

function SearchField({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const { list } = useMessages();
  const [editing, setEditing] = useState<SearchEditing>();
  const [seenQuery, setSeenQuery] = useState(query);
  if (query !== seenQuery) {
    setSeenQuery(query);
    if (editing !== undefined) setEditing(withUrlQuery(editing, query));
  }

  return (
    <input
      type="search"
      className={styles.search}
      value={editing?.text ?? query}
      placeholder={list.searchPlaceholder}
      aria-label={list.searchLabel}
      onFocus={() => setEditing({ text: query, awaitingEcho: [] })}
      onBlur={() => setEditing(undefined)}
      onChange={(event) => {
        const text = event.target.value;
        setEditing((current) => ({ text, awaitingEcho: [...(current?.awaitingEcho ?? []), text] }));
        onChange(text);
      }}
    />
  );
}

function TagOptions({ tags, selected, onToggle }: { tags: string[]; selected: readonly string[]; onToggle: (tag: string) => void }) {
  const { list } = useMessages();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const needle = normalizeText(query.trim().replace(/^#/u, ""));
  const matches = [...new Set([...tags, ...selected])].filter((tag) => normalizeText(tag).includes(needle));
  const choose = (tag: string) => {
    if (!tags.includes(tag) && (tags.length > 0 || selected.length > 1)) search.current?.focus();
    onToggle(tag);
  };

  return (
    <>
      <input
        ref={search}
        type="search"
        {...POPOVER_INITIAL_FOCUS}
        className={styles.tagSearch}
        value={query}
        placeholder={list.findTag}
        aria-label={list.findTag}
        onChange={(event) => setQuery(event.target.value)}
      />
      {matches.length > 0 ? (
        <MenuOptions label={list.tagOptions}>
          {matches.map((tag) => (
            <MenuOption key={tag} pressed={selected.includes(tag)} initialFocus={false} onChoose={() => choose(tag)}>
              <span className={styles.tagName}>{tagLabel(tag)}</span>
            </MenuOption>
          ))}
        </MenuOptions>
      ) : (
        <p className={styles.noTags} role="status">
          {list.noTagsMatch}
        </p>
      )}
    </>
  );
}

function withUrlQuery(editing: SearchEditing, query: string): SearchEditing {
  const echoIndex = editing.awaitingEcho.indexOf(query);
  const changedElsewhere = echoIndex === -1;
  if (changedElsewhere) return { text: query, awaitingEcho: [] };
  return { text: editing.text, awaitingEcho: editing.awaitingEcho.slice(echoIndex + 1) };
}
