import React, { useEffect, useRef, useState } from "react";
import type { Gpu, init } from "vgpu";
import type { AdventDay } from "../adventDays";
import type { Scene, SceneCell, startScene } from "../scene/startScene";

// 月曜始まりの 7 列
const COLUMNS = 7;
// マスの間の余白 (px)
const GAP = 10;
// 画面の上の余白 (px)
const STAGE_TOP = 40;
// マスの段の高さを決めるときに、画面の高さから引く分 (上の余白を含む、px)
const STAGE_RESERVE = 70;
// 12 月 DD 日の DD (YYYY-12-DD)
const DAY_OF_MONTH = { from: 8, to: 10 };
// 押されなくても、シーンが描き始めてからこの時間で題を箱の奥へ回す (ms)
const AUTO_OPEN_MS = 4000;

type Props = React.PropsWithChildren<{
  year: number;
  lead: number;
  days: AdventDay[];
  // トップに埋め込む。画面全体ではなく 1 画面ぶんの区画に収め、下に続く中身を覆わない。
  // canvas は画面に固定のままで、下の中身が不透明な地で上に重なって隠す
  embedded?: boolean;
}>;

type Mods = { init: typeof init; start: typeof startScene };

// 12 月の何日か。読み上げ用の日付に使う。
const dateOfMonth = (date: string) =>
  Number(date.slice(DAY_OF_MONTH.from, DAY_OF_MONTH.to));

// 1 画面に 7 列 × rows 段を収める。マスの幅は横と縦の両方から決める
const gridStyle = (rows: number): React.CSSProperties => {
  const byWidth = `(94vw - ${GAP * (COLUMNS - 1)}px) / ${COLUMNS}`;
  const byHeight = `(100vh - ${STAGE_RESERVE}px - ${GAP * (rows - 1)}px) / ${rows}`;
  return {
    display: "grid",
    gridTemplateColumns: `repeat(${COLUMNS}, min(${byWidth}, ${byHeight}))`,
    gap: `${GAP}px`,
  };
};

// 題は hover した時だけ、箱の下に重ねて出す
const tagStyle: React.CSSProperties = {
  top: "calc(100% - 2px)",
  left: "50%",
  width: "max(100%, 180px)",
  transform: "translateX(-50%)",
  padding: "6px 8px",
  lineHeight: "1.45",
  background: "rgba(0, 0, 0, 0.72)",
};
const readStyle: React.CSSProperties = {
  letterSpacing: "0.3em",
  color: "rgba(255, 217, 201, 1)",
};

// 箱そのものは canvas に描く。DOM のマスは位置と大きさを決めるだけの透明な正方形
const Box = () => <span className="block w-full aspect-square" />;

// SSR の素の暦 (children) の上に、試作 6 の WebGPU のシーンを重ねる。
// 幅 768px 以上で WebGPU が使えるときだけシーンを出して素の暦を隠す。
// それ以外は何もしない (素の暦のまま)。vgpu とシーンは dynamic import で読むので、
// SSR と幅の狭い端末は読み込まない。
export const AdventScene = ({
  year,
  lead,
  days,
  embedded = false,
  children,
}: Props) => {
  // vgpu とシーンを読めた (幅と navigator.gpu の条件を満たした)
  const [mods, setMods] = useState<Mods | null>(null);
  // シーンが描き始めた。これが立ってから素の暦を隠し、シーンの DOM を見せる
  const [active, setActive] = useState(false);
  // シーンを出さないと決まった。幅の広い画面では、決まるまで素の暦を見せない
  // (SSR の暦が一瞬見えてからシーンに切り替わるのを避ける)
  const [fallback, setFallback] = useState(false);
  const [opened, setOpened] = useState(false);
  // タッチ端末で 1 回目のタップで光を当てた日
  const [litDay, setLitDay] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // effect は SSR では走らないが、build 時に消える条件で包んでおくと
    // Worker の bundle に vgpu が入らない
    if (import.meta.env.SSR) return;
    if (!matchMedia("(min-width: 768px)").matches || !("gpu" in navigator)) {
      setFallback(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [{ init }, { startScene }] = await Promise.all([
          import("vgpu"),
          import("../scene/startScene"),
        ]);
        if (!cancelled) setMods({ init, start: startScene });
      } catch (e) {
        console.warn("WebGPU のシーンを読み込めない", e);
        if (!cancelled) setFallback(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // シーンの DOM (canvas とマス、まだ見せない) が出てから、gpu を作って描き始める。
  // gpu はこの effect が持ち、cleanup で scene.dispose() (gpu.dispose() を含む) を呼ぶ
  useEffect(() => {
    if (mods === null) return;
    const canvas = canvasRef.current;
    const grid = gridRef.current;
    if (canvas === null || grid === null) return;
    const byDay = new Map(days.map((d) => [d.day, d]));
    const cells: SceneCell[] = Array.from(
      grid.querySelectorAll<HTMLElement>("[data-day]"),
    ).flatMap((el) => {
      const d = byDay.get(Number(el.dataset.day));
      return d === undefined ? [] : [{ el, day: d.day, state: d.state }];
    });
    let cancelled = false;
    let gpu: Gpu | null = null;
    (async () => {
      try {
        gpu = await mods.init();
        if (cancelled) {
          gpu.dispose();
          return;
        }
        const title = ["COUNTDOWN", "CALENDAR", String(year)];
        // 描き始めた後で device を失った・frame が投げたら、シーンを畳んで素の暦に戻す。
        // setMods(null) でこの effect の cleanup が走り、dispose と setActive(false) をする
        const onFail = (reason: unknown) => {
          if (cancelled) return;
          console.warn("WebGPU のシーンが止まった", reason);
          setFallback(true);
          setMods(null);
        };
        const scene = await mods.start(gpu, canvas, cells, title, onFail);
        if (cancelled) {
          scene.dispose();
          return;
        }
        sceneRef.current = scene;
        setActive(true);
      } catch (e) {
        console.warn("WebGPU のシーンを出せない", e);
        gpu?.dispose();
        // 素の暦のままにする
        if (!cancelled) {
          setFallback(true);
          setMods(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
      setActive(false);
    };
  }, [mods, days, year]);

  // 埋め込んだ時、区画が画面から外れている間は描かない
  useEffect(() => {
    if (!embedded || !active) return;
    const stage = stageRef.current;
    if (stage === null || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver(([entry]) => {
      sceneRef.current?.pause(!entry.isIntersecting);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [embedded, active]);

  const open = () => {
    sceneRef.current?.scatter(true);
    setOpened(true);
  };

  // 押されないまま AUTO_OPEN_MS 経ったら、押した時と同じく題を後ろへ回す
  useEffect(() => {
    if (!active || opened) return;
    const timer = setTimeout(() => {
      sceneRef.current?.scatter(true);
      setOpened(true);
    }, AUTO_OPEN_MS);
    return () => clearTimeout(timer);
  }, [active, opened]);

  // タッチ端末: 1 回目のタップで光を当てる、2 回目でリンクへ
  const onTap = (e: React.MouseEvent, day: number) => {
    if (!matchMedia("(hover: none)").matches) return;
    if (litDay === day) return;
    e.preventDefault();
    setLitDay(day);
  };

  const rows = Math.ceil((lead + days.length) / COLUMNS);
  // 埋め込んだ時は区画の中に収める (ページのスクロールで一緒に流れる)
  const stageClass = embedded ? "absolute inset-0" : "fixed inset-0";
  const Main = embedded ? "section" : "main";

  return (
    <div className={embedded ? "relative min-h-screen" : undefined}>
      {/* 幅の広い画面では、シーンを出すか決まるまで中身を隠して黒地だけ見せる。
          JS が無い時は noscript の style で見せる */}
      <div hidden={active} className="min-h-screen bg-ink">
        <div className={fallback ? "" : "advent-wait md:invisible"}>
          {children}
        </div>
        <noscript>
          <style>{".advent-wait{visibility:visible!important}"}</style>
        </noscript>
      </div>
      {mods !== null && (
        <div
          ref={stageRef}
          className={`${stageClass} overflow-hidden text-paper ${active ? "visible" : "invisible"}`}
          style={{
            background: "rgb(5, 0, 0)",
            fontFamily:
              '"Helvetica Neue", "Hiragino Sans", system-ui, sans-serif',
          }}
        >
          {/* 最背面のネオン、中の箱、最前面の文字は、すべてこの canvas 1 枚に描く */}
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="fixed inset-0 block w-screen h-screen pointer-events-none"
          />
          <h1 className="sr-only">COUNTDOWN CALENDAR {year}</h1>
          {/* 文字が前に出ているあいだは、画面全体がこのボタン。押すと文字が飛び散って
              箱の奥へ回り、箱を触れるようになる */}
          {!opened && (
            <button
              type="button"
              aria-label="カレンダーを開く"
              onClick={open}
              className={`${stageClass} z-40 cursor-pointer bg-transparent text-transparent`}
            >
              開く
            </button>
          )}
          <Main
            className="relative z-10 h-full grid place-items-center"
            style={{ paddingTop: STAGE_TOP }}
          >
            <div ref={gridRef} style={gridStyle(rows)}>
              {Array.from({ length: lead }, (_, i) => (
                <div
                  key={`blank-${i}`}
                  aria-hidden="true"
                  className="invisible"
                >
                  <Box />
                </div>
              ))}
              {days.map((d) => {
                const label = `12月${dateOfMonth(d.date)}日`;
                if (d.state === "done" && d.href !== null) {
                  const lit = litDay === d.day;
                  const shown = lit
                    ? "opacity-100 translate-y-0"
                    : "opacity-0 -translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 group-focus-visible:opacity-100 group-focus-visible:translate-y-0";
                  return (
                    <a
                      key={d.day}
                      href={d.href}
                      data-day={d.day}
                      data-lit={lit ? "" : undefined}
                      onClick={(e) => onTap(e, d.day)}
                      className="group relative flex flex-col items-center text-paper no-underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-paper"
                    >
                      <Box />
                      <span className="sr-only">{label} </span>
                      <span
                        className={`absolute z-20 text-xs font-bold text-center pointer-events-none transition duration-300 ${shown}`}
                        style={tagStyle}
                      >
                        {d.title}
                        <small
                          aria-hidden="true"
                          className="block mt-1 text-2xs"
                          style={readStyle}
                        >
                          READ →
                        </small>
                      </span>
                    </a>
                  );
                }
                return (
                  <div
                    key={d.day}
                    data-day={d.day}
                    aria-current={d.state === "today" ? "date" : undefined}
                    className="relative flex flex-col items-center"
                  >
                    <Box />
                    <span className="sr-only">
                      {d.state === "today" ? `${label} TODAY` : label}
                    </span>
                  </div>
                );
              })}
            </div>
          </Main>
        </div>
      )}
    </div>
  );
};
