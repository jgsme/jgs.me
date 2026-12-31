import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gifSize,
  imageSize,
  isImageKey,
  recordMediaSize,
  saveMediaSizes,
} from "./size";

const HASH = "0123456789abcdef".repeat(4);

// 1462x862 の GIF の先頭 10 バイト
const gifHead = (signature = "GIF89a") =>
  new Uint8Array([
    ...new TextEncoder().encode(signature),
    0xb6,
    0x05,
    0x5e,
    0x03,
  ]);

type Info = ImagesBinding["info"];

const infoOk: Info = async () => ({
  format: "image/png",
  fileSize: 1,
  width: 640,
  height: 480,
});
const infoFail: Info = async () => {
  throw new Error("boom");
};
const infoHang: Info = () => new Promise(() => {});

const stream = () => new Response("x").body!;

// drizzle の d1 が insert で使うのは prepare → bind → run だけ。
function fakeDB(run: () => Promise<unknown> = async () => ({})) {
  const statements: { query: string; params: unknown[] }[] = [];
  const db = {
    prepare: (query: string) => ({
      bind: (...params: unknown[]) => ({
        run: () => {
          statements.push({ query, params });
          return run();
        },
      }),
    }),
  } as unknown as D1Database;
  return { db, statements };
}

describe("isImageKey", () => {
  it.each(["png", "jpg", "gif", "webp", "avif"])("%s は true", (ext) => {
    expect(isImageKey(`${HASH}.${ext}`)).toBe(true);
  });

  it.each([`${HASH}.json`, `${HASH}.mp4`, `${"z".repeat(64)}.png`, "a.png"])(
    "%s は false",
    (key) => {
      expect(isImageKey(key)).toBe(false);
    },
  );
});

describe("gifSize", () => {
  it.each(["GIF87a", "GIF89a"])("%s の寸法を読む", (signature) => {
    expect(gifSize(gifHead(signature))).toEqual({ width: 1462, height: 862 });
  });

  it("署名が違えば null", () => {
    expect(gifSize(gifHead("GIF00a"))).toBeNull();
  });

  it("10 バイト未満は null", () => {
    expect(gifSize(gifHead().slice(0, 9))).toBeNull();
  });

  it("0 を含む寸法は null", () => {
    const head = gifHead();
    head[6] = 0;
    head[7] = 0;
    expect(gifSize(head)).toBeNull();
  });
});

describe("imageSize", () => {
  const head = vi.fn(async () => gifHead());
  beforeEach(() => head.mockClear());

  it("info の値を返す", async () => {
    expect(
      await imageSize({ info: infoOk }, `${HASH}.gif`, stream(), head),
    ).toEqual({ width: 640, height: 480 });
    expect(head).not.toHaveBeenCalled();
  });

  it("gif で info が失敗したらヘッダの寸法", async () => {
    expect(
      await imageSize({ info: infoFail }, `${HASH}.gif`, stream(), head),
    ).toEqual({ width: 1462, height: 862 });
  });

  it("png で info が失敗したら throw し head を呼ばない", async () => {
    await expect(
      imageSize({ info: infoFail }, `${HASH}.png`, stream(), head),
    ).rejects.toThrow("boom");
    expect(head).not.toHaveBeenCalled();
  });

  it("gif でヘッダも読めなければ元のエラーを throw", async () => {
    const broken = vi.fn(async () => gifHead("GIF00a"));
    await expect(
      imageSize({ info: infoFail }, `${HASH}.gif`, stream(), broken),
    ).rejects.toThrow("boom");
    expect(broken).toHaveBeenCalledOnce();
  });

  it("寸法の無い応答 (svg) は throw", async () => {
    const info: Info = async () => ({ format: "image/svg+xml" });
    await expect(
      imageSize({ info }, `${HASH}.png`, stream(), head),
    ).rejects.toThrow();
  });
});

describe("saveMediaSizes", () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      r2Key: `k${i}`,
      width: i + 1,
      height: i + 2,
    }));

  it("空なら何もしない", async () => {
    const { db, statements } = fakeDB();
    await saveMediaSizes(db, []);
    expect(statements).toHaveLength(0);
  });

  it("r2Key で upsert する", async () => {
    const { db, statements } = fakeDB();
    await saveMediaSizes(db, rows(1));
    expect(statements[0]!.query).toMatch(/on conflict.*do update set/i);
    expect(statements[0]!.query).toContain("excluded.width");
    expect(statements[0]!.query).toContain("excluded.height");
    expect(statements[0]!.params).toEqual(["k0", 1, 2]);
  });

  // D1 は 1 文 100 バインドまで
  it("30 行ずつに分ける", async () => {
    const { db, statements } = fakeDB();
    await saveMediaSizes(db, rows(61));
    expect(statements.map((s) => s.params.length)).toEqual([90, 90, 3]);
  });
});

describe("recordMediaSize", () => {
  const bytes = gifHead().buffer as ArrayBuffer;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    error.mockRestore();
  });

  it("測った寸法を書き、タイマーを残さない", async () => {
    const { db, statements } = fakeDB();
    expect(
      await recordMediaSize(
        { DB: db, IMAGES: { info: infoOk } },
        `${HASH}.png`,
        bytes,
      ),
    ).toBe("ok");
    expect(statements[0]!.params).toEqual([`${HASH}.png`, 640, 480]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("info が失敗しても resolve し、ログを出す", async () => {
    const { db, statements } = fakeDB();
    await expect(
      recordMediaSize(
        { DB: db, IMAGES: { info: infoFail } },
        `${HASH}.png`,
        bytes,
      ),
    ).resolves.toBe("failed");
    expect(statements).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(`[media-size] ${HASH}.png boom`);
  });

  it("info が決着しなくても 1.5 秒で諦める", async () => {
    const { db, statements } = fakeDB();
    let done = false;
    const p = recordMediaSize(
      { DB: db, IMAGES: { info: infoHang } },
      `${HASH}.png`,
      bytes,
    ).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(1499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBe("timeout");
    expect(statements).toHaveLength(0);
    expect(error).toHaveBeenCalledOnce();
  });

  it("gif は info が決着しなければヘッダの寸法を書く", async () => {
    const { db, statements } = fakeDB();
    const p = recordMediaSize(
      { DB: db, IMAGES: { info: infoHang } },
      `${HASH}.gif`,
      bytes,
    );
    await vi.advanceTimersByTimeAsync(1500);
    // ヘッダで寸法が取れても、呼び出し側が次を控えられるように timeout。
    expect(await p).toBe("timeout");
    expect(statements[0]!.params).toEqual([`${HASH}.gif`, 1462, 862]);
  });

  it("D1 が失敗しても resolve し、ログを出す", async () => {
    const { db } = fakeDB(async () => {
      throw new Error("d1 down");
    });
    await expect(
      recordMediaSize(
        { DB: db, IMAGES: { info: infoOk } },
        `${HASH}.png`,
        bytes,
      ),
    ).resolves.toBe("failed");
    expect(error).toHaveBeenCalledOnce();
  });

  it("IMAGES が無くても reject しない", async () => {
    const { db } = fakeDB();
    await expect(
      recordMediaSize(
        { DB: db, IMAGES: undefined as unknown as ImagesBinding },
        `${HASH}.png`,
        bytes,
      ),
    ).resolves.toBe("failed");
    expect(error).toHaveBeenCalledOnce();
  });

  it("画像でないキーでは info を呼ばない", async () => {
    const { db, statements } = fakeDB();
    const info = vi.fn(infoOk);
    await recordMediaSize({ DB: db, IMAGES: { info } }, `${HASH}.json`, bytes);
    expect(info).not.toHaveBeenCalled();
    expect(statements).toHaveLength(0);
  });
});
