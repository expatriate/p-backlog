import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { TASK_STATUSES, type Task, type TaskStatus } from "../../../core/model/types";
import { useAllTasks } from "../../app/all-tasks";
import { useTaskHref } from "../../app/use-task-href";
import { useMessages } from "../../i18n";
import { saveErrorText } from "../../task/save-error";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { focusDropped } from "../../ui/focus-dropped";
import { PriorityLabel } from "../../ui/PriorityLabel";
import { StatusBadge } from "../../ui/StatusBadge";
import { TaskId } from "../../ui/TaskId";
import { useMediaQuery } from "../../ui/use-media-query";
import { BlockedMarker } from "../BlockedMarker";
import { useNoticeLifetime } from "../use-notice-lifetime";
import { useScrollSpaceFor } from "../../ui/use-scroll-space";
import { taskElementOf, taskIdAttribute, useOpenedTaskInView } from "../task-elements";
import footer from "../FooterPanel.module.css";
import { boardColumns, shownStatusOf, type BoardColumn, type PendingMoves } from "./board-columns";
import { useBoardMove } from "./use-board-move";
import styles from "./TaskBoard.module.css";

const BOARD_EDGE_RATIO = 0.05;
const MOUSE_ACTIVATION = { distance: 6 };
const TOUCH_ACTIVATION = { delay: 250, tolerance: 6 };
const KEYBOARD_CODES = { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] };
const COLUMN_STEPS: Partial<Record<string, number>> = { [KeyboardCode.Left]: -1, [KeyboardCode.Right]: 1 };
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type BoardMoves = ReturnType<typeof useBoardMove>;

function useBoardAutoScroll() {
  const columnsRef = useRef<HTMLDivElement>(null);
  const pointerX = useRef(0);
  return {
    columnsRef,
    onPointerMoveCapture: (event: PointerEvent) => {
      pointerX.current = event.clientX;
    },
    canScroll: (element: Element) => {
      if (element !== columnsRef.current) return true;
      const { left, right, width } = element.getBoundingClientRect();
      return Math.min(pointerX.current - left, right - pointerX.current) <= width * BOARD_EDGE_RATIO;
    },
  };
}

export function TaskBoard({ tasks, statuses, openedId }: { tasks: readonly Task[]; statuses: readonly TaskStatus[] | undefined; openedId: string | undefined }) {
  const { list } = useMessages();
  const { tasks: allTasks } = useAllTasks();
  const moves = useBoardMove(allTasks);
  const columns = useMemo(() => boardColumns(tasks, statuses, moves.pending), [tasks, statuses, moves.pending]);
  const byId = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const [dragged, setDragged] = useState<Task | null>(null);
  const board = useRef<HTMLElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const { columnsRef, onPointerMoveCapture, canScroll } = useBoardAutoScroll();
  const clickAfterDrop = useClickAfterDrop();
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  useEscapeStaysWithDrag(dragged !== null);
  useOpenedTaskInView(board, openedId);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: MOUSE_ACTIVATION }),
    useSensor(TouchSensor, { activationConstraint: TOUCH_ACTIVATION }),
    useSensor(KeyboardSensor, { keyboardCodes: KEYBOARD_CODES, coordinateGetter: columnKeyboardCoordinates }),
  );

  const announcements = useDragAnnouncements(byId, moves.pending);

  const start = ({ active }: DragStartEvent) => setDragged(byId.get(String(active.id)) ?? null);
  const drop = async ({ active, over }: DragEndEvent) => {
    setDragged(null);
    clickAfterDrop.suppress();
    const task = byId.get(String(active.id));
    const to = over === null ? undefined : columnStatus(over.id);
    if (task === undefined || to === undefined) return;
    await moves.move(task, to);
  };
  const undo = async () => {
    const restored = await moves.undo();
    if (restored !== null) requestAnimationFrame(() => reclaimLostFocus(taskElementOf(board.current, restored)));
  };

  return (
    <section ref={board} className={styles.board} aria-label={list.board} onPointerMoveCapture={onPointerMoveCapture} onClickCapture={clickAfterDrop.onClickCapture}>
      <DndContext
        sensors={sensors}
        autoScroll={{ canScroll }}
        accessibility={{ announcements, screenReaderInstructions: { draggable: list.dragInstructions } }}
        onDragStart={start}
        onDragEnd={(event) => void drop(event)}
        onDragCancel={() => setDragged(null)}
      >
        <div ref={columnsRef} className={styles.columns} data-quiet-scrollbar>
          {columns.map((column) => (
            <BoardColumnView key={column.status} column={column} openedId={openedId} />
          ))}
        </div>
        <DragOverlay dropAnimation={reducedMotion ? null : undefined}>{dragged === null ? null : <CardContent task={dragged} lifted />}</DragOverlay>
      </DndContext>
      <MoveNotice moves={moves} undoButton={undoButton} onUndo={() => void undo()} />
    </section>
  );
}

function MoveNotice({ moves: { lastMove, failure, undoing, dismiss }, undoButton, onUndo }: { moves: BoardMoves; undoButton: RefObject<HTMLButtonElement | null>; onUndo: () => void }) {
  const { list, core, app, task: taskMessages } = useMessages();
  const notice = useRef<HTMLDivElement>(null);
  const news = useMemo(() => (lastMove === null && failure === null ? null : { lastMove, failure }), [lastMove, failure]);
  useNoticeLifetime(notice, { content: news, paused: undoing, expire: dismiss });
  useScrollSpaceFor(notice, "--main-overlay-height", news !== null);
  useEffect(() => {
    if (lastMove !== null) reclaimLostFocus(undoButton.current);
  }, [lastMove, undoButton]);

  return (
    <div ref={notice} className={news !== null ? cx(footer.panel, styles.notice) : "visually-hidden"}>
      <div role="status" className={footer.announcement}>
        {lastMove !== null && (
          <>
            <p className={footer.headline}>{list.moved(lastMove.id, core.statusLabel(lastMove.to))}</p>
            <Button ref={undoButton} busy={undoing} onClick={onUndo}>
              {list.undo}
            </Button>
          </>
        )}
      </div>
      {failure !== null && (
        <p className={footer.error} role="alert">
          {list.moveFailed(failure.id)}: {saveErrorText(failure.error, app, taskMessages)}
        </p>
      )}
    </div>
  );
}

function BoardColumnView({ column, openedId }: { column: BoardColumn; openedId: string | undefined }) {
  const { list } = useMessages();
  const headingId = useId();
  const { setNodeRef, isOver } = useDroppable({ id: column.status });
  return (
    <section ref={setNodeRef} className={cx(styles.column, isOver && styles.over)} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.columnHeading}>
        <StatusBadge status={column.status} /> <span className={styles.count}>{list.columnCount(column.tasks.length)}</span>
      </h2>
      {column.tasks.length > 0 ? (
        <ul className={styles.cards} data-quiet-scrollbar>
          {column.tasks.map((task) => (
            <BoardCard key={task.id} task={task} opened={task.id === openedId} />
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>{column.filteredOut ? list.closedHidden : list.emptyColumn}</p>
      )}
    </section>
  );
}

function BoardCard({ task, opened }: { task: Task; opened: boolean }) {
  const taskHref = useTaskHref();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: task.id });
  return (
    <li ref={setNodeRef} className={cx(styles.card, isDragging && styles.placeholder)}>
      <CardContent task={task}>
        <Link
          ref={setActivatorNodeRef}
          to={taskHref(task.id)}
          className={styles.title}
          aria-current={opened ? "true" : undefined}
          aria-describedby={attributes["aria-describedby"]}
          {...taskIdAttribute(task.id)}
          {...listeners}
        >
          {task.title}
        </Link>
      </CardContent>
    </li>
  );
}

function CardContent({ task, lifted = false, children }: { task: Task; lifted?: boolean; children?: ReactNode }) {
  const { index, tones } = useAllTasks();
  const epic = task.epic === undefined ? undefined : index.byId.get(task.epic);
  return (
    <div className={cx(styles.cardBody, "raised-surface", lifted && styles.lifted)}>
      <div className={styles.meta}>
        <TaskId id={task.id} tone={task.epic === undefined ? undefined : tones.get(task.epic)} />
        <PriorityLabel priority={task.priority} />
      </div>
      {children ?? <span className={styles.title}>{task.title}</span>}
      <div className={styles.meta}>
        <BlockedMarker task={task} className={styles.marker} />
        {epic !== undefined && (
          <span className={styles.raisedLabel} title={epic.title}>
            <TaskId id={epic.id} tone={tones.get(epic.id)} muted />
          </span>
        )}
      </div>
    </div>
  );
}

function useDragAnnouncements(byId: ReadonlyMap<string, Task>, pending: PendingMoves): Announcements {
  const { list, core } = useMessages();
  const movesToAnotherColumn = (taskId: string, columnId: UniqueIdentifier | undefined) => {
    const task = byId.get(taskId);
    const to = columnId === undefined ? undefined : columnStatus(columnId);
    return task !== undefined && to !== undefined && to !== shownStatusOf(task, pending);
  };
  const columnName = (id: UniqueIdentifier) => {
    const status = columnStatus(id);
    return status === undefined ? String(id) : core.statusLabel(status);
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => list.dragStarted(String(active.id)),
    onDragOver: ({ active, over }) => (over === null ? undefined : list.dragOver(String(active.id), columnName(over.id))),
    onDragEnd: ({ active, over }) => (movesToAnotherColumn(String(active.id), over?.id) ? undefined : list.dragStayed(String(active.id))),
    onDragCancel: ({ active }) => list.dragCancelled(String(active.id)),
  };
  return announcements;
}

function columnStatus(id: UniqueIdentifier): TaskStatus | undefined {
  return TASK_STATUSES.find((status) => status === id);
}

function reclaimLostFocus(target: HTMLElement | null): void {
  if (focusDropped()) target?.focus({ preventScroll: true });
}

const columnKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context: { collisionRect, droppableRects }, currentCoordinates }) => {
  const step = COLUMN_STEPS[event.code];
  if (step === undefined || collisionRect === null) return undefined;
  event.preventDefault();
  const columns = [...droppableRects.values()].sort((a, b) => a.left - b.left);
  const center = collisionRect.left + collisionRect.width / 2;
  const target = columns[columns.findLastIndex((rect) => rect.left <= center) + step];
  return target === undefined ? undefined : { x: target.left + (target.width - collisionRect.width) / 2, y: currentCoordinates.y };
};

function useEscapeStaysWithDrag(dragging: boolean): void {
  useEffect(() => {
    if (!dragging) return;
    const claimEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault();
    };
    document.addEventListener("keydown", claimEscape, true);
    return () => document.removeEventListener("keydown", claimEscape, true);
  }, [dragging]);
}

function useClickAfterDrop() {
  const dropped = useRef(false);
  return {
    suppress: () => {
      dropped.current = true;
      requestAnimationFrame(() => {
        dropped.current = false;
      });
    },
    onClickCapture: (event: MouseEvent) => {
      if (dropped.current && event.target instanceof Element && event.target.closest("a") !== null) event.preventDefault();
    },
  };
}
