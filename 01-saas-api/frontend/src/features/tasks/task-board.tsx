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
  type Announcements,
  type CollisionDetection,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { StatusRail } from "@/components/status-rail";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useMediaQuery } from "@/hooks/use-media-query";
import { TASK_STATUSES, type Task, type WorkspaceMember } from "@/lib/api/responses";
import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";

import { tasksKey, useTasks } from "./api";
import { BoardCard, DragCard } from "./board-card";
import { useMoveTask, useMovingTaskIds } from "./move-task";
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

/** Left and right arrows move a picked-up card one column; up and down do nothing. */
const columnCoordinates: KeyboardCoordinateGetter = (
  event,
  { context: { active, over, collisionRect, droppableRects } },
) => {
  const step = event.code === "ArrowRight" ? 1 : event.code === "ArrowLeft" ? -1 : 0;
  if (!step || !collisionRect) return undefined;
  event.preventDefault();
  const from = (over?.id ?? (active?.data.current as { task: Task } | undefined)?.task.status) as
    TaskStatus | undefined;
  const target = TASK_STATUSES[TASK_STATUSES.indexOf(from ?? "BACKLOG") + step];
  const rect = target && droppableRects.get(target);
  if (!rect) return undefined;
  return { x: rect.left + (rect.width - collisionRect.width) / 2, y: collisionRect.top };
};

/**
 * The board: one column per status, each its own list (newest first, 100 at a time, like the
 * list view) with the same filters. Cards move between columns by pointer, touch (press and
 * hold) or keyboard; the status is saved at once and put back if the save fails.
 */
export function TaskBoard({
  workspaceId,
  projectId,
  projectKey,
  search,
  multiSelectKeys,
  ready,
  members,
  canMove,
  filtered,
}: {
  workspaceId: string;
  projectId: string;
  projectKey: string;
  search: TaskSearch;
  multiSelectKeys: ReadonlySet<string>;
  /** False while custom field filters wait for their definitions. */
  ready: boolean;
  members: WorkspaceMember[] | undefined;
  canMove: boolean;
  filtered: boolean;
}) {
  const columnKey = useCallback(
    (status: TaskStatus) =>
      tasksKey(workspaceId, projectId, { ...search, status }, multiSelectKeys),
    [workspaceId, projectId, search, multiSelectKeys],
  );
  const move = useMoveTask(workspaceId, projectKey, columnKey);
  const moving = useMovingTaskIds();
  const [dragged, setDragged] = useState<{ task: Task; keyboard: boolean } | null>(null);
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
      coordinateGetter: columnCoordinates,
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

  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const task = taskOf(active.data.current);
      return task
        ? `Picked up ${name(task)}, in ${column(task.status)}. Left and right arrows move it, Space drops it, Escape cancels.`
        : undefined;
    },
    onDragOver: ({ over }) => (over ? `Over ${column(over.id)}.` : "Not over a column."),
    onDragEnd: ({ active, over }) => {
      const task = taskOf(active.data.current);
      if (!task) return undefined;
      return over && over.id !== task.status
        ? `Moved ${name(task)} to ${column(over.id)}.`
        : `${name(task)} stays in ${column(task.status)}.`;
    },
    onDragCancel: ({ active }) => {
      const task = taskOf(active.data.current);
      return task ? `Cancelled. ${name(task)} stays in ${column(task.status)}.` : undefined;
    },
  };

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const task = taskOf(active.data.current);
    if (task) setDragged({ task, keyboard: activatorEvent instanceof KeyboardEvent });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisions}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            "Press Space to pick up the task, then the left and right arrows to move it to another column, and Space again to drop it. Escape cancels. Enter opens the task.",
        },
      }}
      onDragStart={onDragStart}
      onDragCancel={() => {
        setDragged(null);
      }}
      onDragEnd={({ active, over }) => {
        setDragged(null);
        const task = taskOf(active.data.current);
        const to = over?.id as TaskStatus | undefined;
        if (!task || !to || to === task.status) return;
        if (dragged?.keyboard) refocus.current = task.id;
        move.mutate(
          { task, to },
          {
            // After the cache has told the columns (it does so on a timer of its own).
            onSettled: () => {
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
          Press Space to move this task to another column.
        </p>
      )}
      {/* relative: visually hidden text in off-screen columns is positioned, and would
          otherwise stretch the page past this scroll area. */}
      <div className="relative -mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
        {TASK_STATUSES.map((status) => (
          <BoardColumn
            key={status}
            workspaceId={workspaceId}
            projectId={projectId}
            status={status}
            search={search}
            multiSelectKeys={multiSelectKeys}
            ready={ready}
            filtered={filtered}
          >
            {(task) => (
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
              />
            )}
          </BoardColumn>
        ))}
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
  search,
  multiSelectKeys,
  ready,
  filtered,
  children,
}: {
  workspaceId: string;
  projectId: string;
  status: TaskStatus;
  search: TaskSearch;
  multiSelectKeys: ReadonlySet<string>;
  ready: boolean;
  filtered: boolean;
  children: (task: Task) => ReactNode;
}) {
  const tasks = useTasks(workspaceId, projectId, { ...search, status }, multiSelectKeys, {
    wait: !ready,
  });
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const headingId = useId();
  // A card moved in can also arrive with the next page: show it once.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (tasks.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((t) => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      });
  }, [tasks.data]);
  const count = tasks.data
    ? `${rows.length.toLocaleString()}${tasks.hasNextPage ? "+" : ""}`
    : undefined;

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
            <span className="sr-only"> {rows.length === 1 ? "task" : "tasks"}</span>
          </span>
        )}
      </h3>
      <div className="flex max-h-[max(24rem,calc(100dvh-16rem))] min-h-24 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
        {tasks.isError ? (
          <div className="px-1 py-2">
            <SectionError what="Tasks" error={tasks.error} onRetry={() => void tasks.refetch()} />
          </div>
        ) : !tasks.data ? (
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
          <ul className="flex flex-col gap-1.5">{rows.map(children)}</ul>
        )}
        {tasks.hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            className={cn("shrink-0", tasks.isFetchingNextPage && "text-muted-foreground")}
            disabled={tasks.isFetchingNextPage}
            onClick={() => void tasks.fetchNextPage()}
          >
            {tasks.isFetchingNextPage ? <Spinner data-icon="inline-start" /> : null}
            Show more
          </Button>
        )}
      </div>
    </section>
  );
}
