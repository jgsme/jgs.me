import { eq } from "drizzle-orm";
import { adventCalendars, advents, articles, pages } from "@jigsaw/db";
import { jstDate } from "@jigsaw/db/article-date";
import type { getDB } from "@/db/getDB";
import { buildAdventDays, leadBlanks } from "./adventDays";

type DB = ReturnType<typeof getDB>;

// 印の無い年の暦の期間 (12 月 1〜25 日)
const DEFAULT_START_DAY = 1;
const DEFAULT_END_DAY = 25;

// その年の暦。/advent/@year とトップ (乗っ取り中) の両方が使う。
export async function loadAdvent(db: DB, year: number) {
  const [found] = await db
    .select({
      year: adventCalendars.year,
      startDay: adventCalendars.startDay,
      endDay: adventCalendars.endDay,
    })
    .from(adventCalendars)
    .where(eq(adventCalendars.year, year))
    .limit(1);
  // まだ印が 1 本も無い年は、12 月 1〜25 日の空の箱を出す (404 にしない)。
  const cal = found ?? {
    year,
    startDay: DEFAULT_START_DAY,
    endDay: DEFAULT_END_DAY,
  };

  const rows =
    found === undefined
      ? []
      : await db
          .select({ day: advents.day, title: pages.title })
          .from(advents)
          .innerJoin(pages, eq(pages.id, advents.pageID))
          // article でない page (clip・zet など) に付いた行は出さない
          .innerJoin(articles, eq(articles.pageID, advents.pageID))
          .where(eq(advents.year, year));

  // today の判定は JST の暦日。edge に 5 分載るので、日付が変わってから
  // 最大 5 分は前の日のまま出る。
  const today = jstDate(new Date().toISOString()) ?? "";

  return {
    year,
    lead: leadBlanks(year, cal.startDay),
    days: buildAdventDays(cal, rows, today),
  };
}
