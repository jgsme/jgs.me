import { describe, expect, it } from "vitest";
import { isAdventData, isAdventTopJack } from "./advent";

describe("isAdventTopJack", () => {
  it("12/1 から 1/7 まで (両端を含む) 乗っ取る", () => {
    expect(isAdventTopJack("2026-11-30")).toBe(false);
    expect(isAdventTopJack("2026-12-01")).toBe(true);
    expect(isAdventTopJack("2026-12-25")).toBe(true);
    expect(isAdventTopJack("2027-01-07")).toBe(true);
    expect(isAdventTopJack("2027-01-08")).toBe(false);
  });
});

describe("isAdventData", () => {
  it("advent のページと乗っ取ったトップで true", () => {
    expect(isAdventData({ ok: true, view: "advent" })).toBe(true);
    expect(isAdventData({ ok: true, view: "advent-top" })).toBe(true);
    expect(isAdventData({ ok: true, payload: {} })).toBe(false);
    expect(isAdventData(null)).toBe(false);
  });
});
