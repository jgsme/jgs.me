import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestHarness,
  unstable_readConfig,
  type TestHarness,
} from "wrangler";

// src/image.tsx の生成関数を workerd 上で実際に呼ぶ回帰テスト。
// Node / Bun で直接呼ぶと、workerd に無いグローバル (self.location など) を
// 踏む依存の壊れ方が再現しない (satori 0.33 の harfbuzzjs がそれだった)。

const fixturesDir = new URL("./fixtures/", import.meta.url);

let harness: TestHarness;
let fixtureServer: Server;
let fixtureOrigin: string;

beforeAll(async () => {
  // 画像付きの生成関数は URL から画像を fetch するので、fixture を配る
  fixtureServer = createServer(async (req, res) => {
    try {
      const body = await readFile(new URL(`.${req.url}`, fixturesDir));
      res.writeHead(200).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) =>
    fixtureServer.listen(0, "127.0.0.1", resolve),
  );
  const { port } = fixtureServer.address() as AddressInfo;
  fixtureOrigin = `http://127.0.0.1:${port}`;

  harness = createTestHarness({
    workers: [{ configPath: new URL("./wrangler.jsonc", import.meta.url) }],
  });
  await harness.listen();
});

afterAll(async () => {
  await harness?.close();
  await new Promise((resolve) => fixtureServer?.close(resolve));
});

async function fetchPng(path: string): Promise<Uint8Array> {
  const res = await harness.fetch(path);
  // 失敗時は worker が返した例外メッセージをそのまま見せる
  expect(res.status, await res.clone().text()).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("image/png");
  return new Uint8Array(await res.arrayBuffer());
}

function expectOgPng(bytes: Uint8Array): PNG {
  const png = PNG.sync.read(Buffer.from(bytes));
  expect({ width: png.width, height: png.height }).toEqual({
    width: 1200,
    height: 630,
  });
  return png;
}

// 背景色 (src/image.tsx の BG_COLOR)
const BG = [0x82, 0x22, 0x1c];

// 画像を描けずに空白のまま PNG が出来上がるケースがある (resvg が読めない形式を
// 渡したときなど) ので、画像が置かれるはずの位置の色を見る
function expectImageDrawnAt(png: PNG, x: number, y: number) {
  const i = (png.width * y + x) * 4;
  const pixel = [...png.data.subarray(i, i + 3)];
  expect(pixel, `(${x}, ${y}) が背景色のまま`).not.toEqual(BG);
}

const WHITE = [0xff, 0xff, 0xff];

// 白い枠の四辺 (内側が白、外側が背景色) とその下のロゴの位置を見る。
// PNG の寸法は枠がはみ出しても 1200x630 のままなので、寸法だけでは崩れに気づけない
function expectCardAndMark(
  png: PNG,
  card: { left: number; top: number; right: number; bottom: number },
  mark: { left: number; top: number },
) {
  const at = (x: number, y: number) => {
    const i = (png.width * y + x) * 4;
    return [...png.data.subarray(i, i + 3)];
  };
  const MARGIN = 3;
  const midX = Math.round((card.left + card.right) / 2);
  // 文字に当たらないよう、縦の辺は枠の上寄りで見る
  const sideY = card.top + 24;
  const edges = {
    left: [at(card.left - MARGIN, sideY), at(card.left + MARGIN, sideY)],
    right: [at(card.right + MARGIN, sideY), at(card.right - MARGIN, sideY)],
    top: [at(midX, card.top - MARGIN), at(midX, card.top + MARGIN)],
    bottom: [at(midX, card.bottom + MARGIN), at(midX, card.bottom - MARGIN)],
  };
  expect(edges).toEqual({
    left: [BG, WHITE],
    right: [BG, WHITE],
    top: [BG, WHITE],
    bottom: [BG, WHITE],
  });

  // ロゴの描かれている範囲 (60x57 の枠の中)。切れていれば下の辺が合わない
  const rows: number[] = [];
  const cols: number[] = [];
  for (let y = card.bottom + MARGIN; y < png.height; y++) {
    for (let x = card.left; x < card.right; x++) {
      if (at(x, y)[1] > 0xa0) {
        rows.push(y);
        cols.push(x);
      }
    }
  }
  const near = (actual: number, expected: number) =>
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
  near(Math.min(...rows), mark.top);
  near(Math.max(...rows), mark.top + 56);
  near(Math.min(...cols), mark.left);
  near(Math.max(...cols), mark.left + 59);
}

const imagePath = (title: string, fixture: string) =>
  `/image?${new URLSearchParams({ title, src: `${fixtureOrigin}/${fixture}` })}`;

it("テスト用 worker の実行環境が本番と揃っている", () => {
  const read = (path: string) => {
    const config = unstable_readConfig({
      config: new URL(path, import.meta.url).pathname,
    });
    return {
      compatibility_date: config.compatibility_date,
      compatibility_flags: config.compatibility_flags,
      rules: config.rules,
    };
  };
  expect(read("./wrangler.jsonc")).toEqual(read("../wrangler.jsonc"));
});

describe("generateDefaultOgImage", () => {
  it("1200x630 の PNG を返す", async () => {
    expectOgPng(await fetchPng("/default"));
  });
});

describe("generateTitleOgImage", () => {
  it.each([
    ["短い題", "日記"],
    ["長い題", "とても長いタイトル".repeat(10)],
  ])("%s", async (_, title) => {
    const png = expectOgPng(
      await fetchPng(`/title?${new URLSearchParams({ title })}`),
    );
    expectCardAndMark(
      png,
      { left: 32, top: 32, right: 1168, bottom: 532 },
      { left: 570, top: 552 },
    );
  });
});

// 横長は上部中央、縦長は左端に画像が置かれる
const LANDSCAPE_IMAGE_AT = [600, 195] as const;
const PORTRAIT_IMAGE_AT = [150, 315] as const;

const LANDSCAPE_LAYOUT = [
  { left: 32, top: 386, right: 1168, bottom: 537 },
  { left: 570, top: 553 },
] as const;
const PORTRAIT_LAYOUT = [
  { left: 332, top: 32, right: 1168, bottom: 521 },
  { left: 720, top: 541 },
] as const;

describe("generateImageWithTitleOgImage", () => {
  it.each([
    ["jpg (横長)", "landscape.jpg", LANDSCAPE_IMAGE_AT, LANDSCAPE_LAYOUT],
    ["png (縦長)", "portrait.png", PORTRAIT_IMAGE_AT, PORTRAIT_LAYOUT],
  ])("%s", async (_, fixture, [x, y], layout) => {
    const png = expectOgPng(await fetchPng(imagePath("写真の題", fixture)));
    expectImageDrawnAt(png, x, y);
    expectCardAndMark(png, ...layout);
  });

  // satori 0.26 も @resvg/resvg-wasm 2.6.2 も webp を読めないので、
  // fetchImageAsDataUri が Image Transformations で jpeg に変換してから渡す
  it.each([
    ["webp VP8 (横長)", "landscape.webp", LANDSCAPE_IMAGE_AT, LANDSCAPE_LAYOUT],
    [
      "webp VP8L (横長)",
      "landscape-lossless.webp",
      LANDSCAPE_IMAGE_AT,
      LANDSCAPE_LAYOUT,
    ],
  ])("%s", async (_, fixture, [x, y], layout) => {
    const png = expectOgPng(await fetchPng(imagePath("写真の題", fixture)));
    expectImageDrawnAt(png, x, y);
    expectCardAndMark(png, ...layout);
  });
});
