import { useDraggable } from "@dnd-kit/core";
import { memo, useCallback, type ReactNode, type RefObject } from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import type { Task, WorkspaceMember } from "@/lib/api/responses";
import { initials } from "@/lib/initials";
import { PRIORITY_LABEL, TYPE_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";

import { SheetTaskLink } from "./task-sheet";
import { formatDue, PRIORITY_CLASS } from "./task-format";

const card = "relative flex flex-col gap-1.5 rounded-md border bg-card p-2.5 text-[13px]";

export interface CardProps {
  task: Task;
  projectKey: string;
  assignee: WorkspaceMember | undefined;
  today: number;
}

/**
 * A task on the board. The title link is the card's one tab stop: Enter opens the task,
 * Space picks the card up. A click anywhere on the card opens it (the link covers the card);
 * a pointer drag from anywhere moves it.
 */
export const BoardCard = memo(function BoardCard({
  canMove,
  selected,
  instructionsId,
  refocus,
  drop,
  ...props
}: CardProps & {
  canMove: boolean;
  selected: boolean;
  instructionsId: string;
  /** The task whose card takes focus when it appears (after a keyboard move). */
  refocus: RefObject<string | null>;
  /** A dragged card would drop just above (or under) this one: a line shows where. */
  drop?: "before" | "after" | undefined;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({
    id: props.task.id,
    data: { task: props.task },
    disabled: !canMove,
  });
  const id = props.task.id;
  const linkRef = useCallback(
    (link: HTMLAnchorElement | null) => {
      setActivatorNodeRef(link);
      // Only when focus has nowhere else to be: never taken from what the user moved to.
      if (link && refocus.current === id && document.activeElement === document.body) {
        link.focus();
      }
    },
    [setActivatorNodeRef, refocus, id],
  );
  return (
    <li
      ref={setNodeRef}
      {...(canMove ? listeners : {})}
      data-task-id={id}
      data-selected={selected || undefined}
      data-drop={drop}
      className={cn(
        card,
        canMove && "cursor-grab",
        selected && "border-primary bg-accent",
        // State indication while its copy follows the pointer.
        isDragging && "opacity-40",
        // The drop line sits in the gap between cards (6px), so nothing shifts under it.
        drop &&
          "before:pointer-events-none before:absolute before:inset-x-0 before:h-0.5 before:rounded-full before:bg-primary",
        drop === "before" && "before:-top-[5px]",
        drop === "after" && "before:-bottom-[5px]",
      )}
    >
      <CardBody
        {...props}
        title={
          <SheetTaskLink
            ref={linkRef}
            taskId={props.task.id}
            aria-describedby={canMove ? instructionsId : undefined}
            className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring"
          >
            {props.task.title}
          </SheetTaskLink>
        }
      />
    </li>
  );
});

/** The copy of a card that follows the pointer while it's dragged. */
export function DragCard(props: CardProps) {
  return (
    <div data-drag-card className={cn(card, "cursor-grabbing shadow-lg")}>
      <CardBody {...props} title={props.task.title} />
    </div>
  );
}

function CardBody({ task, projectKey, assignee, today, title }: CardProps & { title: ReactNode }) {
  const due = task.dueDate ? new Date(task.dueDate) : null;
  const open = task.status !== "DONE" && task.status !== "CANCELED";
  const overdue = !!due && open && due.getTime() < today;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate font-mono">
          {projectKey}-{task.number}
        </span>
        {task.issueType !== "TASK" && (
          <span className="shrink-0 rounded-sm border px-1 text-[11px] leading-4">
            {TYPE_LABEL[task.issueType]}
          </span>
        )}
      </span>
      <span
        className={cn(
          "line-clamp-3 break-words",
          task.status === "CANCELED" && "text-muted-foreground line-through",
        )}
      >
        {title}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs">
        <span className={PRIORITY_CLASS[task.priority]}>{PRIORITY_LABEL[task.priority]}</span>
        {due && (
          <time
            dateTime={task.dueDate ?? undefined}
            className={cn(
              "tabular-nums",
              overdue ? "font-medium text-destructive-text" : "text-muted-foreground",
            )}
          >
            {overdue ? "Overdue · " : "Due "}
            {formatDue(due)}
          </time>
        )}
        {assignee && (
          <Avatar size="sm" className="ml-auto shrink-0" title={assignee.fullName}>
            <AvatarFallback>{initials(assignee.fullName)}</AvatarFallback>
            <span className="sr-only">Assigned to {assignee.fullName}</span>
          </Avatar>
        )}
      </span>
    </>
  );
}
