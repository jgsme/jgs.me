import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { fetchMediaSizes } from "./mediaSize";

type DB = Parameters<typeof fetchMediaSizes>[0];

const R2 = "https://r2.jgs.me";

const setup = (rows: [string, number, number][]) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    `CREATE TABLE media_size (
      r2Key TEXT PRIMARY KEY NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL
    );`,
  );
  const insert = sqlite.prepare(`INSERT INTO media_size VALUES (?, ?, ?)`);
  for (const row of rows) insert.run(...row);

  const binds: number[] = [];
  const db = drizzle(async (query, params) => {
    binds.push(params.length);
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    return { rows: statement.all(...(params as string[])) as unknown[] };
  }) as unknown as DB;
  return { db, binds };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchMediaSizes", () => {
  it("記録のある画像だけ、本文に書かれた URL を key にして返す", async () => {
    const { db } = setup([["a.png", 300, 200]]);
    const sizes = await fetchMediaSizes(db, [
      `${R2}/a.png`,
      `${R2}/a.png#x`,
      `${R2}/a.png?q=1`,
      `${R2}/missing.png`,
    ]);
    const size = { width: 300, height: 200 };
    expect(sizes).toEqual({
      [`${R2}/a.png`]: size,
      [`${R2}/a.png#x`]: size,
      [`${R2}/a.png?q=1`]: size,
    });
  });

  it("外部の URL だけなら DB を引かない", async () => {
    const { db, binds } = setup([]);
    const sizes = await fetchMediaSizes(db, [
      "https://example.com/a.png",
      "https://r2.jgs.me.evil.example/a.png",
    ]);
    expect(sizes).toEqual({});
    expect(binds).toEqual([]);
  });

  // D1 は 1 文 100 バインドまで。
  it("200 枚は 3 回に割って引く", async () => {
    const keys = Array.from({ length: 200 }, (_, i) => `${i}.png`);
    const { db, binds } = setup(keys.map((key) => [key, 1, 1]));
    const sizes = await fetchMediaSizes(
      db,
      keys.map((key) => `${R2}/${key}`),
    );
    expect(binds).toEqual([90, 90, 20]);
    expect(Object.keys(sizes)).toHaveLength(200);
  });

  it("DB が throw したら空を返す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = drizzle(async () => {
      throw new Error("no such table: media_size");
    }) as unknown as DB;
    await expect(fetchMediaSizes(db, [`${R2}/a.png`])).resolves.toEqual({});
    expect(error).toHaveBeenCalled();
  });
});
