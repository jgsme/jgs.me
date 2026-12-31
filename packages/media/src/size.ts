import { mediaSizes } from "@jigsaw/db";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

export type ImageSize = { width: number; height: number };

type Images = Pick<ImagesBinding, "info">;

// zet の画像は micropub の応答の中で 1 枚ずつ直列に測り、diary の client は
// 15 秒で諦めるので短く切る。取りこぼしは backfill が拾う。
const INFO_TIMEOUT_MS = 1500;

// D1 は 1 文 100 バインドまで。1 行 3 列。
const ROWS_PER_INSERT = 30;

export function isImageKey(key: string): boolean {
  return /^[0-9a-f]{64}\.(png|jpg|gif|webp|avif)$/.test(key);
}

// GIF は署名 6 バイトの直後に幅と高さが little endian で 2 バイトずつ並ぶ。
export function gifSize(head: Uint8Array): ImageSize | null {
  if (head.length < 10) return null;
  const signature = String.fromCharCode(...head.subarray(0, 6));
  if (signature !== "GIF87a" && signature !== "GIF89a") return null;
  const width = head[6]! | (head[7]! << 8);
  const height = head[8]! | (head[9]! << 8);
  return width && height ? { width, height } : null;
}

export async function imageSize(
  images: Images,
  key: string,
  stream: ReadableStream<Uint8Array>,
  head: () => Promise<Uint8Array>,
): Promise<ImageSize> {
  try {
    const info = await images.info(stream);
    // SVG の応答には寸法が無い。
    if (!("width" in info)) throw new Error(`no size: ${info.format}`);
    return { width: info.width, height: info.height };
  } catch (error) {
    // Images が大きい GIF などを断っても、GIF はヘッダだけで寸法が分かる。
    const size = key.endsWith(".gif") ? gifSize(await head()) : null;
    if (size) return size;
    throw error;
  }
}

export async function saveMediaSizes(
  db: D1Database,
  rows: (ImageSize & { r2Key: string })[],
): Promise<void> {
  const orm = drizzle(db);
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    await orm
      .insert(mediaSizes)
      .values(rows.slice(i, i + ROWS_PER_INSERT))
      .onConflictDoUpdate({
        target: mediaSizes.r2Key,
        set: { width: sql`excluded.width`, height: sql`excluded.height` },
      });
  }
}

class TimeoutError extends Error {}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`timeout ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// 寸法は無くても画像は出せるので、失敗しても画像の保存は止めない (reject しない)。
// "timeout" は info が固まった印で、まとめて測る側が残りを控えるのに使う。
// GIF がヘッダから寸法を取れた場合も、待った時間は同じなので "timeout"。
export async function recordMediaSize(
  env: { DB: D1Database; IMAGES: Images },
  key: string,
  bytes: ArrayBuffer,
): Promise<"ok" | "failed" | "timeout"> {
  if (!isImageKey(key)) return "ok";
  let timedOut = false;
  try {
    const size = await imageSize(
      {
        info: async (stream) => {
          try {
            return await withTimeout(env.IMAGES.info(stream), INFO_TIMEOUT_MS);
          } catch (error) {
            timedOut = error instanceof TimeoutError;
            throw error;
          }
        },
      },
      key,
      new Response(bytes).body!,
      async () => new Uint8Array(bytes.slice(0, 10)),
    );
    await saveMediaSizes(env.DB, [{ r2Key: key, ...size }]);
    return timedOut ? "timeout" : "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[media-size] ${key} ${message}`);
    return timedOut ? "timeout" : "failed";
  }
}
