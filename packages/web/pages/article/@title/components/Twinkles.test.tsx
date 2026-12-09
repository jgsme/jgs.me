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
});
