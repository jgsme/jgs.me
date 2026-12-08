import type { PageContextServer } from "vike/types";
import { render } from "vike/abort";
import { useConfig } from "vike-react/useConfig";
import { getDB } from "@/db/getDB";
import type { Bindings } from "@/server/types";
import { loadAdvent } from "./loadAdvent";

type Context = PageContextServer & {
  env: Bindings;
  routeParams: { year: string };
};

const MIN_YEAR = 2000;
const MAX_YEAR = 2099;
const NOT_FOUND = 404;
// 数字 4 桁だけ。"2026" は通し、"26" や "2026a" は弾く
// https://regex101.com/?regex=%5E%5Cd%7B4%7D%24&testString=2026
const YEAR_PATTERN = /^\d{4}$/;

const data = async (c: Context) => {
  // vike-react の useConfig は最初の await より前に呼ぶ (await の後では
  // 同期の page context が外れていて投げる)。config() を呼ぶのは後でよい。
  const config = useConfig();

  // 年として読めないものは D1 を引かない。
  const raw = c.routeParams.year;
  if (!YEAR_PATTERN.test(raw)) throw render(NOT_FOUND);
  const year = Number(raw);
  if (year < MIN_YEAR || year > MAX_YEAR) throw render(NOT_FOUND);

  const advent = await loadAdvent(getDB(c.env.DB), year);

  config({ title: `COUNTDOWN CALENDAR ${year} - I am Electrical machine` });

  return {
    ok: true as const,
    view: "advent" as const,
    ...advent,
  };
};

export default data;
