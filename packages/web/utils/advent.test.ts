import { describe, expect, it } from "vitest";
import { isAdventData } from "./advent";

describe("isAdventData", () => {
  it("advent のページと乗っ取ったトップで true", () => {
    expect(isAdventData({ ok: true, view: "advent" })).toBe(true);
    expect(isAdventData({ ok: true, view: "advent-top" })).toBe(true);
    expect(isAdventData({ ok: true, payload: {} })).toBe(false);
    expect(isAdventData(null)).toBe(false);
  });
});
