import type { Server } from "vike/types";
import { Hono } from "hono";
import vike from "@vikejs/hono";
import type { Bindings } from "./server/types";
import { createCacheMiddleware } from "./server/cache";
import { isAdventTopJack } from "./utils/advent";
import { jstDate } from "@jigsaw/db/article-date";
import { redirects } from "./server/routes/redirects";
import { rss } from "./server/routes/rss";
import { robots } from "./server/routes/robots";
import { random } from "./server/routes/random";
import { wellknown } from "./server/routes/wellknown";
import { objects } from "./server/routes/objects";
import { reactions } from "./server/routes/reactions";
import { backlinks } from "./server/routes/backlinks";
import { internal } from "./server/routes/internal";
import { suggest } from "./server/routes/suggest";
import { draftHeadersMiddleware } from "./pages/draft/@key/draftHeaders";

const app = new Hono<{ Bindings: Bindings }>();

// カウントダウンカレンダーの乗っ取り中は、記事を出した日の箱と today の枠が変わるので
// /advent/* と同じ 5 分に縮める (記事の公開では / を purge しない)
app.use(
  "/",
  createCacheMiddleware(() =>
    isAdventTopJack(jstDate(new Date().toISOString()) ?? "") ? 300 : 86400,
  ),
);
app.use("/pages/*", createCacheMiddleware(86400));
app.use("/a/*", createCacheMiddleware(604800));
app.use("/p/*", createCacheMiddleware(604800));
app.use("/c/*", createCacheMiddleware(604800));
app.use("/z/*", createCacheMiddleware(604800));
// /clips は 1 ページ 20 件ぶん R2 GET が走るページ。トップからの導線が
// このブランチで初めて張られるので、/ と同じ TTL でキャッシュする。
app.use("/clips*", createCacheMiddleware(86400));
// zet の一覧。個別の zet は /pages/zet%3A<rkey> (上の /pages/*) に載る。
// ingest が create / update のたびに /zets を purge する (packages/ingest/src/zet.ts)。
app.use("/zets*", createCacheMiddleware(86400));
// druck の一覧。ingest が create / update のたびに /drucks を purge する。
app.use("/drucks*", createCacheMiddleware(86400));
app.use("/on-this-day/*", createCacheMiddleware(86400));
// カウントダウンカレンダー。記事を出した日のマスと today の枠が変わるので短く焼く。
// ingest は purge しないので、出してから最大 5 分は前のまま。
app.use("/advent/*", createCacheMiddleware(300));
// 検索サジェストは打鍵ごとに飛ぶ。同じ語は他人の打鍵とも重なるので、
// 短く焼くだけで D1 を引く回数がまとめて減る。
app.use("/api/search/suggest", createCacheMiddleware(300));

// 下書きの 404 / 500 にもヘッダを付ける (+data だけでは落ちる。draftHeaders.ts)。
app.use("/drafts/*", draftHeadersMiddleware);

app.route("/", redirects);
app.route("/", rss);
app.route("/", robots);
app.route("/", random);
app.route("/", wellknown);
app.route("/", objects);
app.route("/", reactions);
app.route("/", backlinks);
app.route("/", internal);
app.route("/", suggest);

vike(app);

export default { fetch: app.fetch } satisfies Server;
