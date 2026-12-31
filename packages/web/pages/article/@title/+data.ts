import type { PageContextServer } from "vike/types";
import type { Bindings } from "@/server/types";
import { getDB } from "@/db/getDB";
import {
  articles,
  clips,
  copies,
  druck,
  objects,
  pageSimilarities,
  pages,
  zets,
} from "@jigsaw/db";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { BACKLINK_INITIAL, fetchBacklinks } from "@/server/backlinks";
import { useConfig } from "vike-react/useConfig";
import { redirect, render } from "vike/abort";
import { fetchBody, fetchRenderedHtml } from "@jigsaw/db/fetch-body";
import { bodyFormatOf } from "@jigsaw/db/body-key";
import { DOCUMENT_COPY_PROTOCOL } from "@jigsaw/db/standard";
import { buildHtmlArticleData } from "./htmlArticleData";
import { resolveArticleDate } from "@jigsaw/db/article-date";
import { zetAtUri, zetPath } from "@jigsaw/db/zet";
import { findZetRkeyByTitle } from "@/server/zetByTitle";
import { pickRandom } from "@/utils/pickRandom";
import { pageTitleFromUrl } from "@/utils/pageTitle";
import { buildArticleBody } from "./articleBody";
import { articleHeading } from "./heading";
import { collectMoteUrls, collectOEmbedUrls } from "./components/embed";
import { fetchOEmbeds, type OEmbeds } from "@/server/oembed";
import { fetchMotes, type Motes } from "@/server/mote";
import { loadXhtmParts, type XhtmParts } from "./xhtmParts";
import { collectImageUrls } from "./components/images";
import { fetchMediaSizes, type MediaSizes } from "@/server/mediaSize";
import { SPOILER_NOTICE } from "@/utils/spoiler";
import { applyHtmlArticleCsp } from "@/utils/htmlArticle";

// bge-m3 の cosine は下駄が高く 0.5 未満がほぼ出ないため、絶対的な意味はない。
// ノイズ切りの調整つまみ。0.60 で全 article の 7% が候補 0 件になる。
const SIMILARITY_MIN = 0.6;
const RELATED_COUNT = 5;

type Context = PageContextServer & {
  env: Bindings;
};

const data = async (c: Context) => {
  const config = useConfig();
  const title = pageTitleFromUrl(c.urlOriginal);
  const db = getDB(c.env.DB);

  const pageInfo = await db
    .select({
      pageId: pages.id,
      articleId: articles.id,
      clipId: clips.id,
      clipKind: clips.kind,
      bodyKey: pages.bodyKey,
      spoiler: pages.spoiler,
      created: pages.created,
      date: articles.date,
      zetId: zets.id,
      zetTitle: zets.title,
      zetDate: zets.date,
      zetRkey: zets.rkey,
      druckId: druck.id,
      druckDate: druck.date,
    })
    .from(pages)
    .leftJoin(articles, eq(articles.pageID, pages.id))
    .leftJoin(clips, eq(clips.pageID, pages.id))
    .leftJoin(zets, eq(zets.pageID, pages.id))
    .leftJoin(druck, eq(druck.pageID, pages.id))
    .where(eq(pages.title, title))
    .limit(1);

  // page が無い題でも、zet の題ならその zet へ飛ばす。本文は zet を題で
  // リンクするが、zet の page.title は zet:<rkey> なので上では引けない。
  // 題は diary 側で変わりうるので 302 (2xx ではないのでエッジにも焼かれない)。
  if (pageInfo.length === 0) {
    const rkey = await findZetRkeyByTitle(db, title);
    if (rkey !== null) throw redirect(zetPath(rkey), 302);
  }

  const pageId = pageInfo[0]?.pageId ?? null;
  const bodyKey = pageInfo[0]?.bodyKey ?? "";
  const articleId = pageInfo[0]?.articleId ?? null;
  const clipId = pageInfo[0]?.clipId ?? null;
  const zetId = pageInfo[0]?.zetId ?? null;
  const druckId = pageInfo[0]?.druckId ?? null;
  // 引用を大きく出すか、動画を大きく出すかは kind だけで決める (+Page.tsx)。
  // clip でなければ null。
  const clipKind = pageInfo[0]?.clipKind ?? null;
  const spoiler = pageInfo[0]?.spoiler ?? false;
  const created = pageInfo[0]?.created ?? "";
  // zet (diary の日々の断片) も記事と同じこのページで出す。zet.date は
  // NOT NULL なので、zetDate が null なら zet ではない。
  const zetDate = pageInfo[0]?.zetDate ?? null;
  const isZet = zetDate !== null;
  const zetRkey = pageInfo[0]?.zetRkey ?? null;
  const atUri = zetRkey === null ? null : zetAtUri(zetRkey);
  // 見出し・<title>・u-url の文字列。zet の page.title (zet:<rkey>) は出さない。
  const { heading, isName } = articleHeading({
    title,
    zetTitle: pageInfo[0]?.zetTitle ?? null,
    zetDate,
  });
  // zet の日付は zet.date (diary が決めた日)。本文から推さない。
  // druck の日付は druck.date (diary が決めた日)。
  const storedDate =
    pageInfo[0]?.date ?? zetDate ?? pageInfo[0]?.druckDate ?? null;

  // 関連記事。article と zet のページに出す (clip と druck には出さない)。
  let related: { title: string; image: string | null }[] = [];
  if (pageId !== null && (articleId !== null || isZet)) {
    const candidates = await db
      .select({ title: pages.title, image: pages.image })
      .from(pageSimilarities)
      .innerJoin(pages, eq(pages.id, pageSimilarities.relatedPageID))
      .where(
        and(
          eq(pageSimilarities.pageID, pageId),
          gte(pageSimilarities.score, SIMILARITY_MIN),
          eq(
            pageSimilarities.runID,
            sql`(SELECT id FROM similarity_run WHERE current = 1)`,
          ),
        ),
      )
      .orderBy(desc(pageSimilarities.adjusted))
      .limit(20);
    related = pickRandom(candidates, RELATED_COUNT);
  }

  // HTML 記事 (standard-html)。派生テキスト (.sb) と組み直し済み HTML の
  // どちらかが引けなければ、本文なしとして下の body === null 側へ落とす。
  const isHtml = bodyFormatOf(bodyKey) === "standard-html";
  if (isHtml) {
    const sb = await fetchBody(c.env.R2, bodyKey, title);
    const render = await fetchRenderedHtml(c.env.R2, bodyKey);
    if (sb !== null && render !== null && pageId !== null) {
      const copy = await db
        .select({ uri: copies.uri })
        .from(objects)
        .innerJoin(copies, eq(copies.objectID, objects.id))
        .where(
          and(
            eq(objects.pageID, pageId),
            eq(copies.protocol, DOCUMENT_COPY_PROTOCOL),
          ),
        )
        .limit(1);
      const built = buildHtmlArticleData({
        title,
        pageId,
        druckId,
        spoiler,
        date: storedDate,
        sbBody: sb,
        render,
        atUri: copy[0]?.uri ?? null,
        related,
      });
      config({
        title: `${built.heading} - I am Electrical machine`,
        description: built.description,
      });
      // +headersResponse は +data より前に評価されて data を見られない。
      // 評価済みの headersResponse (Headers) をここで書き換える。
      // dev は Vite の HMR が ws: を使うので付けない。
      if (!import.meta.env.DEV) applyHtmlArticleCsp(c.headersResponse, built);
      return built;
    }
  }

  const body = isHtml ? null : await fetchBody(c.env.R2, bodyKey, title);

  if (body === null) {
    // 記事が無い題でも、そこへリンクしているページはある。行き止まりに
    // しないため、被リンクを出す (clip のページにも出す。下の ok 側)。
    // similarity は使えない (page_similarity の行は article を持つページに
    // しか作られない。ここに来る題はそもそも page 行が無い)。
    // クエリは API (/api/backlinks) と共有する。「もっと見る」で続きを
    // 引くとき、SSR と同じ絞り込み・同じ並びでなければページが繰れない。
    const { backlinks, hasMore } = await fetchBacklinks(
      db,
      title,
      0,
      BACKLINK_INITIAL,
    );
    // 本当に何も無い題は 404。200 で「Page not found」を返していると、壊れた
    // URL を外形監視のステータスチェックが見逃す。
    if (backlinks.length === 0) throw render(404);

    config({
      title: `${heading} - I am Electrical machine`,
    });
    return {
      ok: false as const,
      title,
      heading,
      pageId,
      articleId,
      clipId,
      zetId,
      atUri,
      clipKind,
      blocks: [],
      embeds: {} as OEmbeds,
      motes: {} as Motes,
      xhtm: {} as XhtmParts,
      sizes: {} as MediaSizes,
      description: null,
      related: [],
      backlinks,
      hasMore,
    };
  }

  // clip と zet のページには被リンクを出す。clip は similarity の計算対象外で
  // related が空になり、下に何も出ないため。zet も記事ページの機能をそのまま
  // 出す。article のページには出さない。
  // SSR と「もっと見る」で同じ関数を通す理由は上の body === null 側と同じ。
  const { backlinks, hasMore } =
    clipId !== null || isZet
      ? await fetchBacklinks(db, title, 0, BACKLINK_INITIAL)
      : { backlinks: [], hasMore: false };

  const built = buildArticleBody(body);
  const filteredBlocks = built.blocks;
  // 埋め込みの HTML は SSR で取っておく。記事ページはエッジに載るので、
  // oEmbed を叩くのはキャッシュが切れたときだけ。
  // code:xhtm の部品も SSR で読む。読めないものはその部品だけ描かれない。
  const [embeds, motes, xhtm, sizes] = await Promise.all([
    fetchOEmbeds(collectOEmbedUrls(filteredBlocks)),
    fetchMotes(collectMoteUrls(filteredBlocks)),
    loadXhtmParts(c.env.MEDIA, filteredBlocks),
    fetchMediaSizes(db, collectImageUrls(filteredBlocks)),
  ]);
  // og:description は Bluesky / Threads のカードに出るので本文から作らない。
  const description = spoiler ? SPOILER_NOTICE : built.description;
  const fromDate =
    storedDate ??
    resolveArticleDate({
      body,
      title,
      bodyKey,
      created,
    });

  config({
    title: `${heading} - I am Electrical machine`,
    description,
  });

  return {
    ok: true as const,
    title,
    heading,
    isName,
    pageId,
    articleId,
    clipId,
    zetId,
    atUri,
    clipKind,
    blocks: filteredBlocks,
    embeds,
    motes,
    xhtm,
    sizes,
    spoiler,
    fromDate,
    description,
    related,
    backlinks,
    hasMore,
  };
};

export default data;
