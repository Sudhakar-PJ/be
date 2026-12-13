import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "To do",
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  DONE: "Done",
  CANCELED: "Canceled",
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  URGENT: "Urgent",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

export const TYPE_LABEL: Record<IssueType, string> = {
  EPIC: "Epic",
  TASK: "Task",
  BUG: "Bug",
  SUBTASK: "Subtask",
};
