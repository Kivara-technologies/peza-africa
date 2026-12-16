import { describe, expect, it } from "vitest";
import { takeTurns } from "./takeTurns";

describe("takeTurns", () => {
  it("alternates groups and keeps every item", () => {
    expect(takeTurns(["p1", "p2", "p3", "f1", "h1", "f2"], (x) => x[0])).toEqual(["p1", "f1", "h1", "p2", "f2", "p3"]);
  });
  it("handles an empty list", () => {
    expect(takeTurns([], () => "")).toEqual([]);
  });
});
