import {
  defaultDropAnimation,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type CollisionDetection,
  type DragMoveEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type Over,
} from "@dnd-kit/core";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";

import { ErrorState } from "@/components/states/error-state";
import { StatusRail } from "@/components/status-rail";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useMediaQuery } from "@/hooks/use-media-query";
import { TASK_STATUSES, type Task, type WorkspaceMember } from "@/lib/api/responses";
import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";

import { boardKey, useBoard, useLoadMoreColumn } from "./api";
import { BoardCard, DragCard } from "./board-card";
import {
  place,
  placementFor,
  take,
  useMoveTask,
  useMovingTaskIds,
  type Placement,
} from "./move-task";
import type { BoardColumnData } from "./schemas";
import type { TaskSearch } from "./search";
import { SectionError } from "./section-error";
import { startOfToday } from "./task-format";

// The settle after a pointer drop (animate: ≤250ms, ease-out, no bounce).
const dropAnimation = {
  ...defaultDropAnimation,
  duration: 200,
  easing: "cubic-bezier(0.23, 1, 0.32, 1)",
};

/** Pointer drops land on the column under the pointer; keyboard moves on the card's rect. */
const collisions: CollisionDetection = (args) => {
  if (!args.pointerCoordinates) return rectIntersection(args);
  const under = pointerWithin(args);
  return under.length > 0 ? under : rectIntersection(args);
};

/** The other cards of a column as laid out now, top to bottom (the dragged one left out). */
function cardRects(status: TaskStatus, activeId: unknown): DOMRect[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-status="${status}"] [data-task-id]`)]
    .filter((el) => el.dataset.taskId !== activeId)
    .map((el) => el.getBoundingClientRect());
}

/** The slot a card whose middle is at `y` would drop into: the number of cards above it. */
function slotAt(rects: DOMRect[], y: number): number {
  return rects.filter((r) => r.top + r.height / 2 < y).length;
}

/** The height a card's middle has to be at to drop into `slot`. */
function slotY(rects: DOMRect[], slot: number): number | undefined {
  const first = rects[0];
  const last = rects[rects.length - 1];
  if (!first || !last) return undefined;
  if (slot <= 0) return first.top;
  if (slot >= rects.length) return last.bottom;
  const above = rects[slot - 1];
  const below = rects[slot];
  return above && below ? (above.bottom + below.top) / 2 : undefined;
}

const statusOf = (active: Active | null, over: Over | null) =>
  (over?.id ?? (active?.data.current as { task: Task } | undefined)?.task.status) as
    TaskStatus | undefined;

/**
 * Left and right arrows move a picked-up card to the top of the next column; up and down
 * move it one place within its column.
 */
const boardCoordinates: KeyboardCoordinateGetter = (
  event,
  { context: { active, over, collisionRect, droppableRects } },
) => {
  if (!collisionRect) return undefined;
  const from = statusOf(active, over);
  if (!from) return undefined;
  const half = collisionRect.height / 2;
  if (event.code === "ArrowRight" || event.code === "ArrowLeft") {
    event.preventDefault();
    const target =
      TASK_STATUSES[TASK_STATUSES.indexOf(from) + (event.code === "ArrowRight" ? 1 : -1)];
    const rect = target && droppableRects.get(target);
    if (!target || !rect) return undefined;
    const top = slotY(cardRects(target, active?.id), 0);
    return {
      x: rect.left + (rect.width - collisionRect.width) / 2,
      y: top === undefined ? collisionRect.top : top - half,
    };
  }
  if (event.code === "ArrowUp" || event.code === "ArrowDown") {
    event.preventDefault();
    const rects = cardRects(from, active?.id);
    const now = slotAt(rects, collisionRect.top + half);
    const next = Math.max(0, Math.min(rects.length, now + (event.code === "ArrowDown" ? 1 : -1)));
    const y = next === now ? undefined : slotY(rects, next);
    return y === undefined ? undefined : { x: collisionRect.left, y: y - half };
  }
  return undefined;
};

/** Where a dragged card would land: a column and a slot among its other cards. */
interface Slot {
  status: TaskStatus;
  index: number;
}

function slotOf(active: Active, over: Over | null): Slot | null {
  const status = over?.id as TaskStatus | undefined;
  const rect = active.rect.current.translated;
  if (!status || !rect) return null;
  return { status, index: slotAt(cardRects(status, active.id), rect.top + rect.height / 2) };
}

/**
 * The board: one column per status, in the order people set by dragging, all loaded in one
 * request (50 cards a column, more on demand) with the list's filters. Cards move between
 * columns and within one by pointer, touch (press and hold) or keyboard; the change is saved
 * at once and undone if the save fails.
 */
export function TaskBoard({
  workspaceId,
  projectId,
  projectKey,
  search,
  members,
  canMove,
  filtered,
}: {
  workspaceId: string;
  projectId: string;
  projectKey: string;
  search: TaskSearch;
  members: WorkspaceMember[] | undefined;
  canMove: boolean;
  filtered: boolean;
}) {
  const board = useBoard(workspaceId, projectId, search);
  const key = useMemo(
    () => boardKey(workspaceId, projectId, search),
    [workspaceId, projectId, search],
  );
  const move = useMoveTask(workspaceId, projectKey, key);
  // The card just dropped, drawn in its new place in the same render that ends the drag. The
  // cache update comes later (the mutation awaits cancelQueries, and the cache reaches React on
  // a timer), and dnd-kit measures the card's spot for its drop animation in that first render:
  // without this the card flew back to where it started, then jumped to its new place.
  const [landing, setLanding] = useState<{ task: Task; placement: Placement } | null>(null);
  const shown = useMemo(
    () =>
      board.data && landing
        ? place(take(board.data, landing.task.id), landing.task, landing.placement)
        : board.data,
    [board.data, landing],
  );
  const moving = useMovingTaskIds();
  const [dragged, setDragged] = useState<{ task: Task; keyboard: boolean } | null>(null);
  // Where the card would land now: drawn as a line between cards.
  const [slot, setSlot] = useState<Slot | null>(null);
  // The same for the announcements, which dnd-kit calls after a drop has cleared the state.
  const slotRef = useRef<Slot | null>(null);
  const announced = useRef<Slot | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // After a keyboard drop the card is drawn anew in its column (and again if the save fails):
  // focus follows it there until the save settles.
  const refocus = useRef<string | null>(null);
  const instructionsId = useId();

  const sensors = useSensors(
    // A few pixels of travel first, so a click still opens the task.
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    // Press and hold: a swipe keeps scrolling the page.
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    // Enter stays the link's (it opens the task); Space picks the card up and puts it down.
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
      coordinateGetter: boardCoordinates,
      // A column past the middle of the board scrolls into place under the card. Instant, so
      // quick presses land where they should (and keyboard moves don't animate).
      scrollBehavior: "instant",
    }),
  );

  const byId = useMemo(() => new Map(members?.map((m) => [m.userId, m])), [members]);
  const today = startOfToday();
  const name = (task: Task) => `${projectKey}-${String(task.number)}`;
  const taskOf = (data: unknown) => (data as { task: Task } | undefined)?.task;
  const column = (id: unknown) => STATUS_LABEL[id as TaskStatus];
  /** The cards of a column other than `id`, as shown. */
  const othersIn = (status: TaskStatus, id: string) =>
    (shown?.[status].items ?? []).filter((t) => t.id !== id);
  /** Whether dropping into the slot would leave the card where it is. */
  const staysPut = (task: Task, at: Slot) =>
    at.status === task.status &&
    at.index === (shown?.[task.status].items ?? []).findIndex((t) => t.id === task.id);

  const track = ({ active, over }: Pick<DragMoveEvent, "active" | "over">) => {
    const next = slotOf(active, over);
    slotRef.current = next;
    setSlot((prev) => (prev?.status === next?.status && prev?.index === next?.index ? prev : next));
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const task = taskOf(active.data.current);
      return task
        ? `Picked up ${name(task)}, in ${column(task.status)}. Up and down arrows move it within the column, left and right to another column. Space drops it, Escape cancels.`
        : undefined;
    },
    // Within a column only: a new column is announced by onDragOver, which comes after.
    onDragMove: ({ active, over }) => {
      const task = taskOf(active.data.current);
      const at = slotOf(active, over);
      // Until the card first moves, it's where it was picked up.
      const last =
        announced.current ??
        (task && {
          status: task.status,
          index: (shown?.[task.status].items ?? []).findIndex((t) => t.id === task.id),
        });
      announced.current = at;
      if (!task || !at || !last || last.status !== at.status || last.index === at.index) {
        return undefined;
      }
      const count = othersIn(at.status, task.id).length + 1;
      return `Position ${String(at.index + 1)} of ${String(count)} in ${column(at.status)}.`;
    },
    onDragOver: ({ over }) => (over ? `Over ${column(over.id)}.` : "Not over a column."),
    onDragEnd: ({ active, over }) => {
      const task = taskOf(active.data.current);
      if (!task) return undefined;
      const at = slotRef.current;
      if (!over || !at || staysPut(task, at)) {
        return `${name(task)} stays in ${column(task.status)}.`;
      }
      return over.id !== task.status
        ? `Moved ${name(task)} to ${column(over.id)}.`
        : `Moved ${name(task)} to position ${String(at.index + 1)} in ${column(over.id)}.`;
    },
    onDragCancel: ({ active }) => {
      const task = taskOf(active.data.current);
      return task ? `Cancelled. ${name(task)} stays in ${column(task.status)}.` : undefined;
    },
  };

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const task = taskOf(active.data.current);
    slotRef.current = null;
    announced.current = null;
    if (task) setDragged({ task, keyboard: activatorEvent instanceof KeyboardEvent });
  };

  if (board.isError) {
    return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisions}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            "Press Space to pick up the task. Then the up and down arrows move it within its column, and the left and right arrows to another column. Space again drops it, Escape cancels. Enter opens the task.",
        },
      }}
      onDragStart={onDragStart}
      onDragMove={track}
      onDragOver={track}
      onDragCancel={() => {
        setDragged(null);
        setSlot(null);
      }}
      onDragEnd={({ active, over }) => {
        setDragged(null);
        setSlot(null);
        const task = taskOf(active.data.current);
        const to = over?.id as TaskStatus | undefined;
        const at = slotRef.current?.status === to ? slotRef.current : null;
        if (!task || !to || !shown) return;
        // A drop with no slot measured lands on top of the column, as the API's default.
        const target = at ?? { status: to, index: 0 };
        if (staysPut(task, target)) return;
        const placement = placementFor(othersIn(to, task.id), target.index, {
          filtered,
          hasMore: shown[to].pageInfo.hasNextPage,
        });
        if (dragged?.keyboard) refocus.current = task.id;
        setLanding({ task: { ...task, status: to }, placement });
        move.mutate(
          { task, to, placement },
          {
            // After the cache has told the columns (it does so on a timer of its own).
            onSettled: () => {
              // The cache holds the move by now (or has put the card back after a failure).
              setLanding((now) => (now?.task.id === task.id ? null : now));
              setTimeout(() => {
                refocus.current = null;
              }, 0);
            },
          },
        );
      }}
    >
      {canMove && (
        <p id={instructionsId} className="sr-only">
          Press Space to move this task.
        </p>
      )}
      <div className="group/board">
        {/* relative: visually hidden text in off-screen columns is positioned, and would
          otherwise stretch the page past this scroll area. */}
        <div className="relative -mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
          {TASK_STATUSES.map((status) => (
            <BoardColumn
              key={status}
              workspaceId={workspaceId}
              projectId={projectId}
              status={status}
              data={shown?.[status]}
              search={search}
              filtered={filtered}
              dragging={dragged?.task}
              dropAt={
                dragged && slot?.status === status && !staysPut(dragged.task, slot)
                  ? slot.index
                  : undefined
              }
            >
              {(task, drop) => (
                <BoardCard
                  key={task.id}
                  task={task}
                  projectKey={projectKey}
                  assignee={task.assigneeId ? byId.get(task.assigneeId) : undefined}
                  today={today}
                  canMove={canMove && !moving.has(task.id)}
                  selected={task.id === search.task}
                  instructionsId={instructionsId}
                  refocus={refocus}
                  drop={drop}
                />
              )}
            </BoardColumn>
          ))}
        </div>
        {canMove && <KeyboardHint moving={!!dragged?.keyboard} />}
      </div>
      {/* Keyboard moves and reduced motion skip the settle: the card just lands. */}
      <DragOverlay dropAnimation={dragged?.keyboard || reducedMotion ? null : dropAnimation}>
        {dragged && (
          <DragCard
            task={dragged.task}
            projectKey={projectKey}
            assignee={dragged.task.assigneeId ? byId.get(dragged.task.assigneeId) : undefined}
            today={today}
          />
        )}
      </DragOverlay>
    </DndContext>
  );
}

function BoardColumn({
  workspaceId,
  projectId,
  status,
  data,
  search,
  filtered,
  dragging,
  dropAt,
  children,
}: {
  workspaceId: string;
  projectId: string;
  status: TaskStatus;
  /** Undefined while the board loads. */
  data: BoardColumnData | undefined;
  search: TaskSearch;
  filtered: boolean;
  /** The card being dragged, if any. */
  dragging: Task | undefined;
  /** The slot (among the other cards) the dragged card would drop into here. */
  dropAt: number | undefined;
  children: (task: Task, drop: "before" | "after" | undefined) => ReactNode;
}) {
  const more = useLoadMoreColumn(workspaceId, projectId, search);
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const headingId = useId();
  const rows = data?.items;
  const total = data?.pageInfo.total;
  const count = data
    ? total !== undefined
      ? total.toLocaleString()
      : `${data.items.length.toLocaleString()}${data.pageInfo.hasNextPage ? "+" : ""}`
    : undefined;
  const shown = total ?? rows?.length ?? 0;
  const endCursor = data?.pageInfo.hasNextPage ? data.pageInfo.endCursor : null;

  // The drop line: above the card now at the slot, or under the last one.
  const drops = useMemo(() => {
    const marks = new Map<string, "before" | "after">();
    if (dropAt === undefined || !rows) return marks;
    const others = rows.filter((t) => t.id !== dragging?.id);
    const at = others[dropAt];
    const last = others[others.length - 1];
    if (at) marks.set(at.id, "before");
    else if (last) marks.set(last.id, "after");
    return marks;
  }, [rows, dragging, dropAt]);

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      data-status={status}
      data-over={isOver || undefined}
      className="flex w-72 max-w-[80vw] shrink-0 flex-col rounded-lg border bg-muted transition-colors duration-150 data-over:border-primary data-over:bg-accent"
    >
      <h3
        id={headingId}
        className="flex h-9 shrink-0 items-center justify-between gap-2 px-2.5 text-xs font-medium"
      >
        <StatusRail status={status} />
        {count && (
          <span className="text-muted-foreground tabular-nums">
            <span className="sr-only">, </span>
            {count}
            <span className="sr-only"> {shown === 1 ? "task" : "tasks"}</span>
          </span>
        )}
      </h3>
      <div className="flex max-h-[max(24rem,calc(100dvh-16rem))] min-h-24 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
        {!rows ? (
          <div role="status" aria-busy="true">
            <span className="sr-only">Loading {STATUS_LABEL[status]}…</span>
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="mb-1.5 h-20 w-full" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="rounded-md border border-dashed px-2.5 py-6 text-center text-xs text-muted-foreground">
            {filtered ? "No matches" : "No tasks"}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {rows.map((task) => children(task, drops.get(task.id)))}
          </ul>
        )}
        {more.isError && (
          <div className="px-1 py-2">
            <SectionError
              what="More tasks"
              error={more.error}
              onRetry={() => {
                if (endCursor) more.mutate({ status, cursor: endCursor });
              }}
            />
          </div>
        )}
        {endCursor && !more.isError && (
          <Button
            variant="ghost"
            size="sm"
            className={cn("shrink-0", more.isPending && "text-muted-foreground")}
            pending={more.isPending}
            onClick={() => {
              more.mutate({ status, cursor: endCursor });
            }}
          >
            {more.isPending ? <Spinner data-icon="inline-start" /> : null}
            Show more
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * The keys, on screen, while a card has keyboard focus (never for mouse users): sighted
 * keyboard users had no way to find out. Screen readers get the same from the instructions
 * and announcements, so this is hidden from them.
 */
function KeyboardHint({ moving }: { moving: boolean }) {
  return (
    <p
      aria-hidden
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-4 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md",
        moving ? "flex" : "hidden group-has-[a:focus-visible]/board:flex",
      )}
    >
      {moving ? (
        <>
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> reorder
          </span>
          <span>
            <Kbd>←</Kbd> <Kbd>→</Kbd> change column
          </span>
          <span>
            <Kbd>Space</Kbd> drop
          </span>
          <span>
            <Kbd>Esc</Kbd> cancel
          </span>
        </>
      ) : (
        <>
          <span>
            <Kbd>Space</Kbd> move
          </span>
          <span>
            <Kbd>Enter</Kbd> open
          </span>
        </>
      )}
    </p>
  );
}
