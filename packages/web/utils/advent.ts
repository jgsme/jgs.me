// /advent/@year の +data が返すデータか、トップがカウントダウンカレンダーに
// 乗っ取られている時のデータか。Layout が上の帯と検索窓を外すのに使う。
export const isAdventData = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  (data as { ok?: unknown }).ok === true &&
  ((data as { view?: unknown }).view === "advent" ||
    (data as { view?: unknown }).view === "advent-top");

// トップ (/) の 1 画面目をカウントダウンカレンダーにする期間 (JST の日付、両端を含む)。
// 2026 年だけの決め打ち。終わりの日は年明けに決めて書き換える。
const JACK_YEAR = 2026;
export const ADVENT_TOP_JACK = {
  year: JACK_YEAR,
  from: "2026-12-01",
  to: "2027-01-07",
} as const;

// todayJst は JST の YYYY-MM-DD
export const isAdventTopJack = (todayJst: string): boolean =>
  ADVENT_TOP_JACK.from <= todayJst && todayJst <= ADVENT_TOP_JACK.to;
