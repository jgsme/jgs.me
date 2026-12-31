import React from "react";
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { parse } from "@progfay/scrapbox-parser";
import type { MediaSizes } from "@/server/mediaSize";
import { MediaSizesContext } from "./BodyImage";
import { ScrapboxBlock } from "./ScrapboxBlock";

const IMG = "https://r2.jgs.me/a.png";
const SIZES = { [IMG]: { width: 1000, height: 500 } };

const renderLine = (
  text: string,
  props: { photo?: boolean; emphasizeQuote?: boolean } = {},
  sizes: MediaSizes = SIZES,
) => {
  const block = parse(`title\n${text}`)[1];
  if (!block) throw new Error("block expected");
  return renderToString(
    <MediaSizesContext value={sizes}>
      <ScrapboxBlock block={block} {...props} />
    </MediaSizesContext>,
  );
};

const VARIANTS = [
  { name: "本文", line: `[${IMG}]`, props: {}, keeps: "my-2" },
  {
    name: "引用 clip",
    line: `[${IMG}]`,
    props: { emphasizeQuote: true },
    keeps: "max-w-96",
  },
  {
    name: "写真 clip",
    line: `[${IMG}]`,
    props: { photo: true },
    keeps: "photo-bleed",
  },
  { name: "[[画像URL]]", line: `[[${IMG}]]`, props: {}, keeps: "photo-bleed" },
];

describe.each(VARIANTS)("BodyImage ($name)", ({ line, props, keeps }) => {
  it("寸法があれば width / height とシマーを付ける", () => {
    const html = renderLine(line, props);
    expect(html).toContain('width="1000" height="500"');
    expect(html).toContain("image-shimmer");
    expect(html).toContain("max-w-full h-auto");
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain(keeps);
  });

  it("寸法がなければどちらも付けない", () => {
    const html = renderLine(line, props, {});
    expect(html).toContain("<img");
    expect(html).not.toContain(" width=");
    expect(html).not.toContain(" height=");
    expect(html).not.toContain("image-shimmer");
    expect(html).toContain(keeps);
  });
});

it("引用 clip の画像は 384px ぶんの sizes を渡す", () => {
  expect(renderLine(`[${IMG}]`, { emphasizeQuote: true })).toContain(
    "(max-width: 416px) calc(100vw - 2rem), 384px",
  );
});

it("写真の画像は 90vw ぶんの sizes を渡す", () => {
  expect(renderLine(`[${IMG}]`, { photo: true })).toContain("90vw");
});
