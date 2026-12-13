import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { StatusRail } from "@/components/status-rail";
import { useMediaQuery } from "@/hooks/use-media-query";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Spinner } from "@/components/ui/spinner";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Task, WorkspaceMember } from "@/lib/api/responses";
import { initials } from "@/lib/initials";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";

import { SheetTaskLink } from "./task-sheet";

// 36px plus the row's 1px border. Rows are measured as they render too, so zoom or a
// different border width can't make the list drift.
const ROW_HEIGHT = 37;
/** Start fetching the next page this many rows before the end. */
const PREFETCH_ROWS = 30;

const head = "h-8 text-xs font-medium text-muted-foreground";

/**
 * Columns give way as the window narrows, so the table never scrolls sideways and the title
 * keeps room. Left out of the DOM rather than hidden with CSS: a fixed-layout table still
 * reserves width for hidden cells.
 */
function useColumns() {
  const phone = useMediaQuery("(max-width: 639px)");
  const narrow = useMediaQuery("(max-width: 1023px)");
  const medium = useMediaQuery("(max-width: 1279px)");
  // One object per layout, so unchanged rows can skip re-rendering.
  return useMemo(() => ({ id: !phone, people: !narrow, dates: !medium }), [phone, narrow, medium]);
}
type Columns = ReturnType<typeof useColumns>;

const dueFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dueFormatYear = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

// Urgent is the only priority that earns colour; the rest step down in weight.
const PRIORITY_CLASS: Record<Task["priority"], string> = {
  URGENT: "font-medium text-destructive-text",
  HIGH: "font-medium",
  MEDIUM: "",
  LOW: "text-muted-foreground",
};

/**
 * The task list: 36px rows, only the rows on screen rendered (a list can run to thousands),
 * the next page fetched as the user nears the end. The page scrolls, not the table, so the
 * header sticks to the top of the window.
 */
export function TaskTable({
  tasks,
  projectKey,
  members,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  openTaskId,
}: {
  tasks: Task[];
  projectKey: string;
  members: WorkspaceMember[] | undefined;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
  /** The task open in the side sheet: its row is marked. */
  openTaskId?: string | undefined;
}) {
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // Where the rows start on the page. Anything above the table (filter chips, a banner, the
  // window's width) can move it, and any of those changes the page's height too.
  useLayoutEffect(() => {
    const measure = () => {
      const top = (bodyRef.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
      setScrollMargin((prev) => (Math.abs(top - prev) > 1 ? top : prev));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => {
      observer.disconnect();
    };
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: tasks.length,
    estimateSize: () => ROW_HEIGHT,
    overscan: 6,
    scrollMargin,
    getItemKey: (index) => tasks[index]?.id ?? index,
    // A row that can't be measured (not laid out yet) keeps the estimate instead of 0.
    measureElement: (element, entry) =>
      (entry?.borderBoxSize[0]?.blockSize ?? element.getBoundingClientRect().height) || ROW_HEIGHT,
  });
  // Wide enough for the longest ID: the newest task has the highest number.
  const columns = useColumns();
  const columnCount = 2 + (columns.id ? 1 : 0) + (columns.people ? 2 : 0) + (columns.dates ? 2 : 0);
  const idChars = projectKey.length + 1 + Math.max(3, String(tasks[0]?.number ?? 0).length);
  const items = virtualizer.getVirtualItems();
  const lastIndex = items[items.length - 1]?.index ?? -1;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && lastIndex >= tasks.length - PREFETCH_ROWS) {
      void fetchNextPage();
    }
  }, [lastIndex, tasks.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const byId = useMemo(() => new Map(members?.map((m) => [m.userId, m])), [members]);
  const first = items[0];
  const last = items[items.length - 1];
  const padTop = first ? first.start - scrollMargin : 0;
  const padBottom = last ? virtualizer.getTotalSize() - (last.end - scrollMargin) : 0;
  const today = startOfToday();

  return (
    // overflow-x-clip, not auto: an auto container would become the header's sticky parent.
    <div className="rounded-lg border overflow-x-clip">
      <table className="w-full table-fixed text-[13px]">
        <TableHeader className="sticky top-0 z-10 bg-background">
          <TableRow className="hover:bg-transparent">
            {/* Fixed layout takes the column widths from this row. The ID column fits the
                longest ID: mono 12px is 0.6em a character, plus padding. */}
            {columns.id && (
              <TableHead
                className={cn(head, "pl-3")}
                style={{ width: `calc(${String(idChars)} * 0.45rem + 1.25rem)` }}
              >
                ID
              </TableHead>
            )}
            <TableHead className={cn(head, !columns.id && "pl-3")}>Title</TableHead>
            {/* Phones show the rail alone (its label stays for screen readers). */}
            <TableHead className={cn(head, columns.id ? "w-40" : "w-20")}>Status</TableHead>
            {columns.people && <TableHead className={cn(head, "w-24")}>Priority</TableHead>}
            {columns.people && <TableHead className={cn(head, "w-44")}>Assignee</TableHead>}
            {columns.dates && <TableHead className={cn(head, "w-20 text-right")}>Due</TableHead>}
            {columns.dates && (
              <TableHead className={cn(head, "w-24 pr-3 text-right")}>Estimate</TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody ref={bodyRef}>
          {padTop > 0 && (
            <tr aria-hidden>
              <td colSpan={columnCount} style={{ height: padTop }} className="p-0" />
            </tr>
          )}
          {items.map((item) => {
            const task = tasks[item.index];
            if (!task) return null;
            return (
              <TaskRow
                key={task.id}
                index={item.index}
                measure={virtualizer.measureElement}
                columns={columns}
                task={task}
                projectKey={projectKey}
                assignee={task.assigneeId ? byId.get(task.assigneeId) : undefined}
                membersLoaded={!!members}
                today={today}
                selected={task.id === openTaskId}
              />
            );
          })}
          {padBottom > 0 && (
            <tr aria-hidden>
              <td colSpan={columnCount} style={{ height: padBottom }} className="p-0" />
            </tr>
          )}
        </TableBody>
      </table>
      <p
        role="status"
        className="flex h-9 items-center gap-2 border-t px-3 text-xs text-muted-foreground"
      >
        {isFetchingNextPage ? (
          <>
            <Spinner />
            Loading more tasks…
          </>
        ) : hasNextPage ? (
          `${tasks.length.toLocaleString()} tasks so far. Scroll for more.`
        ) : (
          `${tasks.length.toLocaleString()} ${tasks.length === 1 ? "task" : "tasks"}`
        )}
      </p>
    </div>
  );
}

/** Memoised: scrolling re-renders the table, but a row only changes with its own data. */
const TaskRow = memo(function TaskRow({
  index,
  measure,
  columns,
  task,
  projectKey,
  assignee,
  membersLoaded,
  today,
  selected,
}: {
  index: number;
  measure: (row: HTMLTableRowElement | null) => void;
  columns: Columns;
  task: Task;
  projectKey: string;
  assignee: WorkspaceMember | undefined;
  membersLoaded: boolean;
  today: number;
  selected: boolean;
}) {
  const due = task.dueDate ? new Date(task.dueDate) : null;
  const open = task.status !== "DONE" && task.status !== "CANCELED";
  const overdue = !!due && open && due.getTime() < today;
  const id = `${projectKey}-${task.number}`;
  return (
    <TableRow
      ref={measure}
      data-index={index}
      data-selected={selected || undefined}
      className={cn(
        "h-9 [&>td]:py-1.5",
        task.status === "CANCELED" && "text-muted-foreground",
        selected && "bg-accent",
      )}
    >
      {columns.id && (
        <TableCell className="truncate bg-muted pl-3 font-mono text-xs" title={id}>
          {id}
        </TableCell>
      )}
      <TableCell className={cn("min-w-0", !columns.id && "pl-3")}>
        <span className="flex min-w-0 items-center gap-1.5">
          {/* Phones have no ID column: the ID leads the title instead. */}
          {!columns.id && (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{id}</span>
          )}
          {task.issueType !== "TASK" && (
            <span className="shrink-0 rounded-sm border px-1 text-[11px] leading-4 text-muted-foreground">
              {TYPE_LABEL[task.issueType]}
            </span>
          )}
          <SheetTaskLink
            taskId={task.id}
            className="truncate rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span title={task.title}>{task.title}</span>
          </SheetTaskLink>
        </span>
      </TableCell>
      <TableCell className="truncate whitespace-nowrap" title={STATUS_LABEL[task.status]}>
        <StatusRail status={task.status} {...(columns.id ? {} : { labelClassName: "sr-only" })} />
      </TableCell>
      {columns.people && (
        <TableCell className={cn("truncate", PRIORITY_CLASS[task.priority])}>
          {PRIORITY_LABEL[task.priority]}
        </TableCell>
      )}
      {columns.people && (
        <TableCell>
          {assignee ? (
            <span className="flex min-w-0 items-center gap-2">
              <Avatar size="sm" className="shrink-0">
                <AvatarFallback>{initials(assignee.fullName)}</AvatarFallback>
              </Avatar>
              <span className="truncate" title={assignee.fullName}>
                {assignee.fullName}
              </span>
            </span>
          ) : task.assigneeId ? (
            <span className="text-muted-foreground">{membersLoaded ? "Former member" : "…"}</span>
          ) : (
            <span className="text-muted-foreground">Unassigned</span>
          )}
        </TableCell>
      )}
      {columns.dates && (
        <TableCell
          className={cn(
            "text-right whitespace-nowrap tabular-nums",
            overdue && "font-medium text-destructive-text",
          )}
        >
          {due ? (
            <time dateTime={task.dueDate ?? undefined} title={overdue ? "Overdue" : undefined}>
              {formatDue(due)}
              {overdue && <span className="sr-only"> (overdue)</span>}
            </time>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </TableCell>
      )}
      {columns.dates && (
        <TableCell className="pr-3 text-right tabular-nums">
          {task.estimatedHours === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            `${task.estimatedHours.toLocaleString()}h`
          )}
        </TableCell>
      )}
    </TableRow>
  );
});

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function formatDue(date: Date): string {
  return date.getFullYear() === new Date().getFullYear()
    ? dueFormat.format(date)
    : dueFormatYear.format(date);
}
