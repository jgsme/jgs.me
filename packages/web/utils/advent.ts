// /advent/@year の +data が返すデータか。Layout が上の帯と検索窓を外すのに使う。
export const isAdventData = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  (data as { ok?: unknown }).ok === true &&
  (data as { view?: unknown }).view === "advent";
