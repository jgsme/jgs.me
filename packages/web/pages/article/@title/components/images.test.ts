import { describe, expect, it } from "vitest";
import { parse } from "@progfay/scrapbox-parser";
import { collectImageUrls } from "./images";

const url = (name: string) => `https://r2.jgs.me/${name}.png`;

describe("collectImageUrls", () => {
  it("装飾・引用・番号付きの行の中の画像も拾う", () => {
    const blocks = parse(
      [
        "題",
        `[${url("a")}]`,
        `[* [${url("b")}]]`,
        `> [${url("c")}]`,
        `1. [${url("d")}]`,
      ].join("\n"),
    );
    expect(collectImageUrls(blocks)).toEqual(["a", "b", "c", "d"].map(url));
  });

  it("[[画像]] を拾い、重複を除く", () => {
    const blocks = parse(["題", `[[${url("a")}]]`, `[${url("a")}]`].join("\n"));
    expect(collectImageUrls(blocks)).toEqual([url("a")]);
  });

  it("画像が無ければ空", () => {
    expect(collectImageUrls(parse("題\n本文"))).toEqual([]);
  });
});
