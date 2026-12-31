import { inArray } from "drizzle-orm";
import { mediaSizes } from "@jigsaw/db";
import type { getDB } from "@/db/getDB";

// key は本文に書かれた画像 URL。
export type MediaSizes = Record<string, { width: number; height: number }>;

const MEDIA_BASE = "https://r2.jgs.me/";

// D1 は 1 文 100 バインドまで。
const KEYS_PER_QUERY = 90;

// URL の #fragment と ?query は R2 の key に含まれない。
function mediaKeyOf(url: string): string | null {
  if (!url.startsWith(MEDIA_BASE)) return null;
  return url.slice(MEDIA_BASE.length).split(/[?#]/)[0];
}

// 寸法は無くても画像は出せるので、引けなくてもページは落とさない。
export async function fetchMediaSizes(
  db: ReturnType<typeof getDB>,
  urls: string[],
): Promise<MediaSizes> {
  const targets = urls.flatMap((url) => {
    const key = mediaKeyOf(url);
    return key === null ? [] : [{ url, key }];
  });
  const keys = [...new Set(targets.map((t) => t.key))];
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += KEYS_PER_QUERY) {
    chunks.push(keys.slice(i, i + KEYS_PER_QUERY));
  }

  try {
    const results = await Promise.all(
      chunks.map((chunk) =>
        db.select().from(mediaSizes).where(inArray(mediaSizes.r2Key, chunk)),
      ),
    );
    const found = new Map(results.flat().map((row) => [row.r2Key, row]));
    return Object.fromEntries(
      targets.flatMap(({ url, key }) => {
        const row = found.get(key);
        return row ? [[url, { width: row.width, height: row.height }]] : [];
      }),
    );
  } catch (error) {
    console.error("[media-size]", error);
    return {};
  }
}
