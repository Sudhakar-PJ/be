import type { Task } from "@/lib/api/responses";

const dueFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dueFormatYear = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

// Urgent is the only priority that earns colour; the rest step down in weight.
export const PRIORITY_CLASS: Record<Task["priority"], string> = {
  URGENT: "font-medium text-destructive-text",
  HIGH: "font-medium",
  MEDIUM: "",
  LOW: "text-muted-foreground",
};

export function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

export function formatDue(date: Date): string {
  return date.getFullYear() === new Date().getFullYear()
    ? dueFormat.format(date)
    : dueFormatYear.format(date);
}
