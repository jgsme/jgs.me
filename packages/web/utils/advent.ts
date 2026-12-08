// /advent/@year の +data が返すデータか、トップがカウントダウンカレンダーに
// 乗っ取られている時のデータか。Layout が上の帯と検索窓を外すのに使う。
export const isAdventData = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  (data as { ok?: unknown }).ok === true &&
  ((data as { view?: unknown }).view === "advent" ||
    (data as { view?: unknown }).view === "advent-top");

// トップ (/) の 1 画面目に出すカウントダウンカレンダーの年。期間の判定は無く、
// 外すときはトップの +data / +Page とこの定数を戻す。
export const ADVENT_TOP_YEAR = 2026;
