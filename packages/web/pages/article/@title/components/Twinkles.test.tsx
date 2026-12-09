import React from "react";
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { Twinkles } from "./Twinkles";

describe("Twinkles", () => {
  it("star-widget の div に subject と theme を載せる", () => {
    const html = renderToString(<Twinkles subject="https://w.jgs.me/x" />);
    expect(html).toContain('class="star-widget"');
    expect(html).toContain('data-subject="https://w.jgs.me/x"');
    expect(html).toContain('data-theme="light"');
  });

  it("ウィジェットの上に注釈を出し、記事との間を空ける", () => {
    const html = renderToString(<Twinkles subject="https://w.jgs.me/x" />);
    expect(html).toContain("面白かったら星押してってネ");
    expect(html.indexOf("面白かったら")).toBeLessThan(
      html.indexOf('class="star-widget"'),
    );
    expect(html.startsWith('<div class="mt-8">')).toBe(true);
  });
});
