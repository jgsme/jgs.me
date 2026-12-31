// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { parse } from "@progfay/scrapbox-parser";
import { MediaSizesContext } from "./BodyImage";
import { ScrapboxBlock } from "./ScrapboxBlock";

const A = "https://r2.jgs.me/a.png";
const B = "https://r2.jgs.me/b.png";
const SIZES = {
  [A]: { width: 1000, height: 500 },
  [B]: { width: 300, height: 200 },
};

let container: HTMLDivElement;
let root: Root | null;
let complete: boolean;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  complete = false;
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockImplementation(
    () => complete,
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const page = (src: string) =>
  createElement(
    MediaSizesContext,
    { value: SIZES },
    createElement(ScrapboxBlock, { block: parse(`題\n[${src}]`)[1]! }),
  );

const img = () => {
  const el = container.querySelector("img");
  if (!el) throw new Error("img expected");
  return el;
};

const hydrate = async () => {
  container.innerHTML = renderToString(page(A));
  expect(img().className).toContain("image-shimmer");
  await act(async () => {
    root = hydrateRoot(container, page(A));
  });
};

describe("BodyImage のシマー", () => {
  it.each(["load", "error"])("%s で消え、寸法は残る", async (type) => {
    await hydrate();
    expect(img().className).toContain("image-shimmer");
    await act(async () => {
      img().dispatchEvent(new Event(type));
    });
    expect(img().className).not.toContain("image-shimmer");
    expect(img().getAttribute("width")).toBe("1000");
  });

  // hydrate より前に読み終えた画像は load を受け取れない。
  it("mount 時に読み終えていれば消える", async () => {
    complete = true;
    await hydrate();
    expect(img().className).not.toContain("image-shimmer");
  });

  it("別の画像に替わったら、前の画像の状態を引き継がない", async () => {
    await hydrate();
    await act(async () => {
      img().dispatchEvent(new Event("load"));
    });
    await act(async () => root?.render(page(B)));
    expect(img().getAttribute("width")).toBe("300");
    expect(img().className).toContain("image-shimmer");
  });
});
