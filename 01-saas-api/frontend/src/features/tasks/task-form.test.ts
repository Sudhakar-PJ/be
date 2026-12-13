import { describe, expect, it } from "vitest";

import { customField, task } from "@/test/fixtures/task";

import { changesBetween, merge, resolve, taskToValues } from "./task-form";

const env = customField({ fieldKey: "env", fieldType: "DROPDOWN", options: ["staging", "prod"] });
const points = customField({ fieldKey: "points", fieldType: "NUMBER", options: null });
const fields = [env, points];

describe("task form values", () => {
  it("turns a task into form values and back into only the fields that changed", () => {
    const t = task({
      title: "Rotate keys",
      estimatedHours: 6,
      loggedHours: 1.5,
      dueDate: new Date(2026, 2, 15, 23, 59, 59).toISOString(),
      customFieldValues: { env: "staging", points: 3, legacy: "kept" },
    });
    const before = taskToValues(t, fields);
    expect(before).toMatchObject({
      title: "Rotate keys",
      description: "",
      dueDate: "2026-03-15",
      estimate: "6",
      logged: "1.5",
      custom: { env: "staging", points: "3" },
    });

    expect(changesBetween(before, before, fields, t.customFieldValues)).toEqual({});

    const after = {
      ...before,
      title: "  Rotate keys now ",
      estimate: "",
      custom: { env: "prod", points: "" },
    };
    expect(changesBetween(before, after, fields, t.customFieldValues)).toEqual({
      title: "Rotate keys now",
      estimatedHours: null,
      // The whole set goes, keeping a field this form doesn't know; cleared ones are dropped.
      customFieldValues: { legacy: "kept", env: "prod" },
    });
  });

  it("sends numbers as numbers and a due date as the end of that local day", () => {
    const t = task();
    const before = taskToValues(t, fields);
    const changes = changesBetween(
      before,
      { ...before, dueDate: "2026-04-01", logged: "2", custom: { points: "5" } },
      fields,
      {},
    );
    expect(changes.dueDate).toBe(new Date(2026, 3, 1, 23, 59, 59).toISOString());
    expect(changes.loggedHours).toBe(2);
    expect(changes.customFieldValues).toEqual({ points: 5 });
  });
});

describe("three-way merge", () => {
  const base = taskToValues(task({ title: "A", priority: "MEDIUM", status: "TODO" }), fields);

  it("keeps changes only one side made and asks only about fields both changed", () => {
    const mine = { ...base, title: "Mine", priority: "URGENT" as const };
    const theirs = {
      ...base,
      priority: "LOW" as const,
      status: "IN_REVIEW" as const,
      custom: { ...base.custom, env: "prod" },
    };
    const m = merge(base, mine, theirs, fields);
    expect(m.conflicts).toEqual(["priority"]);
    expect(m.mine).toEqual(["title"]);
    expect(m.theirs).toEqual(["status", "custom.env"]);
    expect(m.merged).toMatchObject({ title: "Mine", priority: "LOW", status: "IN_REVIEW" });

    // Yours by default; theirs when chosen.
    expect(resolve(m, mine, {}).priority).toBe("URGENT");
    expect(resolve(m, mine, { priority: "theirs" })).toMatchObject({
      title: "Mine",
      priority: "LOW",
      status: "IN_REVIEW",
      custom: { env: "prod" },
    });
  });

  it("isn't a conflict when both made the same change", () => {
    const same = { ...base, priority: "HIGH" as const };
    const m = merge(base, same, same, fields);
    expect(m.conflicts).toEqual([]);
    expect(m.mine).toEqual(["priority"]);
  });

  it("treats every kind of empty as the same value", () => {
    const mine = { ...base, custom: { ...base.custom, env: "" } };
    const m = merge(base, mine, base, fields);
    expect(m.mine).toEqual([]);
  });
});
