import { expect, it, vi } from "vitest";
import { fetchBody } from "@jigsaw/db/fetch-body";
import { fetchMediaSizes } from "@/server/mediaSize";
import data from "./+data";

// page 行は引けない体にして、本文 (fetchBody) だけ返す。
vi.mock("@/db/getDB", () => {
  const query: Record<string, unknown> = {};
  ["select", "from", "leftJoin", "where"].forEach((m) => {
    query[m] = () => query;
  });
  query.limit = async () => [];
  return { getDB: () => query };
});
vi.mock("@jigsaw/db/fetch-body", () => ({ fetchBody: vi.fn() }));
vi.mock("@/server/mediaSize", () => ({ fetchMediaSizes: vi.fn() }));
vi.mock("@/server/zetByTitle", () => ({
  findZetRkeyByTitle: vi.fn(async () => null),
}));
vi.mock("vike-react/useConfig", () => ({ useConfig: () => () => {} }));

const A = "https://r2.jgs.me/a.png";
const B = "https://r2.jgs.me/b.png";

it("本文の画像の寸法を引いて sizes で返す", async () => {
  const sizes = { [A]: { width: 1000, height: 500 } };
  vi.mocked(fetchBody).mockResolvedValue(`題\n[${A}]\n[[${B}]]`);
  vi.mocked(fetchMediaSizes).mockResolvedValue(sizes);
  const d = await data({
    urlOriginal: "https://w.jgs.me/pages/%E9%A1%8C",
    env: {},
  } as unknown as Parameters<typeof data>[0]);

  expect(fetchMediaSizes).toHaveBeenCalledWith(expect.anything(), [A, B]);
  expect(d.ok).toBe(true);
  if (!d.ok || "view" in d) return;
  expect(d.sizes).toEqual(sizes);
});
