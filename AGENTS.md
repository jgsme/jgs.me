# Project jgs.me

このファイルは、このリポジトリで作業するエージェント共通の指示とプロジェクト情報をまとめる。package 固有の指示は各 `packages/*/AGENTS.md` を参照する。

## Project Overview

`jgs.me` は記事・clip・zet を管理・公開する個人サイト。Scrapbox 同期は 2026 年 8 月に廃止され、export archive は凍結済み。新規ページは Micropub (`packages/ingest`) 経由で取り込む。

pnpm workspaces のモノレポで、Cloudflare Workers / D1 / R2 を使用する。Web は Vike + React + Hono、スタイルは Tailwind CSS (design token は npm の [`laque`](https://github.com/jgsme/laque))、DB は Drizzle ORM、テストは Vitest。

## Commands

pnpm と Cloudflare Wrangler を使用する。必要な bindings と環境変数は `README.md` と各 package の `wrangler.jsonc` を確認する。

```bash
# Setup & Development
pnpm install
pnpm dev                       # web の Vite dev server
pnpm dev:og                     # OG Worker
pnpm dev:home                   # home Worker
pnpm dev:ingest                 # Micropub Worker

# Build & Preview
pnpm build                     # web の production build
pnpm --filter web preview      # wrangler dev

# Test & Format & Lint
pnpm --filter web test          # Vitest
pnpm --filter web test --run    # 単発実行
pnpm format                    # commit 前に実行
pnpm format:check
pnpm lint:tokens               # design token から外れた書き方を検出

# Database
pnpm --filter @jigsaw/db gen    # drizzle-kit generate

# CLI Tools
pnpm undo <url|id> [<url|id>...] # 登録を取り消す（article/clip/excluded_page/druck と w-md から削除）
pnpm kind <url|id> <kind>       # clip.kind を変更 (link/quote/photo/video)
pnpm kind --csv <path>         # CSV から一括変更
pnpm md-backfill               # 検索インデックス用の md (w-md) を既存ページぶん埋める
pnpm zet-rehost                # 取り込み済み zet の画像を PDS の blob から w-media に写す
pnpm media-size                # w-media の画像の寸法を media_size に埋める
pnpm clip-margin [--dry-run|--delete] # clip を Margin の at.margin.note として PDS に書き、clips コレクションに入れる。--delete は消す
pnpm standard-publication      # standard.site の publication record (w.jgs.me) を PDS に書く。冪等
```

## Architecture

### Packages

| Package           | Description                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `packages/db`     | 共有 Drizzle スキーマ（`@jigsaw/db` としてインポート）                                                             |
| `packages/web`    | メインの Web UI / API（Vike + React + Hono、Cloudflare Workers / Universal Deploy）                                |
| `packages/og`     | OG 画像生成 Worker（Satori + Resvg）                                                                               |
| `packages/home`   | ホームページ用 Worker                                                                                              |
| `packages/cli`    | undo、kind、md-backfill、zet-rehost、media-size などの CLI                                                         |
| `packages/ingest` | Micropub 経由の取り込み、D1 migration の実行元。news 用の crawl と clef の中継は 2026-11-09 に別の Worker に移した |

### Web App (packages/web)

Vike の Universal Deploy (`@vikejs/hono`) と `@cloudflare/vite-plugin` を使用する。Cloudflare Workers 向けのビルド成果物 `dist/w` が実デプロイ単位。

`+server.ts` が Hono サーバーエントリポイント。`@vikejs/hono` の `vike()` で Vike と統合し、`export default { fetch: app.fetch } satisfies Server` で公開する。

### Database

Cloudflare D1 (SQLite) + Drizzle ORM。スキーマは `packages/db/src/schema.ts`、migration は `packages/db/drizzle/`。D1 binding は `DB`（`wrangler.jsonc` で定義）。

#### migration の当て方

**merge しても本番には当たらない。手で打つ。** CI (`.github/workflows/ci.yml`) は format・lint・OG テストを実行するが、D1 migration は実行しない。Workers Builds は Worker を deploy するだけで D1 は触らない。

```bash
cd packages/ingest
npx wrangler d1 migrations list w --remote   # 未適用を確認
npx wrangler d1 migrations apply w --remote  # 適用
```

1. `packages/ingest` から打つ。`migrations_dir: "../db/drizzle"` がここの `wrangler.jsonc` にあるため。`packages/web` から打っても未適用が見つからない。
2. `--remote` を付けないとローカルの SQLite に当たる。ローカル DB は実行元と persist 設定に依存するため、ingest で当てたものを web が共有するとは限らない。
3. **stdin をパイプにしない。** `yes | wrangler ...` は `The given account is not valid or is not authorized to access this service [code: 7403]` で落ちる。非対話でもそのまま打てば「fallback value: yes」で進む。
4. 適用前に `migrations list w --remote` で未適用を確認する。

通常は schema を変える PR を merge → migration を当てる → データを入れる。カラム追加 (`ADD COLUMN ... DEFAULT`) は既存コードが読まないので、deploy より先に当ててよい。

**読む側のコードと同じ PR で表を足すときは、merge より前に当てる。** merge で Workers Builds が deploy し、新しいコードが無い表を引いて落ちる（zet 表の追加がこれ）。branch の worktree の `packages/ingest` から上記の apply を打てば、その branch の migration が当たる。

### Pages (Vike)

`packages/web/pages/` のファイルベースルーティング。

1. `+Page.tsx` — ページコンポーネント
2. `+data.ts` — サーバーサイドデータフェッチ
3. `+config.ts` — ページ設定
4. `+route.ts` — カスタムルート定義
5. `pages/Layout.tsx` — レイアウト

### Page Structure

以下のパスは `packages/web/` 基準。

1. `pages/index/` — 記事一覧（ページネーション `?p=N`）。
2. `pages/article/@title/` — 記事詳細（`/pages/@title`）。R2 から本文を取得し、`@progfay/scrapbox-parser` でパースする。本文は Scrapbox archive の `<scrapbox-id>.json` または Micropub (diary) の `<sb-uuid>.sb`。どちらも 1 行目が題。同期廃止で `.json` は増えないが、Micropub 経由でページ自体は増える。
   本文の `[[画像URL]]` (`strongImage`) は写真 clip と同じ `photo-bleed` で本文幅の外 (90vw、原寸まで) に広げる。
   本文の画像は `components/BodyImage.tsx` が描く。`+data` が `media_size` 表から引いた寸法 (`server/mediaSize.ts` の `fetchMediaSizes`。key は本文に書かれた URL) を `MediaSizesContext` で配り、`width` / `height` を付けて読み込み前から場所を取る。表示は原寸と入れ物の幅の小さいほう。読み込みに失敗しても枠は残す (畳むと下の文が動く)。届くまでは `image-shimmer` (`pages/index.css`) を敷き、load / error / mount 時に `complete` のどれかで外す (残すと透過 PNG で透けて見える)。`prefers-reduced-motion: reduce` では動かさない。draft のプレビューも同じ。寸法が無い画像 (外部の URL、記録の無いもの、表が引けなかったとき) は `width` / `height` もシマーも付けずに描き、読み込みで下の文が動く。原寸が srcset の候補より小さいと、`w` の指定のせいで原寸より小さく出ることもある。なので出す前に `pnpm media-size` を流す (「画像の寸法」の出す順)。
   本文の強調 (`[* ]`〜`[********** ]`) は 10 段階で、段ごとの class は `components/deco.ts` の表が持つ。md (768px) を境に `text-deco-N-mobile` と `md:text-deco-N` が切り替わる。md 以上で、インデントの無い行が 7〜10 段目の強調 1 個だけでできている (埋め込みを含まない) ときは、`deco-bleed` で本文幅の外へ広げて中央に揃える (`isDecoBleedLine`)。前後に文が付く行は文の途中で幅が変わるので広げない。インデントのある行は画面の中央に揃えるとインデントの位置が失われるので広げない。引用の行は強調 1 個だけの行ではなく quote node なので広げない。埋め込みや画像を含む強調は、それらが自分で幅を持つので広げない (画像を広げるのは `[[画像URL]]`)。値の正は laque で、UI の文字サイズ (`text-2xs`〜`text-6xl`) とは別の体系。`text-deco-*` の class の文字列は `deco.ts` (とその test) だけに書き、ほかの component は `decoClassName` で受け取る。それ以外の場所に書くと `pnpm lint:tokens` が落ちる。
   HTML 記事は druck として入る（`article` には入らない）。トップの article 一覧・周年日記・検索・suggest・関連記事には出ず、`/rss.xml` には article と混ぜる。HTML 記事 (`html-` 始まりの bodyKey) は `html-<uuid>.render.json` (ingest が組み直したもの) をページの中の `.jgs-html-article` に描く。iframe は使わず、CSS は scope 済み。CSP はこのページにだけ付き、`+data` が `pageContext.headersResponse` に積む (vike は `+headersResponse` を `+data` より先に解決するので、`+headersResponse` では書けない)。HTML article への出入りはページを丸ごと読み込む (`+onPageTransitionStart`)。
   通常の article の本文の `code:xhtm` (diary の部品) は中身が `{"key":"<sha256>.json"}` 1 行で、部品の JSON (`{ styles, libs, body, scripts }`) は w-media (ingest の media endpoint が書く。web は binding `MEDIA` で読むだけ) にある。`+data` が SSR で読み (`xhtmParts.ts`)、読めない・壊れたものはその部品だけ描かない。`styles` と `body` は `div.xhtm-host` に innerHTML で描き、`scripts` は effect で `new Function("root", code)(root)` として呼んで戻り値の関数を cleanup で呼ぶ (`components/xhtmPart.ts` の `runXhtmPart`。`libs` はページ内で src ごとに 1 回だけ読む)。なのでクライアント遷移で出入りしても読み込み直さない。script は w.jgs.me の origin で CSP 無しで動く (通常の article に CSP は無い。druck の CSP は `frame-src 'none'` で同じ記事の YouTube 埋め込みを壊すので掛けない)。
   本文の mote の URL (`https://mote.jgs.me/u/<actor>/<rkey>`、短い動画のサービス) は `<video>` に描く。判定は `@jigsaw/db/mote` の `parseMoteUrl` で、web (描画) と ingest (サムネ) が同じ規則を使う。URL は `https://mote.jgs.me/u/<actor>/<rkey>` に正規化して map の key と JSON の引き先にするので、userinfo と明示 port (`:443` 以外) の付いた URL は弾く (通すと、書いた URL と別の場所の mote を描くことになる)。actor は decode した後に `^[A-Za-z0-9.:_-]+$` だけ通す (`?` `#` 空白が残ると正規化した URL が曖昧になる)。DID 自体に `%` を含む port 付きの `did:web` (`did:web:host%3A8080`) もこの規則で弾かれ、普通のリンクのまま出る。装飾・番号付きの行の中の mote も埋め込みになり、その行は `p` でなく `div` で包む (`p` の中に `div` を置くとブラウザが `p` を閉じて DOM が SSR の出力とずれる。YouTube / oEmbed も同じ)。表のセルの mote は埋め込まない (parser がセルの中をリンクにしない)。JSON (`/v1/videos/<actor>/<rkey>`) は `+data` が SSR で引き (`server/mote.ts` の `fetchMotes`、timeout 2 秒、1 ページ 10 本まで)、`MotesContext` で配る。draft のプレビュー (`pages/draft/@key/`) も同じく引いて渡す。JSON は第三者の内容なので使う項目だけ写し、url は origin が `mote.jgs.me` で userinfo の無いものだけ通す (`isMoteUrl`。`URL.origin` は userinfo を落として比べるので origin だけでは弾けない)。形が違う・取れない・10 本を超えた分は普通のリンクで出す。`<video>` が読み込みに失敗したときもリンクに落とす (hydration より前に失敗していたら `el.error` を見て落とす)。枠は `aspectRatio` から SSR の時点で確定し (レイアウトが動かない)、高さの上限 80vh は inline style (`maxHeight`、比が分かれば `width: min(100%, Nvh)`) で付ける (`pnpm lint:tokens` が任意値の `max-h-[…]` を弾くため)。`aspectRatio` が null、または 1:4〜4:1 の外 (`parseMoteView` が null にする) なら poster / 動画の寸法で決まる。
   再生の約束 (`components/motePlayback.ts` / `Mote.tsx`)。手本は mote の repo (`jgsme/mote`) の `apps/appview/src/player.ts` と `src/playback.ts`、test は `apps/appview/test/` (`player.test.ts` / `playback.test.ts`) にある。`MoteEmbed` は `videoUrl` で key する。vike はクライアント遷移でページを key 無しで描き直すので、key が無いと同じ位置に来た別の mote が前の mote の state (失敗・controls)・observer・要素の muted を引き継ぎ、読者が音を出した要素で次の mote が音付きで再生されうる。
   - `autoplay: true`: `controls` を付けず、常に muted (音は勝手に鳴らさない)。画面に入ったら `play()`、出たら `pause()` (IntersectionObserver)。`play()` が拒否された・IntersectionObserver が無いときは `controls` を付ける。自分の `pause()` で中断された `play()` の `AbortError` は拒否に数えない (画面から早く出ただけで controls が出てしまう)。拒否で controls を付けたら observer を外し、以後の再生は読者に任せる (読者が音を出して止めた動画を、画面に入り直したときに鳴らさない)
   - `autoplay: false`: `controls` を付け、muted は record の `muted`。自動では再生しない
   - 共通: `loop` は record の値。`playsinline` と `preload="none"` は常に付き、`autoplay` 属性は付けない (再生の開始は上の observer だけ)
3. `/a/{id}` — `/pages/{title}` への共有 URL リダイレクト。clip は `/c/{id}`、zet は `/z/{zet.id}`。実体は `server/routes/redirects.ts`、形式は `utils/permalink.ts`。7 日 edge cache、ingest が update 時に purge する。
4. `pages/search/` — 検索。
5. `pages/clips/` — clip 一覧。
6. `pages/zets/` — zet 一覧（`zet.date` 降順、`?p=N`）。個別は専用ページを持たず、記事と同じ `pages/article/@title/` が `/pages/zet%3A<rkey>` で表示する。見出しと `<title>` は `zet.title`、無ければ `zet.date`。`zet:<rkey>` は表示しない。
7. `pages/on-this-day/@mmdd/` — 周年日記（`/on-this-day/@mmdd`）。`article.date` の月日が一致する記事を年ごとにグルーピングする。
8. `pages/drucks/` — druck 一覧（`/drucks`、`druck.date` 降順、`?p=N`）。入口はトップの druck 枠（最近 6 件）の「もっと見る」だけ。共有 URL は `/d/{druck.id}`（`/pages/{title}` へリダイレクト）。Bluesky / Threads の投稿文は題を先頭に置く (本文の頭が HTML のヘッダの飾りの文字になりがちなため。`leadTitle`)。
9. `pages/draft/@key/` — 公開前の article（`/drafts/<鍵>`）。page を引かず `draft` 表だけを読む。edge cache に載せず（`createCacheMiddleware` を通さない）、`Cache-Control: no-store` / `X-Robots-Tag: noindex` / `Referrer-Policy: no-referrer` を返す。このヘッダは `+data`（`applyDraftHeaders`）と `draftHeaders.ts` の `draftHeadersMiddleware`（`+server.ts` が `/drafts/*` に mount する）の 2 箇所で積む。`+data` が `render(404)` を投げると vike は新しい pageContext でエラーページを描き、`+data` で積んだ分が落ちるため、404 にも middleware で付ける。`<title>` と `og:title` は固定の `下書き - I am Electrical machine`（`+title.ts`。vike-react は `title` から `og:title` も出すので題を入れない）で、description・OG 画像・OG の題と抜粋は出さない。gtag は `pages/+Head.tsx` が `isDraftPath` で外す（鍵入りの URL を Google に渡さない）。`+Head` は最初の document にしか描かれないので、draft への出入りは `+onPageTransitionStart`（`hardNavigateIfDraftTransition`）でページを丸ごと読み込み、普通のページから始めたセッションに gtag が残らないようにする。詳細は「draft (公開前の確認)」。
10. `pages/advent/@year/` — 一人カウントダウンカレンダー（`/advent/<年>`）。その年の `advent_calendar` の期間の日数分 (1〜31) の箱を出す。出た日 (`advent` 行があり、その page が `article` にある日。article でない page の行は出さない) は記事へのリンク、`today` は JST の今日でまだ記事が無い日、それ以外 (出し忘れた過去も) は `future` でリンク無し。期間の外の日の `advent` 行は出さない。`advent_calendar` に行が無い年は 12 月 1〜25 日の空の箱を出す。年が 2000〜2099 の外は 404 (D1 を引く前に弾く)。`+server.ts` が `/advent/*` を `s-maxage=300` で edge に載せる。ingest は purge しないので、新しい記事・日付替わりの反映は最大 5 分遅れる。`pages/Layout.tsx` は `isAdventData` (`utils/advent.ts`) なら children だけ描く (赤帯・検索窓なし。HTML article と同じ)。
    表示は 2 段。SSR は常に素のグリッド (`AdventGrid`、月曜始まり 7 列) を出す。クライアントで画面幅 768px 以上・`navigator.gpu` あり・vgpu の `init()` 成功の全部が揃った時だけ、`AdventScene` が WebGPU のシーン (ネオン・ガラスの箱・金属のタイトル、`scene/`) をその上に重ねてグリッドを隠す。vgpu は `import("vgpu")` と `import("../scene/startScene")` の dynamic import で、条件を満たすまで読まず、Worker の bundle に入らない。`+Page.tsx` は `AdventScene` を `key={year}` で描く (vike はクライアント遷移で key 無しに描き直すので、無いと別の年に開いた状態と光を当てた日が残る)。色・寸法はシェーダーと JS の計算値に置き、class には出さない。

zet 本文も R2 の `.sb`。画像は取り込み時に PDS の blob を w-media に写し、Image Transformations 用に r2.jgs.me の URL に差し替える。写せなかった blob だけ getBlob URL に `#.png` を付けて画像として読み込み、`pnpm zet-rehost` で後から拾う。

### 画像の寸法 (`media_size`)

記事の画像の読み込みでレイアウトが動かないように、w-media の画像の寸法を `media_size` 表 (r2Key PK, width, height) に持つ。測り方は `@jigsaw/media/size` (Cloudflare Images の `info`。GIF は断られてもヘッダから読む)。ingest と img は画像の保存時に記録し、測定は 1.5 秒で諦める (失敗しても保存は止めない)。zet の blob は 1 枚が timeout したら、その取り込みの残りは測らない。`packages/ap` (Webmention の画像) は保存時に記録しない。これらと取りこぼし、既存分は `pnpm media-size` (`/internal/media-size-backfill`、環境変数は `INGEST_URL` / `SIMILARITY_TOKEN`) が拾う。記録済みは測らないので何度流してもよい。

出す順:

1. **merge より前に**、この branch の worktree の `packages/ingest` から migration 0022 を当てる
2. ingest と img を merge して deploy
3. `pnpm media-size` を流す。失敗した画像があっても exit 0 なので、最後の error 一覧を読んで流し直す。壊れたファイルなど直らない error もあるので、0 件は条件にしない
4. そのあとで寸法を読む web の PR を merge する (先に出すと、寸法の無い HTML が最大 1 日 edge に残る)

### mote を使うときに知っておくこと

- 記事ページは `s-maxage=86400` で edge に載る。mote を消した後や、JSON が取れなかった時の描画は最大 1 日残る。消えた mote がリンクに落ちるのは `<video>` が読み込みに失敗した時点で、`preload="none"` なので読み込みは再生しようとした時に始まる。それまでは、消えた `autoplay: false` の mote は poster の読めないプレイヤーに見える。
- mote の URL も外部リンクなので、publish のたびに `mote.jgs.me` 宛ての Webmention が queue に積まれる (`packages/ap/src/outlinks.ts`)。mote は Webmention の endpoint を出していないので、endpoint 探しの取得が 1 回走るだけで何も送られない。
- 既に取り込んだ zet の `image` は遡って埋めない。`pnpm zet-rehost` (`/internal/zet-rehost`) は blob の URL を書き換えるだけで、`image` が null のものには触らない。

### API Routes

Hono ハンドラは `packages/web/server/routes/` に配置し、`+server.ts` で登録する。主要エンドポイントの `/rss` は RSS フィード。記事登録は `packages/ingest` の Micropub 経由。

### Path Alias

web の `@/*` は `packages/web/` 基準（`tsconfig.json` と `vite.config.ts`）。

### Database Schema

| Table             | Fields / purpose                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `page`            | Scrapbox / Micropub ページ (id, title, created, updated, image, sbID, spoiler)                             |
| `article`         | 登録済み記事 (id, pageID, created, date)                                                                   |
| `excluded_page`   | 除外ページ (id, pageID, created)                                                                           |
| `clip`            | clip (id, pageID, created, kind)                                                                           |
| `zet`             | diary の日々の断片 (id, pageID, rkey, date, title, created)                                                |
| `druck`           | HTML 記事 (AI が作ったもの) (id, pageID, date, created)                                                    |
| `draft`           | 公開前の article (id, key, title, bodyKey, spoiler, mf2, created, updated)。page と無関係                  |
| `advent_calendar` | 年ごとの期間 (year PK, startDay, endDay, updated)。12 月の startDay〜endDay 日                             |
| `advent`          | 記事と箱の対応 (id, pageID, year, day, created)。pageID は FK → `page.id` で unique、(year, day) も unique |
| `media_size`      | w-media の画像の寸法 (r2Key PK, width, height)                                                             |

`page.image` (一覧のサムネと OG 画像) の決め方。article / clip は photo > 本文の先頭画像 > 本文の最初の mote の poster > 無し (`packages/ingest/src/motePoster.ts` の `articleImage`)。zet は本文の先頭画像 > 最初の mote の poster > 無し (`resolveImage`)。poster は mote の JSON の `posterUrl` (origin が `mote.jgs.me` のものだけ) を w-media に写した URL。mote の取得は JSON と poster の download をまとめて 1 つの 5 秒の期限で行う (同じ `AbortSignal.timeout(5000)` を両方に渡す)。この取得は micropub の応答の途中で走り、diary の micropub client は 15 秒で切るため、ここで時間を食い潰さない。写した poster の寸法の記録はこの期限の外 (測定は 1.5 秒で諦める)。失敗しても取り込みは止めない。結果は `poster` / `none` / `unavailable` の 3 つで、`none` は mote が消えている (404) か `posterUrl` が null、`unavailable` はそれ以外 (timeout・通信失敗・404 以外の 4xx・5xx・壊れた JSON・`posterUrl` が無い / 文字列でない・mote の URL でない (origin 違い・userinfo 付き)・写せなかった)。article と zet の update で `unavailable` なら前の `image` を残し (zet は `findZetByAtUri` が `page.image` を返す)、`none` なら null にする。create は前の値が無いので `unavailable` も null。既知の副作用: update で本文の画像を外して mote を足し、その時 mote が `unavailable` だと、外した画像が次の update までサムネに残る。poster の大きさは jgs.me 側では制限しない (mote の appview が 1MB に抑える)。本文から mote の URL を `purifyScrapboxText` が抜粋 (`articleBody.ts` の description など) から落とす。

`page.spoiler` は diary が付けるネタバレの印 (article は Micropub の `spoiler` property、zet は record の `spoiler`)。立っている page は Bluesky / Threads / ActivityPub に題と URL だけを出し、Webmention を送らない。`page.image` (一覧のサムネと OG 画像) は伏せず、普段どおり本文の先頭画像を持つ (アイキャッチにネタバレになる画像を置かない運用)。web は記事ページの本文を HTML に描いたまま hidden で隠し、「表示する」を押すと見せる (bot には読ませる)。zets 一覧・検索・RSS・og:description で抜粋を伏せる。

zet の本体は PDS (ds.jgs.me) の `me.jgs.diary.zet` record。`page.title` は内部用の `zet:<rkey>`、公開 URL は `/pages/zet%3A<rkey>`。表示名は `@jigsaw/db/zet` の `pageDisplayTitle` を使う。at-uri と CID は `copy` (protocol = `atproto-zet`) に置く。

HTML 記事 (druck) の本体は PDS の `site.standard.document` record (content は `me.jgs.diary.html`、diary がサニタイズ済み)。Micropub に `category: ["document"]` と at-uri を送って取り込む。題が既存 page と衝突したら 409。at-uri と CID は `copy` (protocol = `atproto-document`)。`page_link` は持たず、Micropub の update と `q=source` は受けない。

| bodyKey / R2 object | 中身                                                    |
| ------------------- | ------------------------------------------------------- |
| `html-<uuid>`       | bodyKey (standard-html 形式)                            |
| `<key>.html`        | 原本 (diary がサニタイズ済み)                           |
| `<key>.render.json` | ingest が表示用に組み直したもの (`RenderedHtmlArticle`) |
| `<key>.sb`          | 派生テキスト                                            |
| w-md の `<key>.md`  | 検索インデックス用                                      |

`RENDER_VERSION` (`@jigsaw/db/html-article`) は render.json に残すラベルで、読んで分岐する所は無い。組み直しの規則を変えても、既存の記事には自動で効かない。diary から record を書き直して CID を変えて再 publish した記事だけが新しい規則で組み直される (同じ CID の再送は何もしない)。

publication record は `at://did:web:ds.jgs.me/site.standard.publication/3mz7iuy6k2222`。`pnpm standard-publication` で 1 回だけ書き、web が `/.well-known/site.standard.publication` でその at-uri を返す。

#### HTML article を出す順

1. **merge より前に**、main ではなくこの branch の worktree の `packages/ingest` から druck 表を当てる (merge で deploy された新しいコードが無い表を引いて落ちるため)。先に `npx wrangler d1 migrations list w --remote` で未適用を確認し、`npx wrangler d1 migrations apply w --remote` で当てる
2. jgs.me を merge して deploy (Workers Builds が w / w-ingest / w-ap を出す)
3. `PDS_IDENTIFIER=… PDS_PASSWORD=… pnpm standard-publication` を 1 回打つ
4. `curl -s https://w.jgs.me/.well-known/site.standard.publication` が同じ at-uri を返すのを確かめる
5. そのあとで diary 側を出す

### draft (公開前の確認)

外部のメディアチェックなど、公開前に実際の見た目で読んでもらうための仕組み。URL (`https://w.jgs.me/drafts/<鍵>`) を知っている人だけが読める。対象は Micropub の article だけ (clip / zet / document は 400)。

**draft は `page` 行も `article` 行も持たない。** `/pages/<title>`・suggest・`/p/:id`・OG 画像・検索・RSS・トップ・ActivityPub などの既存の読み出しに「draft を除く」条件を足さない。draft に flag を付けて `page` に入れる変更もしない（条件の足し忘れがそのまま公開事故になるため）。

`draft.key` は `newDraftKey` (`@jigsaw/db/draft`) が作る 256 bit の乱数 (base64url 43 文字) で、平文で持つ。`title` に unique は無い。本文は 1 行目が題の `.sb` を R2 に置き、w-md・`page_link`・`object` は作らない。実装は `packages/ingest/src/draft.ts` (手順) と `draftStore.ts` (D1 / R2 / 配信)。`post-status` の読み取りは `postStatus.ts`、`/drafts/<鍵>` の URL は `target.ts` の `parseTargetURL` が `kind: "draft"` で返す。

#### Micropub の契約 (`post-status`)

| 操作         | リクエスト                                                                             | 応答                                          |
| ------------ | -------------------------------------------------------------------------------------- | --------------------------------------------- |
| draft を作る | 普段の create の `properties` に `post-status: ["draft"]`                              | 201、`Location: https://w.jgs.me/drafts/<鍵>` |
| draft を直す | `action: "update"`、`url` は `/drafts/<鍵>`、`replace` などは普段の update と同じ      | 204。鍵も URL も変わらない                    |
| 公開する     | `action: "update"`、`url` は `/drafts/<鍵>`、`replace: {"post-status": ["published"]}` | 201、`Location: https://w.jgs.me/pages/<題>`  |

- `post-status` が無い create / update は今までどおり。`published` の create は普段の create。`draft` / `published` 以外の値は 400（黙って公開に倒さない）
- draft の create / update は AP / Bluesky / Threads / Webmention・w-md・purge を呼ばない。`mp-silent` は無視する
- 公開する update に `mp-silent` が付いていたら、公開（page / article / object / page_link / w-md、201 + Location）は通常どおり行い、AP publish（`notify`）だけ呼ばない
- update は保存してある `mf2` に `applyUpdate` を当て、`parseEntry` で検証し直す。鍵に合う行が無ければ 404（公開済みかもしれない）
- 公開は draft 行の内容をそのまま公開する。題が既存の page と衝突したら **409 で何も変えない**（create の `uniqueTitle` のように ` (1)` は付けない。チェック済みの題と違う題で出さないため）
- 公開で `page` / `article` / `object` (`mf2` から `post-status` を落とす) / `page_link` を 1 つの D1 batch で入れて draft 行を消す。途中で落ちても「page ができて draft も残る」状態にならない。そのあと w-md と AP publish (`kind: "create"`) を呼ぶ。この 2 つは best-effort で、落ちても 201 を返す
- `page.created` と `article.date` (`jstDate`) は**公開した時刻**。draft を作った時刻ではない
- 公開でも `purge` は呼ばない（普段の create と同じ）
- 公開済みの page を draft に戻せない。page への update に `post-status: draft` を付けると 400
- `/drafts/<鍵>` の URL は `q=source` で受けない

#### 守れないもの

本文に貼った画像と xhtm の部品は w-media に入り、URL を知っていれば誰でも読める。URL は推測できない形 (ハッシュ) だが、鍵では守られない。draft を消す・鍵を作り直す・期限を付ける機能は無く、出さない draft は残ったままになる。

#### draft の機能を出す順

1. **merge より前に**、この branch の worktree の `packages/ingest` から `draft` 表の migration (0020) を当てる (merge で deploy された新しいコードが無い表を引いて落ちるため)。先に `npx wrangler d1 migrations list w --remote` で未適用を確認し、`npx wrangler d1 migrations apply w --remote` で当てる
2. jgs.me を merge して deploy
3. そのあとで diary 側を出す

### advent calendar (一人カウントダウンカレンダー)

記事の本文に 1 行 `[adv:YYYY:SS-EE:NN]` を書いて Micropub で出すと、その記事が YYYY 年 12 月 SS〜EE 日のカレンダーの NN 日目の箱 (12 月 SS+NN-1 日) に入り、`/advent/<年>` に出る。diary は変えず、印は手で書く。実装は `packages/ingest/src/advent.ts` (`extractAdvent` / `decideAdvent` / `adventStatements`)。

- 印の正規表現は `^\[adv:(\d{4}):(\d{2})-(\d{2}):(\d{2})\]$`。行全体 (前後の空白は可) が合う行だけが印。月は 12 月で固定。文中の `[adv:…]` は印でなく普通の本文
- 読むのは **article の create / update と draft の公開だけ**。clip / zet / document は読まず、書いても普通の本文
- 印の行は `extractAdvent` (`packages/ingest/src/advent.ts`) が本文から取り除く。`parseEntry` の後に、`micropub.ts` の create / update と `draft.ts` (create / update / 公開) の handler が呼ぶ (clip の本文には呼ばない)。`.sb`・w-md・`page_link`・抜粋・AP / Bluesky / Threads は取り除いた後の本文だけを見る (印が bracket link として出ない)。保存する mf2 には残るので `q=source` は元のまま返る。draft の preview 用 `.sb` からも消えるが、draft の create / update は advent を書かない (page が無いため)
- 400 (`invalid_request`): 印の行が 2 つ以上、YYYY が 2000〜2099 の外 (web が 404 にする年を黙って書かない)、SS・EE が 01〜31 の外、SS > EE、NN が 1〜(EE-SS+1) の外、`[adv:` で始まる行なのに書式違い。黙って公開しない
- 期間は**最後に保存した印の (SS, EE)** が正。印付きの保存のたびに `advent_calendar` を upsert する。直すには、どれか 1 本の印を直して出し直す。期間の外になった日の `advent` 行は残るが箱に出ない
- 枠の先着は後勝ち。**新しく適用された印だけ**が枠を奪う (create・draft の公開・update で印が変わった時)。奪うと前の記事の `advent` 行を消して入れ替える (前の記事は残る)。印が変わらない update は取り返さない。判定は今の `advent` 行と、保存済み mf2 の印 (`prev`) との比較。update で印が消えたら行を消す
- `pnpm undo` は `advent` の行も消す (`advent_calendar` は触らない。`packages/cli/src/sql.ts`)

#### トップの乗っ取り

`/` の 1 ページ目は、上に `ADVENT_TOP_YEAR` (`utils/advent.ts`、今は 2026) の暦 (`AdventScene` / `AdventGrid` を `embedded` で埋め込む)、下にタイムラインになる。期間の判定は無く、外すまで続く。タイムラインから article (と最新 article の固定) を抜き、何日分出すかはいつも通りに決める (`/?p=2` 以降はいつも通り)。赤帯と検索窓は出さない (`view: "advent-top"` を `isAdventData` が拾う)。`/` の edge cache は 300 秒 (`+server.ts`)。WebGPU の canvas は画面に固定のままで、タイムラインが不透明な地で上に重なって覆い、暦の区画が画面から外れたら描画を止める (`Scene.pause`)。外すときはトップの `+data` / `+Page` を戻し、`/` の cache を 86400 に戻す。 前に出ている題は、押すか、シーンが描き始めてから 4 秒 (`AUTO_OPEN_MS`) で箱の奥へ回る (`/advent/<年>` も同じ)。

#### ハマりどころ

- vgpu の `.wgsl` import は `packages/web/vite.config.ts` の `wgslVitePlugin()` (`@vgpu/wgsl/loader-vite`) と `packages/web/wgsl-env.d.ts` が要る。外すと build / typecheck が落ちる
- `+data.ts` の `useConfig()` は最初の `await` より前に呼ぶ (後に呼ぶと効かない)
- `advent` の FK (pageID) は `page.id` を指す (article ではない)。`pnpm undo` は page 行を消さないので、`TARGET_TABLES` で `advent` を先頭に置いている順に意味は無い

#### advent の機能を出す順

1. **merge より前に**、この branch の worktree の `packages/ingest` から migration 0021 (`advent_calendar` / `advent` 表) を当てる (merge で deploy された web が無い表を引いて落ちるため)。先に `npx wrangler d1 migrations list w --remote` で 0021 が未適用なのを確認し、`npx wrangler d1 migrations apply w --remote` で当てる
2. merge して deploy
3. 印を書いた記事を Micropub で出し、`/advent/<年>` に入るのを確かめる

### Environment Variables

1. `DB` — D1 binding
2. `R2` — R2 binding
3. `SITE_URL` — サイト URL

## Development Conventions

1. **Code Style:** Prettier を使い、commit 前に必ず `pnpm format` を実行する。
2. **Commit Tracing:** 意味のある作業単位で commit し、履歴を追えるようにする。
3. **Approval Flow:** 計画に対するユーザーの明示承認前に実装を始めない。spec / plan は repo に commit せず、rill の `jgs.me` project に `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` / `docs/superpowers/plans/YYYY-MM-DD-<topic>.md` として保存する。

## Version Control Workflow

**main に直接 push しない。必ず Pull Request を使う。merge はユーザー承認を待つ。**

1. 最新の `origin/main` から branch を作る。
   ```bash
   git fetch origin
   git switch -c feat/your-feature-name origin/main
   ```
   隔離が必要なら、作業開始時の cwd を基準に `.worktrees/<branch-slug>` を使う。作成前に `.worktrees/` が Git の ignore 対象か確認する。
   ```bash
   git worktree add .worktrees/your-feature-name -b feat/your-feature-name origin/main
   ```
2. 変更し、format 後に commit する。
   ```bash
   pnpm format
   git commit -m "feat: description of changes"
   ```
3. push する。
   ```bash
   git push -u origin feat/your-feature-name
   ```
4. `gh` CLI で main 向けの Pull Request を作る。
   ```bash
   gh pr create --base main
   ```
5. ユーザー承認後に GitHub で merge する。
6. main に戻り、merge 済みの変更を取得する。
   ```bash
   git switch main && git pull
   ```
