import { pagePath } from "@jigsaw/db/page-path";

// カウントダウンカレンダーの 1 マス。day は期間の中の何日目 (1 始まり) で、
// date は 12 月 (startDay + day - 1) 日。
export type AdventDay = {
  day: number;
  date: string;
  title: string | null;
  href: string | null;
  state: "done" | "today" | "future";
};

type Calendar = { year: number; startDay: number; endDay: number };

const pad = (n: number) => String(n).padStart(2, "0");

// 期間の日ごとのマス。記事のある日は done、記事が無くて今日 (JST) なら today、
// それ以外 (未来の日と出し忘れた過去の日) は future。期間の外の day の行は捨てる。
export function buildAdventDays(
  cal: Calendar,
  rows: { day: number; title: string }[],
  todayJst: string,
): AdventDay[] {
  const titles = new Map(rows.map((r) => [r.day, r.title]));
  const days: AdventDay[] = [];
  for (let day = 1; day <= cal.endDay - cal.startDay + 1; day++) {
    const date = `${cal.year}-12-${pad(cal.startDay + day - 1)}`;
    const title = titles.get(day) ?? null;
    if (title !== null) {
      days.push({ day, date, title, href: pagePath(title), state: "done" });
    } else {
      const state = date === todayJst ? "today" : "future";
      days.push({ day, date, title: null, href: null, state });
    }
  }
  return days;
}

// 月曜始まりの暦で、12 月 startDay 日の前に置く空きマスの数 (月曜 0 〜 日曜 6)。
export function leadBlanks(year: number, startDay: number): number {
  const sundayFirst = new Date(Date.UTC(year, 11, startDay)).getUTCDay();
  return (sundayFirst + 6) % 7;
}
