import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import {
  AdventTagError,
  adventStatements,
  decideAdvent,
  extractAdvent,
} from "./advent";

describe("extractAdvent", () => {
  it("印の行を取り出して本文から消す", () => {
    expect(extractAdvent("前\n[adv:2026:05-31:03]\n後")).toEqual({
      content: "前\n後",
      advent: { year: 2026, startDay: 5, endDay: 31, day: 3 },
    });
  });
  it("印が無ければ本文そのまま、advent は null", () => {
    expect(extractAdvent("a\nb")).toEqual({ content: "a\nb", advent: null });
  });
  it("前後の空白と CRLF を許す", () => {
    expect(extractAdvent("a\r\n  [adv:2026:01-25:25]  \r\nb")).toEqual({
      content: "a\r\nb",
      advent: { year: 2026, startDay: 1, endDay: 25, day: 25 },
    });
  });
  it("本文が印だけなら空の本文", () => {
    expect(extractAdvent("[adv:2026:01-25:01]").content).toBe("");
  });
  it.each([2000, 2099])("年 %i は受ける", (year) => {
    expect(extractAdvent(`[adv:${year}:01-25:01]`).advent?.year).toBe(year);
  });
  it("文中の [adv:…] は印とみなさない", () => {
    expect(extractAdvent("見て [adv:2026:01-25:01] ね").advent).toBeNull();
  });
  it.each([
    ["2 つある", "[adv:2026:01-25:01]\n[adv:2026:01-25:02]"],
    ["SS が EE より後", "[adv:2026:20-10:01]"],
    ["EE が 31 を超える", "[adv:2026:01-32:01]"],
    ["SS が 0", "[adv:2026:00-10:01]"],
    ["NN が日数を超える", "[adv:2026:05-07:04]"],
    ["NN が 0", "[adv:2026:05-07:00]"],
    ["書式違い", "[adv:2026:3]"],
    ["年が 2000 より前", "[adv:0026:01-25:01]"],
    ["年が 2099 より後", "[adv:2100:01-25:01]"],
  ])("%s は AdventTagError", (_, content) => {
    expect(() => extractAdvent(content)).toThrow(AdventTagError);
  });
});

describe("decideAdvent", () => {
  const t = (day: number) => ({ year: 2026, startDay: 1, endDay: 25, day });
  it("印が無ければ delete", () => {
    expect(decideAdvent(null, t(1), { year: 2026, day: 1 })).toEqual({
      kind: "delete",
    });
  });
  it("create (prev なし) は claim", () => {
    expect(decideAdvent(t(3), null, null)).toEqual({
      kind: "claim",
      year: 2026,
      day: 3,
    });
  });
  it("今の行と同じなら none", () => {
    expect(decideAdvent(t(3), t(3), { year: 2026, day: 3 })).toEqual({
      kind: "none",
    });
  });
  it("印が変わったら claim", () => {
    expect(decideAdvent(t(4), t(3), { year: 2026, day: 3 })).toEqual({
      kind: "claim",
      year: 2026,
      day: 4,
    });
  });
  it("奪われた枠は、印を変えない update では取り返さない", () => {
    expect(decideAdvent(t(3), t(3), null)).toEqual({ kind: "none" });
  });
  it("期間だけ変えた印は、日が同じなら none (期間は adventStatements が upsert する)", () => {
    expect(
      decideAdvent({ ...t(3), endDay: 31 }, t(3), { year: 2026, day: 3 }),
    ).toEqual({ kind: "none" });
  });
});

describe("adventStatements", () => {
  const db = drizzle({} as D1Database);
  const sqls = (xs: BatchItem<"sqlite">[]) =>
    xs.map((x) => (x as unknown as { toSQL(): { sql: string } }).toSQL().sql);
  it("claim: 期間の upsert、その枠の行の削除、自分の行の削除、自分の行の挿入", () => {
    const s = sqls(
      adventStatements(
        db,
        7,
        { year: 2026, startDay: 5, endDay: 31, day: 3 },
        { kind: "claim", year: 2026, day: 3 },
      ),
    );
    expect(s[0]).toMatch(/insert into "advent_calendar".*on conflict/i);
    expect(s[1]).toMatch(/delete from "advent" where .*"year".*"day"/i);
    expect(s[2]).toMatch(/delete from "advent" where .*"pageID"/i);
    expect(s[3]).toMatch(/insert into "advent"/i);
  });
  it("none: 期間の upsert だけ", () => {
    expect(
      sqls(
        adventStatements(
          db,
          7,
          { year: 2026, startDay: 5, endDay: 31, day: 3 },
          { kind: "none" },
        ),
      ),
    ).toHaveLength(1);
  });
  it("delete: 自分の行の削除だけ (期間は触らない)", () => {
    const s = sqls(adventStatements(db, 7, null, { kind: "delete" }));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatch(/delete from "advent"/i);
  });
});
