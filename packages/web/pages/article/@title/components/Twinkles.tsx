import React, { useEffect } from "react";

const EMBED_SRC = "https://star.jgs.me/embed.js";

declare global {
  interface Window {
    starWidgetScan?: () => void;
  }
}

// star.jgs.me の twinkle ウィジェット。embed.js が .star-widget を iframe に
// 差し替える。embed.js は一度だけ読み込み、Vike のクライアント遷移でこの
// コンポーネントが mount し直されたら starWidgetScan で新しい div を拾わせる。
// jgs.me は light のみ (laque に dark token が無い) なので theme は light 固定。
export const Twinkles = ({ subject }: { subject: string }) => {
  useEffect(() => {
    if (typeof window.starWidgetScan === "function") {
      window.starWidgetScan();
      return;
    }
    const exists = Array.from(document.scripts).some(
      (s) => s.src === EMBED_SRC,
    );
    if (exists) return; // 読み込み中。読み終われば embed.js が自分で走査する。
    const s = document.createElement("script");
    s.src = EMBED_SRC;
    s.async = true;
    document.head.appendChild(s);
  }, [subject]);

  return (
    <div className="mt-8">
      <p className="text-fg-subtle text-sm mb-1">面白かったら星押してってネ</p>
      <div
        key={subject}
        className="star-widget"
        data-subject={subject}
        data-theme="light"
      />
    </div>
  );
};
