import { drizzle } from "drizzle-orm/d1";
import { inArray } from "drizzle-orm";
import { mediaSizes } from "@jigsaw/db";
import {
  imageSize,
  isImageKey,
  saveMediaSizes,
  type ImageSize,
} from "@jigsaw/media/size";
import type { Env } from "./index";

// 約 7,000 枚を現実的な時間で終えつつ、開いたままの接続を積まない。
const CONCURRENCY = 5;
// 1 枚が固まってもリクエストは返し、errors に残す。
const MEASURE_TIMEOUT_MS = 10_000;
// known の inArray が D1 の 100 バインドに収まる範囲。
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;

export type MediaSizeBackfillDeps = {
  list: (
    cursor: string | null,
    limit: number,
  ) => Promise<{ keys: string[]; nextCursor: string | null }>;
  known: (keys: string[]) => Promise<Set<string>>;
  measure: (key: string) => Promise<ImageSize>;
  save: (rows: (ImageSize & { r2Key: string })[]) => Promise<void>;
};

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function runMediaSizeBackfill(
  deps: MediaSizeBackfillDeps,
  cursor: string | null,
  limit: number,
): Promise<{
  processed: number;
  nextCursor: string | null;
  saved: number;
  errors: { key: string; error: string }[];
}> {
  const { keys, nextCursor } = await deps.list(cursor, limit);
  const images = keys.filter(isImageKey);
  const known = images.length ? await deps.known(images) : new Set<string>();
  const targets = images.filter((key) => !known.has(key));

  const rows: (ImageSize & { r2Key: string })[] = [];
  const errors: { key: string; error: string }[] = [];
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    await Promise.all(
      targets.slice(i, i + CONCURRENCY).map(async (key) => {
        // 1 枚の例外で 500 にすると nextCursor が返らず、そこから先に進めない。
        try {
          const size = await withTimeout(deps.measure(key), MEASURE_TIMEOUT_MS);
          rows.push({ r2Key: key, ...size });
        } catch (e) {
          errors.push({
            key,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }),
    );
  }
  if (rows.length) await deps.save(rows);

  return { processed: keys.length, nextCursor, saved: rows.length, errors };
}

// D1 / R2 / Images の binding をロジックの依存に差すだけの層。
export async function handleMediaSizeBackfill(
  request: Request,
  env: Env,
): Promise<Response> {
  let body: { cursor?: unknown; limit?: unknown };
  try {
    // JSON の null も object として扱えないので弾く。
    const json: unknown = await request.json();
    if (typeof json !== "object" || json === null) throw new Error();
    body = json;
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }

  const cursor = body.cursor ?? null;
  const limit = body.limit === undefined ? DEFAULT_LIMIT : body.limit;
  if (cursor !== null && (typeof cursor !== "string" || cursor === "")) {
    return Response.json(
      { error: "cursor must be a non-empty string or null" },
      { status: 400 },
    );
  }
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    return Response.json(
      { error: `limit must be 1-${MAX_LIMIT}` },
      { status: 400 },
    );
  }

  const db = drizzle(env.DB);

  const deps: MediaSizeBackfillDeps = {
    list: async (cursor, limit) => {
      const r = await env.MEDIA.list({ cursor: cursor ?? undefined, limit });
      return {
        keys: r.objects.map((o) => o.key),
        nextCursor: r.truncated ? r.cursor : null,
      };
    },
    known: async (keys) => {
      const rows = await db
        .select({ r2Key: mediaSizes.r2Key })
        .from(mediaSizes)
        .where(inArray(mediaSizes.r2Key, keys));
      return new Set(rows.map((r) => r.r2Key));
    },
    measure: async (key) => {
      const object = await env.MEDIA.get(key);
      if (!object) throw new Error("not found");
      return imageSize(env.IMAGES, key, object.body, async () => {
        // body は info が読み切っているので、先頭だけ取り直す。
        const head = await env.MEDIA.get(key, {
          range: { offset: 0, length: 10 },
        });
        if (!head) throw new Error("not found");
        return new Uint8Array(await head.arrayBuffer());
      });
    },
    save: (rows) => saveMediaSizes(env.DB, rows),
  };

  return Response.json(await runMediaSizeBackfill(deps, cursor, limit));
}
