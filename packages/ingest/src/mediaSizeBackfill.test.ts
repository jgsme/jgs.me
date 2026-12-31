import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";
import {
  runMediaSizeBackfill,
  type MediaSizeBackfillDeps,
} from "./mediaSizeBackfill";

const key = (n: number, ext = "png") =>
  `${n.toString(16).padStart(64, "0")}.${ext}`;

function deps(
  keys: string[],
  {
    known = [],
    nextCursor = null,
  }: { known?: string[]; nextCursor?: string | null } = {},
) {
  const saved: { r2Key: string; width: number; height: number }[] = [];
  const measured: string[] = [];
  const d: MediaSizeBackfillDeps = {
    list: async () => ({ keys, nextCursor }),
    known: async (asked) => new Set(asked.filter((k) => known.includes(k))),
    measure: async (k) => {
      measured.push(k);
      return { width: 640, height: 480 };
    },
    save: async (rows) => {
      saved.push(...rows);
    },
  };
  return { deps: d, saved, measured };
}

describe("runMediaSizeBackfill", () => {
  it("記録済みと画像でないキーは測らない", async () => {
    const {
      deps: d,
      saved,
      measured,
    } = deps([key(1), key(2, "json"), key(3)], { known: [key(1)] });

    const r = await runMediaSizeBackfill(d, null, 20);

    expect(measured).toEqual([key(3)]);
    expect(saved).toEqual([{ r2Key: key(3), width: 640, height: 480 }]);
    expect(r).toEqual({
      processed: 3,
      nextCursor: null,
      saved: 1,
      errors: [],
    });
  });

  it("1 枚が throw しても残りを save する", async () => {
    const { deps: d, saved } = deps([key(1), key(2), key(3)]);
    d.measure = async (k) => {
      if (k === key(2)) throw new Error("boom");
      return { width: 1, height: 2 };
    };

    const r = await runMediaSizeBackfill(d, null, 20);

    expect(saved.map((s) => s.r2Key)).toEqual([key(1), key(3)]);
    expect(r.saved).toBe(2);
    expect(r.errors).toEqual([{ key: key(2), error: "boom" }]);
  });

  it("cursor と limit を list に渡し、nextCursor はそのまま返す", async () => {
    const { deps: d } = deps([key(1)], { nextCursor: "next" });
    const list = vi.fn(d.list);
    d.list = list;

    const r = await runMediaSizeBackfill(d, "here", 7);

    expect(list).toHaveBeenCalledWith("here", 7);
    expect(r.nextCursor).toBe("next");
  });

  it("画像が 0 枚のページでも nextCursor を返す", async () => {
    const { deps: d, measured } = deps([key(1, "json")], {
      nextCursor: "next",
    });

    const r = await runMediaSizeBackfill(d, null, 20);

    expect(measured).toEqual([]);
    expect(r).toEqual({
      processed: 1,
      nextCursor: "next",
      saved: 0,
      errors: [],
    });
  });

  it("同時に測るのは 5 枚まで", async () => {
    const keys = Array.from({ length: 12 }, (_, i) => key(i));
    const { deps: d, saved } = deps(keys);
    let running = 0;
    let peak = 0;
    d.measure = async () => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return { width: 1, height: 1 };
    };

    await runMediaSizeBackfill(d, null, 20);

    expect(peak).toBe(5);
    expect(saved.map((s) => s.r2Key)).toEqual(keys);
  });
});

describe("POST /internal/media-size-backfill", () => {
  // drizzle の d1 が select / insert で使うのは prepare → bind → raw / run だけ。
  function fakeEnv({
    keys = [] as string[],
    truncated = false,
    known = [] as string[],
  } = {}) {
    const statements: { query: string; params: unknown[] }[] = [];
    const list = vi.fn(async () => ({
      objects: keys.map((k) => ({ key: k })),
      truncated,
      ...(truncated ? { cursor: "next" } : {}),
    }));
    const get = vi.fn(async (_key: string, options?: { range: unknown }) => {
      const bytes = new TextEncoder().encode("GIF89a\x02\0\x03\0");
      return options
        ? { arrayBuffer: async () => bytes.buffer }
        : { body: new Response(bytes).body };
    });
    const DB = {
      prepare: (query: string) => ({
        bind: (...params: unknown[]) => ({
          raw: async () => {
            statements.push({ query, params });
            return known.map((k) => [k]);
          },
          run: async () => {
            statements.push({ query, params });
            return {};
          },
        }),
      }),
    };
    const env = {
      SIMILARITY_TOKEN: "secret",
      DB,
      MEDIA: { list, get },
      IMAGES: {
        info: async () => {
          throw new Error("too large");
        },
      },
    } as unknown as Env;
    return { env, list, get, statements };
  }

  const post = (env: Env, body: string, token = "secret") =>
    worker.fetch(
      new Request("https://ingest.test/internal/media-size-backfill", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body,
      }),
      env,
    );

  it("認証が無ければ 401", async () => {
    const { env, list } = fakeEnv();
    expect((await post(env, "{}", "wrong")).status).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });

  it("limit の既定は 20、truncated でなければ nextCursor は null", async () => {
    const { env, list } = fakeEnv();

    const res = await post(env, "{}");

    expect(await res.json()).toEqual({
      processed: 0,
      nextCursor: null,
      saved: 0,
      errors: [],
    });
    expect(list).toHaveBeenCalledWith({ cursor: undefined, limit: 20 });
  });

  it("未記録の画像を測って書く (gif は先頭 10 バイトを取り直す)", async () => {
    const { env, list, get, statements } = fakeEnv({
      keys: [key(1, "gif"), key(2)],
      known: [key(2)],
      truncated: true,
    });

    const res = await post(env, JSON.stringify({ cursor: "c", limit: 50 }));

    expect(await res.json()).toEqual({
      processed: 2,
      nextCursor: "next",
      saved: 1,
      errors: [],
    });
    expect(list).toHaveBeenCalledWith({ cursor: "c", limit: 50 });
    expect(get).toHaveBeenCalledWith(key(1, "gif"), {
      range: { offset: 0, length: 10 },
    });
    expect(statements.at(-1)!.params).toEqual([key(1, "gif"), 2, 3]);
  });

  it.each([
    "nope",
    "null",
    '{"limit":0}',
    '{"limit":51}',
    '{"limit":1.5}',
    '{"limit":"20"}',
    '{"cursor":""}',
    '{"cursor":1}',
  ])("%s は 400", async (body) => {
    const { env, list } = fakeEnv();
    expect((await post(env, body)).status).toBe(400);
    expect(list).not.toHaveBeenCalled();
  });

  describe("固まる呼び出し", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const hang = () => new Promise<never>(() => {});

    async function run(env: Env) {
      vi.useFakeTimers();
      let done = false;
      const p = post(env, "{}").finally(() => (done = true));
      await vi.advanceTimersByTimeAsync(9999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const res = await p;
      expect(vi.getTimerCount()).toBe(0);
      return res.json();
    }

    it("gif は info が固まってもヘッダの寸法を書く", async () => {
      const { env, statements } = fakeEnv({ keys: [key(1, "gif")] });
      env.IMAGES.info = hang;

      expect(await run(env)).toMatchObject({ saved: 1, errors: [] });
      expect(statements.at(-1)!.params).toEqual([key(1, "gif"), 2, 3]);
    });

    it("png は info が固まれば errors に入れ、残りは書く", async () => {
      const { env } = fakeEnv({ keys: [key(1), key(2, "gif")] });
      env.IMAGES.info = hang;

      expect(await run(env)).toMatchObject({
        saved: 1,
        errors: [{ key: key(1), error: "timeout 10000ms" }],
      });
    });

    it("R2 の get が固まれば errors に入れる", async () => {
      const { env, get } = fakeEnv({ keys: [key(1)] });
      get.mockImplementation(hang);

      expect(await run(env)).toMatchObject({
        saved: 0,
        errors: [{ key: key(1), error: "timeout 10000ms" }],
      });
    });

    it("ヘッダの読み直しが固まれば errors に入れる", async () => {
      const { env, get } = fakeEnv({ keys: [key(1, "gif")] });
      const original = get.getMockImplementation()!;
      get.mockImplementation((k, options) =>
        options ? Promise.resolve({ arrayBuffer: hang }) : original(k, options),
      );

      expect(await run(env)).toMatchObject({
        saved: 0,
        errors: [{ key: key(1, "gif"), error: "timeout 10000ms" }],
      });
    });
  });
});
