import type { components } from "./schema";

// Named aliases for enums the generated schema only has inline.
type Task = components["schemas"]["Task"];

export type TaskStatus = Task["status"];
export type TaskPriority = Task["priority"];
export type IssueType = Task["issueType"];
