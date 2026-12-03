import { and, eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { adventCalendars, advents } from "@jigsaw/db";
import type { DB } from "./zetStore";

// 本文の 1 行 `[adv:YYYY:SS-EE:NN]` が advent calendar の印。
// 年 YYYY、期間 SS 日〜EE 日、その記事の枠 NN 日目。
export type AdventTag = {
  year: number;
  startDay: number;
  endDay: number;
  day: number;
};

export class AdventTagError extends Error {}

const TAG = /^\[adv:(\d{4}):(\d{2})-(\d{2}):(\d{2})\]$/;

function parseTag(line: string): AdventTag {
  const m = TAG.exec(line);
  if (!m) throw new AdventTagError(`advent tag: malformed: ${line}`);
  const [year, startDay, endDay, day] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  // web の /advent/<年> は 2000〜2099 しか出さない。外の年は書いても
  // 見えないので、黙って保存せずここで弾く。
  if (year < 2000 || year > 2099) {
    throw new AdventTagError(`advent tag: year ${year} is outside 2000..2099`);
  }
  if (startDay < 1 || endDay > 31 || startDay > endDay) {
    throw new AdventTagError(
      `advent tag: period ${startDay}-${endDay} is outside 1..31`,
    );
  }
  if (day < 1 || day > endDay - startDay + 1) {
    throw new AdventTagError(
      `advent tag: day ${day} is outside 1..${endDay - startDay + 1}`,
    );
  }
  return { year, startDay, endDay, day };
}

// 印の行を本文から取り出して消す。文中の [adv:…] は印とみなさない。
// 行は元の改行 (LF / CRLF) のまま繋ぎ直す。
export function extractAdvent(content: string): {
  content: string;
  advent: AdventTag | null;
} {
  const parts = content.split(/(\r?\n)/);
  const kept: string[] = [];
  let tag: AdventTag | null = null;
  let tagLines = 0;
  // parts は [行, 改行, 行, 改行, ..., 行]。印の行はその後ろの改行ごと落とす
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!;
    if (line.trim().startsWith("[adv:")) {
      tagLines++;
      if (tagLines > 1) {
        throw new AdventTagError("advent tag: more than one tag");
      }
      tag = parseTag(line.trim());
      continue;
    }
    if (kept.length > 0) kept.push(parts[i - 1]!);
    kept.push(line);
  }
  if (!tag) return { content, advent: null };
  return { content: kept.join(""), advent: tag };
}

export type AdventAction =
  | { kind: "none" }
  | { kind: "delete" }
  | { kind: "claim"; year: number; day: number };

// next: 今回の印、prev: 保存済みの本文の印、current: advent 表の自分の行。
// 奪われた枠 (current が null) は、印を変えない update では取り返さない。
export function decideAdvent(
  next: AdventTag | null,
  prev: AdventTag | null,
  current: { year: number; day: number } | null,
): AdventAction {
  if (!next) return { kind: "delete" };
  if (current && current.year === next.year && current.day === next.day) {
    return { kind: "none" };
  }
  if (!prev || prev.year !== next.year || prev.day !== next.day) {
    return { kind: "claim", year: next.year, day: next.day };
  }
  return { kind: "none" };
}

// 期間は印のたびに upsert する。claim は枠の先着を後勝ちで入れ替える
// (その枠の行を消してから自分の行を入れる)。
export function adventStatements(
  db: DB,
  pageID: number | SQL,
  next: AdventTag | null,
  action: AdventAction,
): BatchItem<"sqlite">[] {
  if (action.kind === "delete") {
    return [db.delete(advents).where(eq(advents.pageID, pageID))];
  }
  if (!next) return [];
  const out: BatchItem<"sqlite">[] = [
    db
      .insert(adventCalendars)
      .values({
        year: next.year,
        startDay: next.startDay,
        endDay: next.endDay,
      })
      .onConflictDoUpdate({
        target: adventCalendars.year,
        set: {
          startDay: next.startDay,
          endDay: next.endDay,
          updated: sql`CURRENT_TIMESTAMP`,
        },
      }),
  ];
  if (action.kind === "claim") {
    out.push(
      db
        .delete(advents)
        .where(and(eq(advents.year, action.year), eq(advents.day, action.day))),
      db.delete(advents).where(eq(advents.pageID, pageID)),
      db.insert(advents).values({
        pageID: pageID,
        year: action.year,
        day: action.day,
      }),
    );
  }
  return out;
}
