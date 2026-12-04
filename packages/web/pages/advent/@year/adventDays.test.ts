import { describe, expect, it } from "vitest";
import { pagePath } from "@jigsaw/db/page-path";
import { buildAdventDays, leadBlanks } from "./adventDays";

const cal = { year: 2026, startDay: 5, endDay: 31 };

describe("buildAdventDays", () => {
  it("期間の日数ぶん返す", () => {
    expect(buildAdventDays(cal, [], "2026-11-01")).toHaveLength(27);
  });
  it("NN 日目の日付は 12 月 (SS + NN - 1) 日", () => {
    expect(buildAdventDays(cal, [], "2026-11-01")[2].date).toBe("2026-12-07");
  });
  it("記事のある日は done で href は /pages/<題>", () => {
    const d = buildAdventDays(cal, [{ day: 3, title: "題" }], "2026-12-01")[2];
    expect(d).toMatchObject({
      state: "done",
      title: "題",
      href: pagePath("題"),
    });
  });
  it("今日で記事が無い日は today", () => {
    expect(buildAdventDays(cal, [], "2026-12-07")[2].state).toBe("today");
  });
  it("出し忘れた過去の日は future", () => {
    expect(buildAdventDays(cal, [], "2026-12-20")[2].state).toBe("future");
  });
  it("期間の外の日の行は返さない", () => {
    const days = buildAdventDays(
      { ...cal, endDay: 7 },
      [{ day: 10, title: "x" }],
      "2026-12-01",
    );
    expect(days).toHaveLength(3);
    expect(days.every((d) => d.title === null)).toBe(true);
  });
  it("期間の外の日付と 12 月以外では today が無い", () => {
    expect(
      buildAdventDays({ ...cal, endDay: 7 }, [], "2026-12-20").some(
        (d) => d.state === "today",
      ),
    ).toBe(false);
    expect(
      buildAdventDays(cal, [], "2027-01-05").some((d) => d.state === "today"),
    ).toBe(false);
  });
});

describe("leadBlanks", () => {
  it("leadBlanks: 2026-12-01 は火曜で 1、2026-12-07 は月曜で 0", () => {
    expect(leadBlanks(2026, 1)).toBe(1);
    expect(leadBlanks(2026, 7)).toBe(0);
  });
});
