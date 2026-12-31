import { drizzle } from "drizzle-orm/d1";
import { and, eq, ne } from "drizzle-orm";
import {
  advents,
  articles,
  clips,
  objects,
  pageLinks,
  pages,
} from "@jigsaw/db";
import {
  newSbBodyKey,
  r2KeyOf,
  bodyFormatOf,
  mdKeyOf,
} from "@jigsaw/db/body-key";
import { fetchBody } from "@jigsaw/db/fetch-body";
import {
  archiveClipProperties,
  sqliteTimestampToISO,
  type ArchiveClip,
} from "./archiveClip";
import { jstDate } from "@jigsaw/db/article-date";
import { isAuthorized } from "./auth";
import { parseEntry, isClip, clipKind } from "./mf2";
import { applyUpdate, parseUpdateAction } from "./mf2update";
import { buildSbBody } from "./body";
import { buildMdPut } from "./mdBody";
import { parseTargetURL } from "./target";
import { assertNotDraft, payloadPostStatus } from "./postStatus";
import { handleDraftCreate, handleDraftUpdate } from "./draftStore";
import { putMedia } from "@jigsaw/media";
import { recordMediaSize } from "@jigsaw/media/size";
import { articleImage, motePosterFromEnv } from "./motePoster";
import { uniqueTitle } from "./uniqueTitle";
import {
  AdventTagError,
  adventStatements,
  decideAdvent,
  extractAdvent,
  type AdventTag,
} from "./advent";
import { extractLinks } from "./links";
import { chunk } from "./rows";
import { purge } from "./purge";
import { isDocumentPayload } from "./documentRecord";
import { handleDocumentPost } from "./documentStore";
import { isZetPayload } from "./zetRecord";
import { handleZetPost } from "./zetStore";
import { SITE_URL, objectURI } from "./site";
import type { Env } from "./index";
import { pagePath } from "@jigsaw/db/page-path";

function articleURL(title: string): string {
  return `${SITE_URL}${pagePath(title)}`;
}

// purge に渡すのは site-relative なパス (web の parsePurgePaths が絶対 URL を弾く)。
function articlePath(title: string): string {
  return pagePath(title);
}

export interface CreateR2Put {
  bodyKey: string;
  r2Key: string;
  body: string;
  contentType: string;
}

// create が R2 に書く内容 (key / body / contentType) をここで組み立てる。
// 1行目に題、2行目以降に本文という不変条件は buildSbBody が作る。
// handleMicropubCreate がこの関数を経由せず entry.content を直接
// env.R2.put に渡すよう書き換えると、この不変条件が壊れて本文の1行目が
// 黙って消える (spec が最大のリスクと呼ぶ箇所)。この関数を通すことで
// その配線をユニットテストで固定できる。
export function buildCreateR2Put(
  name: string,
  content: string,
): CreateR2Put | null {
  const bodyKey = newSbBodyKey();
  const r2Key = r2KeyOf(bodyKey);
  if (!r2Key) return null;
  return {
    bodyKey,
    r2Key,
    body: buildSbBody(name, content),
    contentType: "text/plain; charset=utf-8",
  };
}

// 検索用の派生物を w-md に書く。原本の put の直後に呼ぶ。
async function putMd(env: Env, bodyKey: string, sbBody: string): Promise<void> {
  const md = buildMdPut(bodyKey, sbBody);
  if (!md) return;
  await env.MD.put(md.key, md.body, {
    httpMetadata: { contentType: md.contentType },
  });
}

// 変換で bodyKey が変わると、旧キーの md が w-md (AutoRAG の検索インデックス) に
// 残り続ける。page.bodyKey は新キーに切り替わっているので、旧キーのヒットは
// 検索結果の組み立て時 (web の search/+data.ts) に page が引けず落とされるが、
// 参照されないオブジェクトとして残り続けるのは無駄なので消す。
// 失敗しても update 自体は成功させる (本文も D1 も切り替わっている)。
async function deleteMd(env: Env, bodyKey: string): Promise<void> {
  const key = mdKeyOf(bodyKey);
  if (!key) return;
  try {
    await env.MD.delete(key);
  } catch (e) {
    console.error(`[md] delete failed key=${key} ${String(e)}`);
  }
}

// Scrapbox アーカイブ由来の clip だけを拾う。article は diary への取り込みの
// 対象外なので null (source / update は従来どおり 400 になる)。
async function loadArchiveClip(
  env: Env,
  target: { pageID: number; title: string; bodyKey: string },
): Promise<ArchiveClip | null> {
  if (bodyFormatOf(target.bodyKey) !== "scrapbox-archive") return null;
  // clip 行と article 行を両方持つ page は article 扱いにする (ap の
  // publish.ts が両方あるとき article を優先するのに合わせる)。
  // leftJoin + articles.id が null かどうかで判定する。
  const [row] = await drizzle(env.DB)
    .select({
      created: pages.created,
      kind: clips.kind,
      articleID: articles.id,
    })
    .from(pages)
    .innerJoin(clips, eq(clips.pageID, pages.id))
    .leftJoin(articles, eq(articles.pageID, pages.id))
    .where(eq(pages.id, target.pageID))
    .limit(1);
  if (!row || row.articleID !== null) return null;
  const text = await fetchBody(env.R2, target.bodyKey, target.title);
  if (text === null) return null;
  return {
    title: target.title,
    created: row.created,
    kind: row.kind,
    text,
  };
}

// POST /micropub は action で分岐する。action が無ければ create (spec 既定)。
export async function handleMicropubPost(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!isAuthorized(request.headers.get("Authorization"), env.MICROPUB_TOKEN)) {
    return new Response("unauthorized", { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json(
      { error: "invalid_request", error_description: "invalid json" },
      { status: 400 },
    );
  }

  const action = (payload as { action?: unknown } | null)?.action;

  if (action === undefined || action === "create") {
    // post-status は他の分岐より前に読む。読めない値を黙って公開に倒さない。
    let status;
    try {
      status = payloadPostStatus(payload);
    } catch (e) {
      return Response.json(
        {
          error: "invalid_request",
          error_description: e instanceof Error ? e.message : String(e),
        },
        { status: 400 },
      );
    }
    if (status === "draft") {
      if (isDocumentPayload(payload) || isZetPayload(payload)) {
        return Response.json(
          {
            error: "invalid_request",
            error_description: "only an article can be a draft",
          },
          { status: 400 },
        );
      }
      return handleDraftCreate(payload, env);
    }
    // zet と document は本文を持たず at-uri だけで来る。create / update は at-uri で
    // 決まる (action は見ない) ので、parseEntry (name / content 必須) より前に分ける。
    if (isDocumentPayload(payload)) return handleDocumentPost(payload, env);
    if (isZetPayload(payload)) return handleZetPost(payload, env);
    return handleMicropubCreate(payload, env);
  }
  if (action === "update") {
    return handleMicropubUpdate(payload, env);
  }
  // delete / undelete は未実装。黙って 200 を返すと消えたつもりにさせる。
  return Response.json(
    {
      error: "invalid_request",
      error_description: `unsupported action: ${String(action)}`,
    },
    { status: 400 },
  );
}

async function handleMicropubCreate(
  payload: unknown,
  env: Env,
): Promise<Response> {
  let entry;
  try {
    entry = parseEntry(payload);
  } catch (e) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: e instanceof Error ? e.message : String(e),
      },
      { status: 400 },
    );
  }

  // clip は「記事にはしないが残す」枠。article と排他にする。
  const clip = isClip(entry.categories);

  // advent の印は article だけが持つ。clip の本文は触らない。
  // 印の行は本文から消し、以後の R2・w-md・page_link・画像はその本文で作る。
  // object に残す mf2 は payload のまま (q=source で diary の原文を返すため)。
  // 書き間違えた印は R2 / D1 に触る前に 400。
  let advent: AdventTag | null = null;
  if (!clip) {
    try {
      const extracted = extractAdvent(entry.content);
      entry = { ...entry, content: extracted.content };
      advent = extracted.advent;
    } catch (e) {
      if (!(e instanceof AdventTagError)) throw e;
      return Response.json(
        { error: "invalid_request", error_description: e.message },
        { status: 400 },
      );
    }
  }

  const created = entry.published || new Date().toISOString();
  const db = drizzle(env.DB);

  // 題が既に使われていたら suffix を付ける。page.title は
  // /pages/<title> の実キーなので、重複させると片方が引けなくなる。
  // R2 に書く本文の 1 行目もこの題なので、put より先に決める。
  const title = await uniqueTitle(db, entry.name);

  // 一覧のサムネと OG 画像。photo > 本文の先頭画像 > 最初の mote の poster。
  const image = await articleImage(entry, null, motePosterFromEnv(env));

  // 本文を先に R2 へ書く。page 行が指す先を必ず存在させる (spec §6)。
  // 逆順だと「本文が引けない page」が生まれる。
  // R2 だけ書けて D1 が失敗した場合は、参照されない孤児オブジェクトが残るだけ。
  const put = buildCreateR2Put(title, entry.content);
  if (!put) {
    return Response.json({ error: "server_error" }, { status: 500 });
  }
  await env.R2.put(put.r2Key, put.body, {
    httpMetadata: { contentType: put.contentType },
  });

  // 検索用の派生物。create は必ず article か clip になる (下の batch を見よ)
  // ので、対象かどうかの分岐は要らない。原本と同じ本文から作る。
  await putMd(env, put.bodyKey, put.body);

  // page.id を採番してから article / clip / object に使うため、
  // page の INSERT だけ先に実行する。
  const [page] = await db
    .insert(pages)
    .values({
      title,
      bodyKey: put.bodyKey,
      created,
      updated: created,
      // 一覧のサムネと OG 画像。photo が無ければ本文の先頭画像を使う。
      // ネタバレでも画像は伏せない (伏せるのは本文)。
      image,
      spoiler: entry.spoiler,
    })
    .returning({ id: pages.id });

  if (!page) {
    return Response.json({ error: "server_error" }, { status: 500 });
  }

  // 被リンク索引。put.body は 1 行目が題の本文そのものなので、R2 に書いたのと
  // 同じテキストから引く。本文と索引を同じ batch で入れて、ずれを作らない。
  const linkRows = extractLinks(put.body).map((toTitle) => ({
    fromPageID: page.id,
    toTitle,
  }));

  // env.DB.batch (生 SQL) と db.batch (query builder) は混ぜられないので、
  // clip / article の分岐も含めて drizzle で組み立てる。
  const insertKind = clip
    ? db.insert(clips).values({
        pageID: page.id,
        created,
        kind: clipKind(entry.categories),
      })
    : db.insert(articles).values({
        pageID: page.id,
        created,
        // 周年日記 (/on-this-day/MMDD) はこの日付で記事を引く。micropub 由来は
        // created が投稿時刻そのものなので、本文を読まずに JST の暦日で決まる。
        date: jstDate(created),
      });
  const insertObject = db.insert(objects).values({
    id: objectURI(page.id),
    pageID: page.id,
    sourceProtocol: "web",
    mf2: JSON.stringify(payload),
    deleted: false,
    created,
    updated: created,
  });

  // D1 は 1 statement あたりのバインド数に上限 (約 100) がある。pageLinks は
  // 1 行 2 パラメータなので、index.ts の similarity 投入と同じ理由で 16 行
  // (16 × 2 列 = 32 パラメータ) ずつの文に刻み、同じ batch に複数文として積む。
  // batch は 1 回の D1 呼び出しかつトランザクションなので、刻んでも
  // insertKind / insertObject との原子性は保てる。
  const linkInserts = chunk(linkRows, 16).map((group) =>
    db.insert(pageLinks).values(group),
  );
  // 新しい page なので前の印も今の行も無い。印があれば枠を取る。
  const adventWrites = advent
    ? adventStatements(db, page.id, advent, decideAdvent(advent, null, null))
    : [];
  await db.batch([insertKind, insertObject, ...linkInserts, ...adventWrites]);

  // 公開したので ActivityPub のフォロワーへ配送する。
  // 失敗しても投入自体は成功させる (配送は後から再実行できる)。
  // Service Binding の fetch はホスト名を見ない。パスだけが ap に届く。
  try {
    await env.AP.fetch("https://ap.internal/internal/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pageID: page.id, kind: "create" }),
    });
  } catch (e) {
    console.error(`[publish] failed pageID=${page.id} ${String(e)}`);
  }

  return new Response(null, {
    status: 201,
    headers: { Location: articleURL(title) },
  });
}

// 記事の URL から page を引く。/pages/<title> は題での検索になるので、
// 同題が 2 件以上あるときは黙って片方を書き換えず弾く。
async function resolveTarget(
  env: Env,
  url: string,
): Promise<
  | {
      ok: true;
      pageID: number;
      title: string;
      bodyKey: string;
      updated: string;
      image: string | null;
    }
  | { ok: false; status: number; description: string }
> {
  let target;
  try {
    target = parseTargetURL(url, SITE_URL);
  } catch (e) {
    return {
      ok: false,
      status: 400,
      description: e instanceof Error ? e.message : String(e),
    };
  }

  // draft の URL は題検索の枝に落とさない。ここでは扱わない。
  if (target.kind === "draft") {
    return {
      ok: false,
      status: 400,
      description: `draft url is not supported here: ${url}`,
    };
  }

  const db = drizzle(env.DB);
  const columns = {
    id: pages.id,
    title: pages.title,
    bodyKey: pages.bodyKey,
    // mp-silent の update で据え置く元の値 ($onUpdate を止めるには
    // 明示で渡すしかない)。
    updated: pages.updated,
    image: pages.image,
  };
  // 同題が 2 件以上あるかを知りたいので limit は 2。
  const results =
    target.kind === "page"
      ? await db
          .select(columns)
          .from(pages)
          .where(eq(pages.id, target.pageID))
          .limit(2)
      : target.kind === "article"
        ? await db
            .select(columns)
            .from(pages)
            .innerJoin(articles, eq(articles.pageID, pages.id))
            .where(eq(articles.id, target.articleID))
            .limit(2)
        : await db
            .select(columns)
            .from(pages)
            .where(eq(pages.title, target.title))
            .limit(2);

  if (results.length === 0) {
    return { ok: false, status: 404, description: `not found: ${url}` };
  }
  if (results.length > 1) {
    return {
      ok: false,
      status: 400,
      description: `url matches more than one page: ${url}`,
    };
  }

  const row = results[0]!;
  return {
    ok: true,
    pageID: row.id,
    title: row.title,
    bodyKey: row.bodyKey,
    updated: row.updated,
    image: row.image,
  };
}

async function handleMicropubUpdate(
  payload: unknown,
  env: Env,
): Promise<Response> {
  let action;
  try {
    action = parseUpdateAction(payload);
  } catch (e) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: e instanceof Error ? e.message : String(e),
      },
      { status: 400 },
    );
  }

  // 下書きへの update は draft 表を更新する。URL が読めない場合はここで
  // 握って、既存の resolveTarget に同じエラー応答を作らせる。
  try {
    const draftTarget = parseTargetURL(action.url, SITE_URL);
    if (draftTarget.kind === "draft") {
      return handleDraftUpdate(action, draftTarget.key, env);
    }
  } catch {
    // resolveTarget に任せる
  }

  const target = await resolveTarget(env, action.url);
  if (!target.ok) {
    return Response.json(
      { error: "invalid_request", error_description: target.description },
      { status: target.status },
    );
  }

  // 更新は保存してある mf2 を土台にする。R2 の .sb (Scrapbox 記法の生テキスト)
  // から properties は復元できない。
  const [stored] = await drizzle(env.DB)
    .select({ mf2: objects.mf2 })
    .from(objects)
    .where(
      and(eq(objects.pageID, target.pageID), eq(objects.sourceProtocol, "web")),
    )
    .limit(1);

  // Scrapbox アーカイブの clip は mf2 を持たない。.json から土台を組み、
  // この update で Micropub 形式 (.sb + object 行) に変換する。
  let archive: ArchiveClip | null = null;
  let base: { type?: unknown; properties?: unknown };
  if (stored?.mf2) {
    try {
      base = JSON.parse(stored.mf2);
    } catch {
      return Response.json({ error: "server_error" }, { status: 500 });
    }
  } else {
    // fetchBody (壊れた JSON / lines 欠落) や sqliteTimestampToISO (読めない
    // page.created) はここで throw しうる。個別の分岐を持たず、まとめて
    // server_error にする (呼び出し元に JSON のエラー body を返すため。
    // 何もしないと index.ts に catch が無く素の 500 になる)。
    try {
      archive = await loadArchiveClip(env, target);
      if (!archive) {
        return Response.json(
          {
            error: "invalid_request",
            error_description: `page has no micropub source: ${action.url}`,
          },
          { status: 400 },
        );
      }
      base = { type: ["h-entry"], properties: archiveClipProperties(archive) };
    } catch (e) {
      console.error(
        `[archiveClip] load failed pageID=${target.pageID} ${String(e)}`,
      );
      return Response.json({ error: "server_error" }, { status: 500 });
    }
  }

  const props =
    base.properties && typeof base.properties === "object"
      ? (base.properties as Record<string, unknown>)
      : {};

  const nextPayload = {
    ...base,
    type: ["h-entry"],
    properties: applyUpdate(props, action),
  };

  // 公開済みのページを下書きに戻す経路は無い。R2 / D1 に触る前に弾く。
  try {
    assertNotDraft(nextPayload.properties);
  } catch (e) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: e instanceof Error ? e.message : String(e),
      },
      { status: 400 },
    );
  }

  // 適用後がまだ記事として成立しているかを create と同じ関数で確かめる。
  // 題や本文を消す update をここで弾く。
  let entry;
  try {
    entry = parseEntry(nextPayload);
  } catch (e) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: `update would break the entry: ${
          e instanceof Error ? e.message : String(e)
        }`,
      },
      { status: 400 },
    );
  }

  // Micropub で作られていないページ (Scrapbox アーカイブ) を書き換えない。
  // .json のキーに Scrapbox 記法の生テキストを書き込むと本文が壊れる。
  if (!archive && bodyFormatOf(target.bodyKey) !== "micropub-sb") {
    return Response.json(
      {
        error: "invalid_request",
        error_description: `page was not created via micropub: ${target.title}`,
      },
      { status: 400 },
    );
  }

  const db = drizzle(env.DB);

  // clip の kind は diary が正なので、update でも運ばれてきた値に合わせる。
  // 所属 (clip か article か) は create 時のまま触らない。update で移せる
  // ようにすると /a/:id や /c/:id の permalink が指す先が変わる。
  // advent の印を読むかどうかもこれで決まるので、R2 に書く前に引く。
  const [clipRow] = await db
    .select({ id: clips.id })
    .from(clips)
    .where(eq(clips.pageID, target.pageID))
    .limit(1);

  // advent の印は article だけが持つ。印の行は本文から消し、以後の R2・
  // w-md・page_link・画像はその本文で作る。object に残す mf2 は印を含んだまま。
  // 書き間違えた印は R2 / D1 に触る前に 400。
  let adventWrites: ReturnType<typeof adventStatements> = [];
  if (!clipRow) {
    let next: AdventTag | null;
    try {
      const extracted = extractAdvent(entry.content);
      entry = { ...entry, content: extracted.content };
      next = extracted.advent;
    } catch (e) {
      if (!(e instanceof AdventTagError)) throw e;
      return Response.json(
        { error: "invalid_request", error_description: e.message },
        { status: 400 },
      );
    }
    // 前回の印は保存済みの mf2 の本文から読む。読めない印は無かったことにする。
    const baseContent = (props["content"] as unknown[] | undefined)?.[0];
    let prev: AdventTag | null = null;
    if (typeof baseContent === "string") {
      try {
        prev = extractAdvent(baseContent).advent;
      } catch (e) {
        if (!(e instanceof AdventTagError)) throw e;
      }
    }
    const [current] = await db
      .select({ year: advents.year, day: advents.day })
      .from(advents)
      .where(eq(advents.pageID, target.pageID))
      .limit(1);
    adventWrites = adventStatements(
      db,
      target.pageID,
      next,
      decideAdvent(next, prev, current ?? null),
    );
  }

  // 改題先の題が既に他の page に使われていないかを、R2 に書く前に確認する。
  // page.title は UNIQUE INDEX なので、ここで弾かずに UPDATE まで進むと
  // R2 の本文だけ新しい題で上書きされた後に SQLite が違反を投げ、
  // R2 と D1 の題がずれたまま 500 を返すことになる (create の uniqueTitle と
  // 違い、update はユーザが明示した題なので黙って suffix を付けず失敗させる)。
  // 同じ題への no-op な更新は「対象 page 自身」を除くことで衝突扱いにしない。
  const [collision] = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.title, entry.name), ne(pages.id, target.pageID)))
    .limit(1);
  if (collision) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: `title already in use: ${entry.name}`,
      },
      { status: 409 },
    );
  }

  // 変換するときは新しい sb- キーに書く。旧 .json は戻すときの原本として残す。
  const bodyKey = archive ? newSbBodyKey() : target.bodyKey;
  const r2Key = r2KeyOf(bodyKey);
  if (!r2Key) {
    return Response.json({ error: "server_error" }, { status: 500 });
  }

  // 通常の update は同じキーに上書きする。読み側は R2 を直読みするので即座に
  // 入れ替わる。アーカイブの変換では上で振った新しい sb- キーに書く (旧
  // .json は消さず戻すときの原本として残す。旧 md は batch 成功後に
  // deleteMd で消す)。
  // 1行目の題はマージ後の name で書き直す (改題に追随する)。
  // 画像があればそれが勝つ。mote が調べられなかったときは今の image を残す。
  const image = await articleImage(entry, target.image, motePosterFromEnv(env));
  const body = buildSbBody(entry.name, entry.content);
  await env.R2.put(r2Key, body, {
    httpMetadata: { contentType: "text/plain; charset=utf-8" },
  });

  // 派生物も (通常は同じキー、変換時は新しいキーに) 書く。題も本文も
  // 差し替わるので作り直す。
  await putMd(env, bodyKey, body);

  // 被リンク索引は差分を取らず全消し + 入れ直しにする。1 ページのリンク数は
  // 差分計算に見合う量ではない。
  const linkRows = extractLinks(body).map((toTitle) => ({
    fromPageID: target.pageID,
    toTitle,
  }));

  const now = new Date().toISOString();

  // updated を明示で渡しているので $onUpdate は発火しない (明示値が勝つ)。
  // mp-silent の update は「本文の作り直し」であって更新ではないので、元の値を
  // そのまま入れ直して据え置く (省くと $onUpdate が現在時刻で埋めてしまう)。
  // create 同様、生 SQL ではなく drizzle の db.batch で組み立てる。
  const updatePage = db
    .update(pages)
    // 本文が差し替わればサムネの元も変わる。create と同じ規則で引き直す。
    // 変換時は bodyKey が新しい sb- キーになる。変換しない update では同じ値。
    .set({
      title: entry.name,
      image,
      spoiler: entry.spoiler,
      updated: action.silent ? target.updated : now,
      bodyKey,
    })
    .where(eq(pages.id, target.pageID));
  // アーカイブのページには object 行が無いので、変換時は INSERT する。
  // UPDATE のままだと 0 行更新で mf2 が保存されず、次の update も 400 になる。
  const writeObject = archive
    ? [
        db.insert(objects).values({
          id: objectURI(target.pageID),
          pageID: target.pageID,
          sourceProtocol: "web",
          mf2: JSON.stringify(nextPayload),
          deleted: false,
          created: sqliteTimestampToISO(archive.created),
          updated: now,
        }),
      ]
    : [
        db
          .update(objects)
          .set({ mf2: JSON.stringify(nextPayload), updated: now })
          .where(eq(objects.id, objectURI(target.pageID))),
      ];
  const clearLinks = db
    .delete(pageLinks)
    .where(eq(pageLinks.fromPageID, target.pageID));

  // clip でなければ空配列。db.batch は先頭が埋まっていればいいので spread で足りる。
  const updateClipKind = clipRow
    ? [
        db
          .update(clips)
          .set({ kind: clipKind(entry.categories) })
          .where(eq(clips.id, clipRow.id)),
      ]
    : [];

  // create と同じ理由で 16 行ずつに刻んで同じ batch に複数文として積む。
  const linkInserts = chunk(linkRows, 16).map((group) =>
    db.insert(pageLinks).values(group),
  );
  await db.batch([
    updatePage,
    ...writeObject,
    clearLinks,
    ...updateClipKind,
    ...linkInserts,
    ...adventWrites,
  ]);

  if (archive) await deleteMd(env, target.bodyKey);

  const renamed = entry.name !== target.title;

  // 配送は後から再実行できる。失敗しても更新自体は成功させる。
  // mp-silent なら飛ばす。既存記事の本文を機械的に作り直す backfill で、
  // 1 件ごとに Update がフォロワーへ飛ぶのを止めるため。publish は本文中の
  // 外部リンクへの Webmention 再送も持っているので、それもまとめて止まる
  // (Bluesky / Threads は publish 側が kind === "create" でしか送らないので、
  // update ではもともと飛ばない)。
  if (!action.silent) {
    try {
      await env.AP.fetch("https://ap.internal/internal/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageID: target.pageID, kind: "update" }),
      });
    } catch (e) {
      console.error(`[publish] failed pageID=${target.pageID} ${String(e)}`);
    }
  }

  // 一覧 (/) は題を出すので、改題でなくても載せ替えが要る。
  const paths = ["/", `/p/${target.pageID}`, articlePath(entry.name)];
  if (renamed) {
    // 旧 URL は DB から引けなくなるが、キャッシュに残った本文は出続ける。
    paths.push(articlePath(target.title));
  }
  const [article] = await drizzle(env.DB)
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.pageID, target.pageID))
    .limit(1);
  if (article) paths.push(`/a/${article.id}`);

  await purge(env, paths);

  // 題が URL を決めるので、改題は URL の変更になる。
  // spec は URL が変わったら 201 と Location を返せと言っている。
  if (renamed) {
    return new Response(null, {
      status: 201,
      headers: { Location: articleURL(entry.name) },
    });
  }
  return new Response(null, { status: 204 });
}

// update するクライアントは、まず現在の値を引いてから差分を作る。
// GET /micropub?q=source&url=...&properties[]=name&properties[]=content
export async function handleMicropubSource(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!isAuthorized(request.headers.get("Authorization"), env.MICROPUB_TOKEN)) {
    return new Response("unauthorized", { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const url = params.get("url");
  if (!url) {
    return Response.json(
      { error: "invalid_request", error_description: "url is required" },
      { status: 400 },
    );
  }

  const target = await resolveTarget(env, url);
  if (!target.ok) {
    return Response.json(
      { error: "invalid_request", error_description: target.description },
      { status: target.status },
    );
  }

  const [stored] = await drizzle(env.DB)
    .select({ mf2: objects.mf2 })
    .from(objects)
    .where(
      and(eq(objects.pageID, target.pageID), eq(objects.sourceProtocol, "web")),
    )
    .limit(1);

  let props: Record<string, unknown>;
  if (stored?.mf2) {
    let base: { properties?: unknown };
    try {
      base = JSON.parse(stored.mf2);
    } catch {
      return Response.json({ error: "server_error" }, { status: 500 });
    }
    props =
      base.properties && typeof base.properties === "object"
        ? (base.properties as Record<string, unknown>)
        : {};
  } else {
    // Scrapbox アーカイブの clip は mf2 を持たない。R2 の .json から組んで返す
    // (diary の取り込み画面が下書きを作るのに使う)。
    // fetchBody / sqliteTimestampToISO の throw をまとめて server_error にする
    // (handleMicropubUpdate と同じ理由。index.ts に catch が無く素の 500 になる)。
    try {
      const archive = await loadArchiveClip(env, target);
      if (!archive) {
        return Response.json(
          {
            error: "invalid_request",
            error_description: `page has no micropub source: ${url}`,
          },
          { status: 400 },
        );
      }
      props = archiveClipProperties(archive);
    } catch (e) {
      console.error(
        `[archiveClip] load failed pageID=${target.pageID} ${String(e)}`,
      );
      return Response.json({ error: "server_error" }, { status: 500 });
    }
  }

  // properties[] の指定があればその分だけ返す。無ければ全部返す。
  const wanted = params
    .getAll("properties[]")
    .concat(params.getAll("properties"));
  if (wanted.length === 0) {
    return Response.json({ type: ["h-entry"], properties: props });
  }

  const picked: Record<string, unknown> = {};
  for (const key of wanted) {
    if (key in props) picked[key] = props[key];
  }
  return Response.json({ properties: picked });
}

export async function handleMicropubConfig(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!isAuthorized(request.headers.get("Authorization"), env.MICROPUB_TOKEN)) {
    return new Response("unauthorized", { status: 401 });
  }
  return Response.json({
    "media-endpoint": `${new URL(request.url).origin}/micropub/media`,
  });
}

export async function handleMicropubMedia(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!isAuthorized(request.headers.get("Authorization"), env.MICROPUB_TOKEN)) {
    return new Response("unauthorized", { status: 401 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json(
      {
        error: "invalid_request",
        error_description: "multipart/form-data required",
      },
      { status: 400 },
    );
  }

  // workers-types の FormData.get は string | null と宣言されているが、
  // 実行時にファイルパートは File が返る。型定義が実体に追いついていないだけなので、
  // ここで実体に合わせて広げ直し、instanceof で本当に File かを確かめる。
  const file = form.get("file") as unknown as File | string | null;
  if (!(file instanceof File)) {
    return Response.json(
      { error: "invalid_request", error_description: "file part is required" },
      { status: 400 },
    );
  }

  const bytes = await file.arrayBuffer();
  // media endpoint だけが部品の JSON (xhtm) を受ける。
  // "application/json;charset=utf-8" のようにパラメータが付いて届く
  // (Bun の Blob は付ける)。型の本体 (essence) だけで判定して置く。
  const type = file.type.split(";")[0]!.trim().toLowerCase();
  const key = await putMedia(env.MEDIA, bytes, type, { allowJson: true });
  if (key === null) {
    return Response.json(
      {
        error: "invalid_request",
        error_description: `unsupported content type: ${type}`,
      },
      { status: 400 },
    );
  }

  // 直後の publish で描かれる HTML に寸法が載るよう、応答より前に書く。
  await recordMediaSize(env, key, bytes);

  return new Response(null, {
    status: 201,
    headers: { Location: `${env.MEDIA_BASE_URL}/${key}` },
  });
}
