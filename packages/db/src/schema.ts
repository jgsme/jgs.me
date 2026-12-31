import {
  sqliteTable,
  text,
  integer,
  real,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { relations, sql } from "drizzle-orm";

export const pages = sqliteTable(
  "page",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    created: text("created")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updated: text("updated")
      .notNull()
      .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),
    image: text("image"),
    // 本文オブジェクトの R2 キー。Scrapbox 由来は Scrapbox ID (R2 上は
    // <bodyKey>.json)、diary (Micropub) 由来は sb-<uuid> (R2 上は
    // <bodyKey>.sb、1行目が題の Scrapbox 記法プレーンテキスト)。
    // DB のカラム名は歴史的経緯で sbID のまま。
    bodyKey: text("sbID").notNull(),
    // diary でネタバレの印を付けた page。SNS へは本文を出さず、ページでは
    // 押すまで本文を伏せる。
    spoiler: integer("spoiler", { mode: "boolean" }).notNull().default(false),
  },
  // title は /pages/<title> の実キー。重複すると片方が引けなくなり、
  // Micropub の update も「同題が 2 件」で弾かれる。今 0 件なので貼れる。
  (t) => [uniqueIndex("page_title_unique").on(t.title)],
);

export const articles = sqliteTable("article", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  pageID: integer("pageID")
    .notNull()
    .references(() => pages.id),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  // 記事が書かれた日 "YYYY-MM-DD"。決まらない記事は null で、周年日記に出ない。
  // created はページが D1 に入った時刻で、記事が書かれた日ではない。
  date: text("date"),
});

export const articleRelations = relations(articles, ({ one }) => ({
  page: one(pages, {
    fields: [articles.pageID],
    references: [pages.id],
  }),
}));

export const excludedPages = sqliteTable("excluded_page", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  pageID: integer("pageID")
    .notNull()
    .references(() => pages.id),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export const excludedPageRelations = relations(excludedPages, ({ one }) => ({
  page: one(pages, {
    fields: [excludedPages.pageID],
    references: [pages.id],
  }),
}));

export const clips = sqliteTable("clip", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  pageID: integer("pageID")
    .notNull()
    .references(() => pages.id),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  // clip の種類。link / quote / photo / video。投入時に diary 側で人が選び、
  // Micropub の category に混ぜて運ばれる (packages/ingest の clipKind)。
  // CHECK 制約を付けないのは、値を増やすときに migration を要らなくするため。
  // 既定が link なのは、kind を送らない古いクライアントからの投入と、
  // 既存 1665 件の移行後の値を一致させるため。
  kind: text("kind").notNull().default("link"),
});

export const clipRelations = relations(clips, ({ one }) => ({
  page: one(pages, {
    fields: [clips.pageID],
    references: [pages.id],
  }),
}));

// zet (diary の日々の断片)。本体は PDS (ds.jgs.me) の me.jgs.diary.zet record で、
// ここと R2 (<bodyKey>.sb) はその写し。at-uri と CID は copy 表
// (protocol = "atproto-zet") が持つ。
// page.title は内部用の "zet:<rkey>" (@jigsaw/db/zet)。人に見せる題は title、
// 無ければ date。
export const zets = sqliteTable(
  "zet",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    pageID: integer("pageID")
      .notNull()
      .references(() => pages.id),
    // record key (TID)。page.title (zet:<rkey>) の元。
    rkey: text("rkey").notNull(),
    // record の date ("YYYY-MM-DD")。一覧はこの降順。
    date: text("date").notNull(),
    // record の title。省かれた record では null。
    title: text("title"),
    created: text("created")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (t) => [
    uniqueIndex("zet_rkey_unique").on(t.rkey),
    // ap / web / og は pageID で leftJoin して 1:1 を前提にする。
    uniqueIndex("zet_page_id_unique").on(t.pageID),
  ],
);

export const zetRelations = relations(zets, ({ one }) => ({
  page: one(pages, {
    fields: [zets.pageID],
    references: [pages.id],
  }),
}));

// AI が作ったページ。article / clip / zet と同居しない (page 1 つに 1 行)。
// 記事ページの URL は /pages/<題> のままで、この表は一覧 (/drucks) と共有 URL
// (/d/{id}) の根拠になる。
export const druck = sqliteTable(
  "druck",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    pageID: integer("pageID")
      .notNull()
      .references(() => pages.id),
    // 記事の日付 ("YYYY-MM-DD")。一覧はこの降順。
    date: text("date").notNull(),
    created: text("created")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (t) => [
    // web / ap / og は pageID で leftJoin して 1:1 を前提にする。
    uniqueIndex("druck_page_id_unique").on(t.pageID),
  ],
);

export const druckRelations = relations(druck, ({ one }) => ({
  page: one(pages, {
    fields: [druck.pageID],
    references: [pages.id],
  }),
}));

// page から分離した公開前の記事。既存の読み出しから届かないよう page 行を持たない。
export const drafts = sqliteTable(
  "draft",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    // 閲覧用の秘密の鍵 (/drafts/<key>)。
    key: text("key").notNull(),
    // 公開前なので page.title と違って一意にしない。
    title: text("title").notNull(),
    bodyKey: text("bodyKey").notNull(),
    spoiler: integer("spoiler", { mode: "boolean" }).notNull().default(false),
    mf2: text("mf2").notNull(),
    created: text("created").notNull(),
    updated: text("updated").notNull(),
  },
  (t) => [uniqueIndex("draft_key_unique").on(t.key)],
);

// 本文中の内部リンク ([foo] / #foo) の索引。逆引きして「この題に言及している
// ページ」を出すために持つ。
//
// toPageID ではなく toTitle を持つのは、リンク先のページが存在しないことが
// あるため (まだ書いていない題へのリンク)。それを出すのがこの表の目的なので、
// ID に解決できることを前提にできない。page.title は UNIQUE なので、読むときに
// 題で引けば一意に定まる。
export const pageLinks = sqliteTable(
  "page_link",
  {
    fromPageID: integer("fromPageID")
      .notNull()
      .references(() => pages.id),
    toTitle: text("toTitle").notNull(),
  },
  // 逆引き (toTitle で引く) が本番の読み方なので索引を貼る。主キーは
  // 「同じページから同じ題へのリンクは 1 行」を保証する。
  (t) => [
    primaryKey({ columns: [t.fromPageID, t.toTitle] }),
    index("page_link_to_title").on(t.toTitle),
  ],
);

// 一人アドベントカレンダーの年ごとの期間。最後に保存した印の期間を正にする。
export const adventCalendars = sqliteTable("advent_calendar", {
  year: integer("year", { mode: "number" }).primaryKey(),
  startDay: integer("startDay", { mode: "number" }).notNull(),
  endDay: integer("endDay", { mode: "number" }).notNull(),
  updated: text("updated")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

// アドベントの日に割り当てた page。新しく印を付けた時だけ、同じ (year, day) の
// 既存の割り当てを奪う。
export const advents = sqliteTable(
  "advent",
  {
    id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
    pageID: integer("pageID")
      .notNull()
      .references(() => pages.id),
    year: integer("year", { mode: "number" }).notNull(),
    day: integer("day", { mode: "number" }).notNull(),
    created: text("created")
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (t) => [
    uniqueIndex("advent_page_id_unique").on(t.pageID),
    uniqueIndex("advent_year_day_unique").on(t.year, t.day),
  ],
);

// 類似度の計算世代。書き込みは INSERT のみで、表示の切り替えは current の UPDATE 1 行で行う。
// 途中まで入った run は current を立てなければ表示に出ないので、ロールバックが要らない。
export const similarityRuns = sqliteTable("similarity_run", {
  id: integer("id", { mode: "number" }).primaryKey({ autoIncrement: true }),
  model: text("model").notNull(),
  params: text("params").notNull(), // {"keep":50,"kr":10,"topN":20} を JSON 文字列で
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  current: integer("current", { mode: "boolean" }).notNull().default(false),
});

// rank を持たないのは、top N もしきい値も読み取り時に決めるため。
// score は raw cosine (足切り用)、adjusted は CSLS 補正後 (並べ替え用)。
export const pageSimilarities = sqliteTable(
  "page_similarity",
  {
    runID: integer("runID")
      .notNull()
      .references(() => similarityRuns.id),
    pageID: integer("pageID")
      .notNull()
      .references(() => pages.id),
    relatedPageID: integer("relatedPageID")
      .notNull()
      .references(() => pages.id),
    score: real("score").notNull(),
    adjusted: real("adjusted").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runID, t.pageID, t.relatedPageID] })],
);

// ActivityPub / AT Protocol の native 表現と ID マッピング。
// 記事の実体は page と R2 が持ち、ここは federation 固有の情報だけを隔離する。
// pivot 形式 (AS2) を都度導出できるよう、各プロトコルの原本をそのまま保存する。
export const objects = sqliteTable("object", {
  // 正準 URI。自分の記事は https://w.jgs.me/o/<page.id>、外部由来は相手の URI。
  id: text("id").primaryKey(),
  // 自分の記事のときだけ入る。外部から受信したオブジェクトは null。
  pageID: integer("pageID").references(() => pages.id),
  sourceProtocol: text("source_protocol").notNull(), // 'ap' | 'web' | 'atproto'
  as2: text("as2"),
  mf2: text("mf2"),
  atproto: text("atproto"),
  ourAs2: text("our_as2"),
  deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updated: text("updated")
    .notNull()
    .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),
});

// 同一オブジェクトの他プロトコルでの複製。
// objectID には object.id が入る。それ以外の用途に流用しない。
// cid は AT Protocol 専用。AS2 に CID を置く場所がなく、
// pivot を往復させると空文字になるため独立したカラムで持つ。
export const copies = sqliteTable(
  "copy",
  {
    objectID: text("objectID").notNull(),
    protocol: text("protocol").notNull(),
    uri: text("uri").notNull(),
    cid: text("cid"),
  },
  (t) => [primaryKey({ columns: [t.objectID, t.protocol] })],
);

// 受信した反応。ActivityPub 経由と Webmention 経由を同じテーブルに入れる。
// 読者にとって「Mastodon の Like」と「IndieWeb の u-like-of」は同じものなので、
// 表示層は source_protocol を見ない。
export const reactions = sqliteTable("reaction", {
  id: text("id").primaryKey(),
  targetPageID: integer("targetPageID")
    .notNull()
    .references(() => pages.id),
  sourceProtocol: text("source_protocol").notNull(), // 'ap' | 'web'
  kind: text("kind").notNull(), // like | emoji | announce | reply | mention
  emoji: text("emoji"),
  actorName: text("actor_name"),
  actorURL: text("actor_url"),
  actorIcon: text("actor_icon"),
  content: text("content"),
  // 反応元ページ。カード表示に使う。Webmention 受信時だけ埋まる。
  // actor_url は「著者」の URL なので、どのページから来たかはこちらで持つ。
  sourceURL: text("source_url"),
  sourceTitle: text("source_title"),
  // カードのサムネ。反応元の og:image を R2 に取り込んだ URL。
  sourceImage: text("source_image"),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  // Undo(Like) 等で取り消されたときに立てる。行は消さず履歴として残す。
  undone: integer("undone", { mode: "boolean" }).notNull().default(false),
});

export const followers = sqliteTable("follower", {
  id: text("id").primaryKey(), // follower の actor URI
  protocol: text("protocol").notNull(),
  inbox: text("inbox").notNull(),
  sharedInbox: text("shared_inbox"),
  state: text("state").notNull(), // 'pending' | 'accepted'
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

// Gyazo から取り込んだ画像の対応表。
// R2 のキーは内容の sha256 なので、この表が無いとキーから元の Gyazo 画像に
// 戻れない。移行は 2026-12-31 に終わり、読み書きするコードはもう無い。
// 記録として残す。
export const gyazoMedia = sqliteTable("gyazo_media", {
  gyazoHash: text("gyazoHash").primaryKey(),
  r2Key: text("r2Key").notNull(),
  contentType: text("contentType").notNull(),
  bytes: integer("bytes").notNull(),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

// Chrome 拡張 (clipper) から投稿した画像。他所のページで見つけた画像を
// w-media に取り込み、i.jgs.me/<id> を OG 付きページとして配る。
// id は内容の sha256 で、R2 のキー (<id>.<ext>) と一致する。同じ画像を
// 二度投稿しても 1 行にまとまる。
//
// micropub の media endpoint 由来の画像と同じバケットに同居する。i.jgs.me は
// 行の無い画像も R2 から素朴にページにするので、この表は「出典を持つ画像」と
// 「ページを消した画像」(deleted_at) を覚えておく場所になっている。
export const sharedImages = sqliteTable("shared_image", {
  id: text("id").primaryKey(),
  ext: text("ext").notNull(),
  // 出典ページの URL (拡張の tab.url)。取れないことがあるので nullable。
  sourceURL: text("source_url"),
  // 元画像の URL (拡張の info.srcUrl)。data: は巨大になるので保存しない。
  srcURL: text("src_url"),
  // 出典ページのタイトル。og:title に出す。
  sourceTitle: text("source_title"),
  // og:image:width / height に出す。unfurl のレイアウトが安定する。
  width: integer("width", { mode: "number" }),
  height: integer("height", { mode: "number" }),
  bytes: integer("bytes", { mode: "number" }).notNull(),
  created: text("created")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  // ページを消した日時。R2 の実体は消さない (記事本文から参照されうる) ので、
  // 行ごと消すと R2 フォールバックでページが復活してしまう。
  // 同じ画像を拡張から投稿し直すと null に戻る。
  deletedAt: text("deleted_at"),
});

// w-media の画像の寸法。記事の描画前に枠の大きさを決めて、
// 画像の読み込みでレイアウトが動かないようにする。
export const mediaSizes = sqliteTable("media_size", {
  r2Key: text("r2Key").primaryKey(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
});
