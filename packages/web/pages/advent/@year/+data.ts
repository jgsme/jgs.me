import type { PageContextServer } from "vike/types";
import { render } from "vike/abort";
import { eq } from "drizzle-orm";
import { useConfig } from "vike-react/useConfig";
import { adventCalendars, advents, articles, pages } from "@jigsaw/db";
import { jstDate } from "@jigsaw/db/article-date";
import { getDB } from "@/db/getDB";
import type { Bindings } from "@/server/types";
import { buildAdventDays, leadBlanks } from "./adventDays";

type Context = PageContextServer & {
  env: Bindings;
  routeParams: { year: string };
};

const data = async (c: Context) => {
  // vike-react の useConfig は最初の await より前に呼ぶ (await の後では
  // 同期の page context が外れていて投げる)。config() を呼ぶのは後でよい。
  const config = useConfig();

  // 年として読めないものは D1 を引かない。
  const raw = c.routeParams.year;
  if (!/^\d{4}$/.test(raw)) throw render(404);
  const year = Number(raw);
  if (year < 2000 || year > 2099) throw render(404);

  const db = getDB(c.env.DB);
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
  const cal = found ?? { year, startDay: 1, endDay: 25 };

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

  config({ title: `ADVENT CALENDAR ${year} - I am Electrical machine` });

  return {
    ok: true as const,
    view: "advent" as const,
    year,
    lead: leadBlanks(year, cal.startDay),
    days: buildAdventDays(cal, rows, today),
  };
};

export default data;
