import { useEffect, useId, useMemo, useRef, type FocusEvent, type RefObject } from "react";
import { useNavigate, useParams, useSearchParams, type SetURLSearchParams } from "react-router";
import type { TasksResponse } from "../../core/api/contract";
import { listPath } from "../../core/api/web-paths";
import { AllTasksProvider, useAllTasks } from "../app/all-tasks";
import { RequestFailure } from "../app/RequestFailure";
import { useMessages } from "../i18n";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { PageHeading, PageHint, type PageHintState } from "../ui/Page";
import { useSettledValue } from "../ui/use-settled-value";
import { useDocumentTitle } from "../ui/use-document-title";
import { useStatusFocus } from "../ui/use-status-focus";
import { TaskPanel } from "../task/TaskPanel";
import type { ListMessages } from "./messages.ru";
import { actionsShortcutLabel, useKeyboardHints } from "./actions-shortcut";
import { ListFooter } from "./ListFooter";
import { LayoutSwitch } from "./LayoutSwitch";
import { SavedViews } from "./SavedViews";
import { Toolbar } from "./Toolbar";
import { TaskTable } from "./TaskTable";
import { useSeenTasks } from "./use-seen-tasks";
import { useOpenedTask } from "./use-opened-task";
import { useTaskSelection } from "./use-task-selection";
import { useTaskListView, type TaskListView } from "./use-task-list-view";
import { withTagToggled } from "./filter-toggle";
import { DEFAULT_FILTER, isDefaultFilter, pickSortKey, readLayout, readListParams, withLayout, writeListParams, type ListLayout, type ListParams } from "../app/list-params";
import { TaskBoard } from "./board/TaskBoard";
import styles from "./TaskListPage.module.css";

const COUNT_ANNOUNCE_DELAY_MS = 500;

export function TaskListPage() {
  const { app, list } = useMessages();
  const { projectId, taskId } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();

  const searchKey = search.toString();
  const params = useMemo(() => readListParams(new URLSearchParams(searchKey)), [searchKey]);
  const listView = useListViewSearch(params, searchKey, setSearch);
  const { layout, onBoard } = listView;
  const listing = useTaskListView(params, projectId);
  const { openedTask, gone, missingTaskId } = useOpenedTask(listing.all.tasks, taskId, listing.tasksLoaded);
  const { isNew, markSeen } = useSeenTasks(listing.tasksLoaded ? listing.all.tasks : undefined);
  const boardTasks = useMemo(() => (onBoard ? listing.table.tasks.filter((task) => task.type === "task") : undefined), [onBoard, listing.table.tasks]);
  const visibleIds = useMemo(() => listing.table.tasks.map((task) => task.id), [listing.table.tasks]);
  const loadedIds = useMemo(() => new Set(listing.all.tasks.map((task) => task.id)), [listing.all.tasks]);
  const listAddress = listPath(projectId);
  const selection = useTaskSelection(visibleIds, listAddress, loadedIds);
  const keysHintId = useId();
  const keyboardHints = useKeyboardHints();

  useEffect(() => {
    if (openedTask !== undefined) markSeen(openedTask);
  }, [openedTask, markSeen]);

  const viewTitle = viewTitleFor(list, listing.projectName, params.filter.onlyAutoClosed === true);
  useDocumentTitle(app.docTitle(openedTask === undefined ? viewTitle : `${openedTask.id} · ${openedTask.title}`));

  const setParams = (next: ListParams) => setSearch(withLayout(writeListParams(next), layout), { replace: true });
  const heading = useRef<HTMLHeadingElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const statusFocus = useStatusFocus(listing.settled, heading);

  return (
    <AllTasksProvider value={listing.all}>
      <main id="content" tabIndex={-1} className={styles.page}>
        <div className={styles.list} data-quiet-scrollbar onFocus={(event) => revealFocusAboveFooter(event, footer.current)}>
          <TaskListHeading heading={heading} title={viewTitle} scope={listAddress} view={listView} />
          <Toolbar params={params} onChange={setParams} {...listing.filterChoices} />

          <MissingTaskNote taskId={missingTaskId} />

          <ParseErrorsNote parseErrors={listing.parseErrors} />

          {listing.content === "table" && keyboardHints && <KeysHint id={keysHintId} onBoard={onBoard} />}

          <div className={onBoard ? styles.boardWrap : styles.tableWrap}>
            <ListStatus boardCount={boardTasks?.length} view={listing} filter={params.filter} onFilterChange={(filter) => setParams({ ...params, filter })} statusFocus={statusFocus} />
            {boardTasks && (listing.content === "table" || listing.content === "empty") && <TaskBoard tasks={boardTasks} statuses={params.filter.statuses} openedId={openedTask?.id} />}
            {listing.content === "table" && !onBoard && (
              <TaskTable
                {...listing.table}
                openedId={openedTask?.id}
                onSort={(key) => setParams({ ...params, sort: pickSortKey(listing.table.sort, key) })}
                isNew={isNew}
                selectedTags={params.filter.tags ?? []}
                onToggleTag={(tag) => setParams(withTagToggled(params, tag))}
                selection={selection}
                describedBy={keyboardHints ? keysHintId : undefined}
              />
            )}
          </div>
          {!onBoard && <ListFooter key={listAddress} selection={selection} ref={footer} />}
        </div>

        {openedTask && <TaskPanel key={openedTask.id} task={openedTask} onClose={() => void navigate({ pathname: listAddress, search: searchKey })} gone={gone} />}
      </main>
    </AllTasksProvider>
  );
}

function revealFocusAboveFooter({ currentTarget, target }: FocusEvent<HTMLDivElement>, footer: HTMLDivElement | null) {
  if (footer === null || footer.offsetHeight === 0 || !currentTarget.contains(target) || footer.contains(target)) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== target || !footer.isConnected) return;
    const margin = Number.parseFloat(getComputedStyle(target).scrollMarginBlockEnd) || 0;
    if (target.getBoundingClientRect().bottom + margin > footer.getBoundingClientRect().top) {
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}

function TaskListHeading({ heading, title, scope, view }: { heading: RefObject<HTMLHeadingElement | null>; title: string; scope: string; view: ReturnType<typeof useListViewSearch> }) {
  return (
    <PageHeading
      ref={heading}
      actions={
        <div className={styles.viewActions}>
          <SavedViews key={scope} scope={scope} search={view.savedSearch} onApply={view.applySavedView} />
          <LayoutSwitch layout={view.layout} onChange={view.setLayout} />
        </div>
      }
    >
      {title}
    </PageHeading>
  );
}

function useListViewSearch(params: ListParams, searchKey: string, setSearch: SetURLSearchParams) {
  const layout = readLayout(new URLSearchParams(searchKey));
  const setLayout = (next: ListLayout) => setSearch(withLayout(new URLSearchParams(searchKey), next), { replace: true });
  const applySavedView = (value: string) => {
    const saved = new URLSearchParams(value);
    setSearch(withLayout(writeListParams(readListParams(saved)), readLayout(saved)));
  };
  return { layout, onBoard: layout === "board", setLayout, applySavedView, savedSearch: withLayout(writeListParams(params), layout).toString() };
}

function MissingTaskNote({ taskId }: { taskId: string | undefined }) {
  const { core, list } = useMessages();
  const { index } = useAllTasks();
  const unparsedFile = taskId === undefined ? undefined : index.notLoaded.get(taskId);
  return (
    <Notice className={styles.warning} shown={taskId !== undefined} role="status">
      {taskId !== undefined && (unparsedFile === undefined ? list.missingTask(taskId) : core.taskNotLoaded(taskId, unparsedFile))}
    </Notice>
  );
}

function KeysHint({ id, onBoard }: { id: string; onBoard: boolean }) {
  const { list } = useMessages();
  return (
    <p id={id} className={styles.keysHint}>
      {onBoard ? list.dragInstructions : list.selectionKeysHint(actionsShortcutLabel())}
    </p>
  );
}

function ParseErrorsNote({ parseErrors }: { parseErrors: TasksResponse["errors"] }) {
  const { list } = useMessages();
  return (
    <Notice as="div" className={styles.warning} shown={parseErrors.length > 0} role="status">
      {parseErrors.length > 0 && (
        <>
          <strong>{list.parseErrorsTitle}</strong>
          <ul>
            {parseErrors.map((parseError) => (
              <li key={parseError.path}>
                {parseError.path} — {parseError.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </Notice>
  );
}

type ListStatusProps = {
  view: TaskListView;
  boardCount: number | undefined;
  filter: ListParams["filter"];
  onFilterChange: (filter: ListParams["filter"]) => void;
  statusFocus: ReturnType<typeof useStatusFocus>;
};

function ListStatus({ boardCount, view: { content, settled, request, empty, table }, filter, onFilterChange, statusFocus: { status, keepFocus } }: ListStatusProps) {
  const { list } = useMessages();
  const shownCount = boardCount ?? table.tasks.length;
  const announcedCount = useSettledValue(settled ? shownCount : null, COUNT_ANNOUNCE_DELAY_MS) ?? shownCount;
  const retry = () => {
    keepFocus();
    return request.refetch();
  };
  const changeFilter = (next: ListParams["filter"]) => {
    keepFocus();
    onFilterChange(next);
  };
  return (
    <PageHint ref={status} state={listHintState(content, settled)}>
      {request.error !== null && <RequestFailure error={request.error} onRetry={retry} />}
      {content === "loading" && <p>{list.loadingTasks}</p>}
      {content === "unknownProject" && <p>{list.unknownProject}</p>}
      {content === "unparsedProject" && <p>{list.unparsedProject}</p>}
      {content === "empty" && <EmptyList {...empty} filter={filter} onFilterChange={changeFilter} />}
      {settled && <p>{boardCount === undefined ? list.taskCount(announcedCount) : list.boardCount(announcedCount)}</p>}
    </PageHint>
  );
}

function listHintState(content: TaskListView["content"], settled: boolean): PageHintState {
  if (settled) return "hidden";
  return content === "loading" ? "waiting" : "shown";
}

function EmptyList({ hasTasks, hiddenOpen, filter, onFilterChange }: { hasTasks: boolean; hiddenOpen: number; filter: ListParams["filter"]; onFilterChange: (filter: ListParams["filter"]) => void }) {
  const { list } = useMessages();
  const hiddenNote = list.hiddenOpenNote(hiddenOpen);
  if (!hasTasks) {
    if (hiddenOpen > 0) return <p>{list.noTasksInScope(hiddenNote)}</p>;
    return (
      <p>
        {list.noTasksYet((text) => (
          <code key={text} className="inline-code">
            {text}
          </code>
        ))}
      </p>
    );
  }
  if (isDefaultFilter(filter)) {
    return (
      <>
        <p>{hiddenOpen > 0 ? list.noOpenTasksInScope(hiddenNote) : list.noOpenTasks}</p>
        <Button onClick={() => onFilterChange({ statuses: undefined })}>{list.showAllStatuses}</Button>
      </>
    );
  }
  return (
    <>
      <p>{list.noMatches}</p>
      {filter.query && <Button onClick={() => onFilterChange(DEFAULT_FILTER)}>{isDefaultFilter({ ...filter, query: undefined }) ? list.clearSearch : list.resetSearchAndFilters}</Button>}
    </>
  );
}

function viewTitleFor(list: ListMessages, projectName: string | undefined, onlyAutoClosed: boolean): string {
  if (onlyAutoClosed) return projectName === undefined ? list.autoClosed : list.autoClosedInProject(projectName);
  return projectName ?? list.projects;
}
