import { jstDate } from "@jigsaw/db/article-date";
import { draftPath } from "@jigsaw/db/draft";
import { pagePath } from "@jigsaw/db/page-path";
import { AdventTagError, extractAdvent, type AdventTag } from "./advent";
import { buildSbBody } from "./body";
import { pageImage } from "./firstImage";
import { bestEffort, fail, message } from "./ingestResponse";
import { isClip, parseEntry } from "./mf2";
import { applyUpdate, type UpdateAction } from "./mf2update";
import { readPostStatus, stripPostStatus } from "./postStatus";
import { SITE_URL } from "./site";

// 下書き (draft 表) の create / update の手順だけを持つ。
// D1 / R2 / 配信への I/O は DraftDeps で受け取る (document.ts の DocumentDeps と同じ形)。
// 実装は draftStore.ts。

export type DraftRow = {
  id: number;
  key: string;
  title: string;
  bodyKey: string;
  mf2: string;
};

export type DraftPublishInput = {
  draftID: number;
  title: string;
  bodyKey: string;
  // 1 行目が題の .sb。page_link の抽出に使う。
  body: string;
  image: string | null;
  spoiler: boolean;
  // post-status を落とした payload の JSON
  mf2: string;
  // 公開した時刻 (ISO)
  created: string;
  // jstDate(created)
  date: string | null;
  // 本文の advent の印。本文 (body) からは取り除いてある。
  advent: AdventTag | null;
};

export type DraftDeps = {
  newKey: () => string;
  newBodyKey: () => string;
  now: () => string;
  putBody: (bodyKey: string, body: string) => Promise<void>;
  insert: (input: {
    key: string;
    title: string;
    bodyKey: string;
    spoiler: boolean;
    mf2: string;
    created: string;
  }) => Promise<void>;
  findByKey: (key: string) => Promise<DraftRow | null>;
  update: (input: {
    id: number;
    title: string;
    spoiler: boolean;
    mf2: string;
    updated: string;
  }) => Promise<void>;
  titleTaken: (title: string) => Promise<boolean>;
  // 作った pageID
  publish: (input: DraftPublishInput) => Promise<number>;
  putMd: (bodyKey: string, body: string) => Promise<void>;
  notify: (pageID: number) => Promise<void>;
};

export function draftURL(key: string): string {
  return `${SITE_URL}${draftPath(key)}`;
}

const CLIP_REJECTED = "a clip cannot be a draft";

// 本文から advent の印を取り出す。書き間違えた印は 400 (何も書く前に呼ぶ)。
function readAdvent<E extends { content: string }>(
  entry: E,
):
  | { ok: true; entry: E; advent: AdventTag | null }
  | { ok: false; res: Response } {
  try {
    const { content, advent } = extractAdvent(entry.content);
    return { ok: true, entry: { ...entry, content }, advent };
  } catch (e) {
    if (!(e instanceof AdventTagError)) throw e;
    return { ok: false, res: fail(400, e.message) };
  }
}

export async function createDraft(
  payload: unknown,
  deps: DraftDeps,
): Promise<Response> {
  let entry;
  try {
    entry = parseEntry(payload);
  } catch (e) {
    return fail(400, message(e));
  }
  // clip は下書きを持たない (公開の経路が article 専用のため)。
  if (isClip(entry.categories)) return fail(400, CLIP_REJECTED);

  // 下書きは advent に触らない。印の行は本文から消すだけ (mf2 には残す)。
  const read = readAdvent(entry);
  if (!read.ok) return read.res;
  entry = read.entry;

  const key = deps.newKey();
  const bodyKey = deps.newBodyKey();
  // 本文を先に書く。行が指す先を必ず存在させる (逆順だと本文の無い行ができる)。
  await deps.putBody(bodyKey, buildSbBody(entry.name, entry.content));
  await deps.insert({
    key,
    title: entry.name,
    bodyKey,
    spoiler: entry.spoiler,
    // post-status: ["draft"] ごと残す。公開時に落とす。
    mf2: JSON.stringify(payload),
    created: deps.now(),
  });

  return new Response(null, {
    status: 201,
    headers: { Location: draftURL(key) },
  });
}

export async function updateDraft(
  action: UpdateAction,
  key: string,
  deps: DraftDeps,
): Promise<Response> {
  const row = await deps.findByKey(key);
  // 公開済みの下書きは行ごと消えるので、無い理由は区別できない。
  if (!row) return fail(404, "draft not found: it may already be published");

  // 更新は保存してある mf2 を土台にする (.sb から properties は復元できない)。
  let base: { type?: unknown; properties?: unknown };
  try {
    base = JSON.parse(row.mf2);
  } catch {
    return fail(500, "stored mf2 is broken");
  }
  const props =
    base.properties && typeof base.properties === "object"
      ? (base.properties as Record<string, unknown>)
      : {};
  const nextProps = applyUpdate(props, action);

  // 読めない値は 400。
  let status;
  try {
    status = readPostStatus(nextProps);
  } catch (e) {
    return fail(400, message(e));
  }

  // 適用後がまだ記事として成立しているかを create と同じ関数で確かめる。
  const next = { ...base, type: ["h-entry"], properties: nextProps };
  let entry;
  try {
    entry = parseEntry(next);
  } catch (e) {
    return fail(400, `update would break the entry: ${message(e)}`);
  }
  if (isClip(entry.categories)) return fail(400, CLIP_REJECTED);

  // 印の行は本文から消す。保存する mf2 には残す (q=source で diary に返すため)。
  const read = readAdvent(entry);
  if (!read.ok) return read.res;
  entry = read.entry;

  const body = buildSbBody(entry.name, entry.content);

  if (status === "published") {
    // 公開すると題が /pages/<題> の URL になるので、ここで衝突を確かめる。
    // 確かめるまで何も書かない。
    if (await deps.titleTaken(entry.name)) {
      return fail(409, `title already in use: ${entry.name}`);
    }
    // 同じ update に題や本文の replace が入っていた場合に備えて書き直す。
    // 本文は D1 より先に書く。D1 が落ちると R2 だけが新しくなり、同じ update を
    // 送り直すまで保存済みの mf2 とずれる。
    await deps.putBody(row.bodyKey, body);
    const created = deps.now();
    // draft 行の削除は publish の batch の中。ここで update は呼ばない。
    const pageID = await deps.publish({
      draftID: row.id,
      title: entry.name,
      bodyKey: row.bodyKey,
      body,
      image: pageImage(entry),
      spoiler: entry.spoiler,
      mf2: JSON.stringify({ ...next, properties: stripPostStatus(nextProps) }),
      created,
      date: jstDate(created),
      advent: read.advent,
    });
    // 検索と配信は後から作り直せる。公開済みなのに 500 を返すと、
    // diary が押し直して 404 (draft はもう無い) になるので握る。
    await bestEffort("[draft] md", () => deps.putMd(row.bodyKey, body));
    // mp-silent は配信しない合図 (既存の update と同じ意味)。公開自体は通常どおり。
    if (!action.silent) {
      await bestEffort("[draft] notify", () => deps.notify(pageID));
    }
    return new Response(null, {
      status: 201,
      headers: { Location: `${SITE_URL}${pagePath(entry.name)}` },
    });
  }

  // 題は URL に入らない (鍵で引く) ので、改題の衝突確認は要らない。
  // 本文は D1 より先に書く。D1 が落ちると R2 だけが新しくなり、同じ update を
  // 送り直すまで保存済みの mf2 とずれる。
  await deps.putBody(row.bodyKey, body);
  await deps.update({
    id: row.id,
    title: entry.name,
    spoiler: entry.spoiler,
    mf2: JSON.stringify(next),
    updated: deps.now(),
  });

  return new Response(null, { status: 204 });
}
