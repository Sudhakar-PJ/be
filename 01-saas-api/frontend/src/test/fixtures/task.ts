import type { CustomField, Task } from "@/lib/api/responses";

let serial = 0;

/** A task as the API sends it. Numbers count up per call, like a project's task numbers. */
export function task(overrides: Partial<Task> = {}): Task {
  serial += 1;
  return {
    id: `0190c7e0-0000-7000-9000-${String(serial).padStart(12, "0")}`,
    projectId: "0190c7e0-0000-7000-8000-000000000001",
    number: serial,
    title: `Task ${String(serial)}`,
    description: null,
    status: "TODO",
    priority: "MEDIUM",
    issueType: "TASK",
    parentTaskId: null,
    assigneeId: null,
    createdBy: "0190c7e0-0000-7000-8000-0000000000a1",
    customFieldValues: {},
    startDate: null,
    dueDate: null,
    estimatedHours: null,
    loggedHours: 0,
    version: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

export function customField(overrides: Partial<CustomField> = {}): CustomField {
  serial += 1;
  return {
    id: `0190c7e0-0000-7000-a000-${String(serial).padStart(12, "0")}`,
    projectId: null,
    name: "Environment",
    fieldKey: "environment",
    fieldType: "DROPDOWN",
    options: ["staging", "production"],
    isRequired: false,
    createdAt: "2026-11-02T09:30:00.000Z",
    ...overrides,
  };
}
