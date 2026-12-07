import React from "react";
import { useData } from "vike-react/useData";
import type data from "./+data";
import { formatDay } from "./timeline";
import { TimelineArticle } from "./TimelineArticle";
import { AdventGrid } from "@/pages/advent/@year/components/AdventGrid";
import { AdventScene } from "@/pages/advent/@year/components/AdventScene";
import {
  TimelineDay,
  contentColumnClass,
  dateColumnClass,
} from "./TimelineDay";

// 2 ページ目の前は ?p を付けない / (1 ページ目の URL を 1 つにする)
const SECOND_PAGE = 2;
const newerHref = (page: number, empty: boolean) =>
  empty || page === SECOND_PAGE ? "/" : `/?p=${page - 1}`;

const Page = () => {
  const d = useData<Awaited<ReturnType<typeof data>>>();
  const { page, withYear, pinned, pinnedLabel, days, hasNext, hasPrev } =
    d.payload;
  const advent = d.advent;

  const timeline = (
    <main className="px-4 pb-48">
      <div className="mx-auto sm:w-fit sm:max-w-full">
        {hasPrev && (
          <nav aria-label="ページ送り (上)" className="flex mb-6">
            <a
              href={newerHref(page, days.length === 0)}
              className="block py-3 underline"
            >
              前のページ
            </a>
          </nav>
        )}

        {/* 最新の日に article が無いときだけ、線の外に単体で置く。
            PC の線は中身の列の border-l なので、透明の線で左端を 1px まで揃える
            (スマホの線は日付の列の中にあるので、こちらは何も足さなくても揃う) */}
        {pinned && (
          <div className="flex">
            <div className={dateColumnClass} />
            <div
              className={`${contentColumnClass} sm:border-l sm:border-transparent`}
            >
              <div>
                <time
                  dateTime={pinned.day}
                  className="block text-xs text-fg-muted"
                >
                  {pinnedLabel}
                </time>
                <TimelineArticle entry={pinned} eager />
              </div>
            </div>
          </div>
        )}

        {days.map((day, i) => (
          <TimelineDay
            key={day.day}
            day={day}
            eagerFirstArticle={i === 0}
            label={formatDay(day.day, withYear)}
          />
        ))}

        <nav
          aria-label="ページ送り"
          className="flex justify-between gap-4 mt-12"
        >
          {hasPrev ? (
            <a
              href={newerHref(page, days.length === 0)}
              className="block py-3 underline"
            >
              前のページ
            </a>
          ) : (
            <div />
          )}
          {hasNext && (
            <a href={`/?p=${page + 1}`} className="block py-3 underline">
              次のページ
            </a>
          )}
        </nav>
      </div>
    </main>
  );

  if (advent === null) return timeline;

  // 乗っ取り中: 1 画面目に暦、その下にタイムライン。WebGPU の canvas は画面に
  // 固定なので、タイムラインは不透明な地で上に重ねて、スクロールで暦を覆う
  return (
    <>
      <AdventScene
        key={advent.year}
        year={advent.year}
        lead={advent.lead}
        days={advent.days}
        embedded
      >
        <AdventGrid
          year={advent.year}
          lead={advent.lead}
          days={advent.days}
          embedded
        />
      </AdventScene>
      <div className="relative z-10 bg-bg pt-12">{timeline}</div>
    </>
  );
};

export default Page;
