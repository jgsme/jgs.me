import React from "react";
import type { AdventDay } from "../adventDays";

// 月曜始まり。leadBlanks と揃える。
const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

// embedded: トップに埋め込む (トップの main と重ならないよう section にする)
type Props = {
  year: number;
  lead: number;
  days: AdventDay[];
  embedded?: boolean;
};

// 12 月の何日か。マスに大きく出す数字。
const dateOfMonth = (date: string) => Number(date.slice(8, 10));

const DayCell = ({ d }: { d: AdventDay }) => {
  const n = dateOfMonth(d.date);
  // 曜日の行は aria-hidden なので、読み上げにはマスの側で日付を渡す。
  const label = <span className="sr-only">12月{n}日</span>;
  const number = (
    <span aria-hidden="true" className="text-4xl font-bold">
      {n}
    </span>
  );

  if (d.state === "done" && d.href !== null) {
    return (
      <a
        href={d.href}
        className="flex flex-col gap-2 h-full p-2 border border-paper/20 hover:bg-paper/10"
      >
        {label}
        {number}
        <span className="text-sm underline break-words">{d.title}</span>
      </a>
    );
  }

  if (d.state === "today") {
    return (
      <div
        aria-current="date"
        className="flex flex-col gap-2 h-full p-2 border-2 border-paper"
      >
        {label}
        {number}
      </div>
    );
  }

  // 未来の日と出し忘れた過去の日は数字だけを薄く。
  return (
    <div className="flex flex-col gap-2 h-full p-2 border border-paper/10 text-paper/40">
      {label}
      {number}
    </div>
  );
};

// WebGPU の無い端末・JS の無い環境でも読める素の暦。黒地に白い文字。
export const AdventGrid = ({ year, lead, days, embedded = false }: Props) => {
  const Main = embedded ? "section" : "main";
  return (
    <Main className="min-h-screen bg-ink text-paper px-4 py-8">
      <h1 className="max-w-content mx-auto mb-8 text-4xl md:text-6xl font-bold">
        COUNTDOWN CALENDAR {year}
      </h1>
      {/* relative: マスの sr-only (absolute) の基準をこの scroller にする。
        無いと基準がページになり、右端の sr-only がページごと横に広げる */}
      <div className="relative overflow-x-auto">
        <div className="max-w-content min-w-192 mx-auto">
          <div aria-hidden="true" className="grid grid-cols-7 gap-1 mb-1">
            {WEEKDAYS.map((w) => (
              <div key={w} className="p-2 text-xs font-bold text-paper/60">
                {w}
              </div>
            ))}
          </div>
          <ol className="grid grid-cols-7 gap-1">
            {Array.from({ length: lead }, (_, i) => (
              <li key={`blank-${i}`} aria-hidden="true" />
            ))}
            {days.map((d) => (
              <li key={d.day} className="min-h-24">
                <DayCell d={d} />
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Main>
  );
};
