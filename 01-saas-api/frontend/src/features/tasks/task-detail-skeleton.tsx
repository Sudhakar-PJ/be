import { Skeleton } from "@/components/ui/skeleton";

/** While a task loads, and while the sheet loads `TaskDetail`'s code (one look for both). */
export function TaskDetailSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-3" aria-busy="true">
      <span className="sr-only">Loading task…</span>
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}
