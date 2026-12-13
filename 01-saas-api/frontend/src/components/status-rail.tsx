import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";

const STEPS: TaskStatus[] = ["BACKLOG", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"];

/**
 * Docket's signature: a task's lifecycle drawn as a five-step rail, filled up to its
 * current status (green once done, empty and struck through when canceled). The label
 * carries the meaning; the rail is decoration for scanning, hidden from screen readers.
 */
export function StatusRail({
  status,
  className,
  labelClassName,
}: {
  status: TaskStatus;
  className?: string;
  /** Where space is short the label can be visually hidden; it stays for screen readers. */
  labelClassName?: string;
}) {
  const at = STEPS.indexOf(status);
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <span aria-hidden className="flex shrink-0 gap-0.5">
        {STEPS.map((step, i) => (
          <span
            key={step}
            className={cn(
              "h-1.5 w-2.5 rounded-[1px]",
              i > at ? "bg-border" : status === "DONE" ? "bg-success" : "bg-primary",
            )}
          />
        ))}
      </span>
      <span
        className={cn(
          "min-w-0 truncate whitespace-nowrap",
          status === "CANCELED" && "text-muted-foreground line-through",
          labelClassName,
        )}
      >
        {STATUS_LABEL[status]}
      </span>
    </span>
  );
}
