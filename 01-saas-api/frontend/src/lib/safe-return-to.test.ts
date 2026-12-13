import { describe, expect, it } from "vitest";

import { safeReturnTo } from "./safe-return-to";

describe("safeReturnTo", () => {
  it.each([
    ["/w/123/tasks?status=TODO#t1", "/w/123/tasks?status=TODO#t1"],
    ["/", "/"],
    ["/blocked?requires=sso", "/blocked?requires=sso"],
  ])("keeps the same-origin path %j", (raw, expected) => {
    expect(safeReturnTo(raw)).toBe(expected);
  });

  it.each([
    ["https://evil.example/phish"],
    ["//evil.example/phish"],
    ["/\\evil.example"],
    ["\\\\evil.example"],
    ["javascript:alert(1)"],
    ["  /w/1"],
    ["evil.example"],
    [""],
    [null],
    [undefined],
    [42],
    [["/w/1"]],
    ["/login?returnTo=/w/1"], // no loop back to sign-in
    ["/\t/evil.example"], // URL parsing strips tabs: "//evil.example"
  ])("falls back for %j", (raw) => {
    expect(safeReturnTo(raw)).toBe("/");
  });

  it("uses the given fallback", () => {
    expect(safeReturnTo("https://evil.example", "/home")).toBe("/home");
  });
});
