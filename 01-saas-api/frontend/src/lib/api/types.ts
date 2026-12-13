import type { paths } from "./schema";

// Named aliases for enums the generated schema only has inline.
type TaskListQuery = NonNullable<paths["/api/v1/tasks"]["get"]["parameters"]["query"]>;

export type TaskStatus = NonNullable<TaskListQuery["status"]>;
export type TaskPriority = NonNullable<TaskListQuery["priority"]>;
export type IssueType = NonNullable<TaskListQuery["issueType"]>;
