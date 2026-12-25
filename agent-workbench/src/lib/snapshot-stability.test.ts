import { describe, expect, it } from "vitest";
import { deepEqual, stabilizeSnapshot } from "./snapshot-stability";

describe("snapshot stability", () => {
  it("compares nested values without stringifying", () => {
    expect(deepEqual({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] })).toBe(true);
    expect(deepEqual({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(false);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
  });

  it("keeps the previous object when nothing changed", () => {
    const prev = { projects: [{ id: "p1" }], todos: [{ id: "t1" }] };
    const next = { projects: [{ id: "p1" }], todos: [{ id: "t1" }] };
    expect(stabilizeSnapshot(prev, next)).toBe(prev);
  });

  it("reuses unchanged top-level references while updating changed fields", () => {
    const projects = [{ id: "p1" }];
    const prev = { projects, todos: [{ id: "t1", status: "doing" }] };
    const next = { projects: [{ id: "p1" }], todos: [{ id: "t1", status: "done" }] };
    const result = stabilizeSnapshot(prev, next);
    expect(result).not.toBe(prev);
    expect(result.projects).toBe(projects);
    expect(result.todos).toEqual(next.todos);
  });
});
