# フロント公開移行手順（Workers Static Assets）

ファイル名に歴史的経緯で `cloudflare-pages` が残るが、公開経路は Workers Static Assets（Worker `fctzs`）である。

## 概要

静的フロントだけを `dist/` に集め、Cloudflare へ公開する。

| 役割 | URL / 名前 |
|------|------------|
| フロント | Worker 名 `fctzs`（静的アセット）→ [https://fctzs.daruji.workers.dev/](https://fctzs.daruji.workers.dev/) |
| Flutter 閲覧 | Worker 名 `fctzs-flutter` → [https://fctzs-flutter.daruji.workers.dev/](https://fctzs-flutter.daruji.workers.dev/)（手順: [`flutter-web-deploy.md`](./flutter-web-deploy.md)） |
| API | Worker 名 `fctzs-trpg` → [https://fctzs-trpg.daruji.workers.dev](https://fctzs-trpg.daruji.workers.dev) |

補足: 公開 URL が `*.workers.dev` のため、フロントの CI は `wrangler pages deploy` ではなく  
`wrangler deploy --config wrangler.frontend.toml`（[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)）を使います。

API Worker `fctzs-trpg` は別 workflow [`.github/workflows/cloudflare-worker.yml`](../.github/workflows/cloudflare-worker.yml)（**Deploy API Worker**）が、`main` で `worker/**` またはその workflow ファイルが変わったときに `wrangler deploy --config worker/wrangler.toml` します。プルリクエストではデプロイしません。詳細は [§4](#4-api-worker-に-site_url-を設定する詳細)。

## GitHub Secrets の作り方（ここが分からないとき）

GitHub の Secrets は **Cloudflare のダッシュボードから値をコピーして貼る**ものです。リポジトリ内には書きません。

### A. `CLOUDFLARE_ACCOUNT_ID`（アカウントID）

1. [Cloudflare Dashboard](https://dash.cloudflare.com/) にログイン
2. 右上のアカウントを確認した状態で、左側 **Workers & Pages** を開く
3. 右サイドや概要に **Account ID** が出る  
   - 出ない場合: 任意のドメインを開く → 右下の **API** 欄に Account ID がある  
   - または: [https://dash.cloudflare.com/?to=/:account/workers-and-pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) の URL 中の長い英数字が Account ID のこともある
4. その文字列をコピー
5. GitHub → リポジトリ `FCTZS-TRPG` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**
   - Name: `CLOUDFLARE_ACCOUNT_ID`
   - Secret: さっきの Account ID

### B. `CLOUDFLARE_API_TOKEN`（APIトークン）

1. Cloudflare Dashboard 右上のプロフィール → **My Profile**
2. 左メニュー **API Tokens**
3. **Create Token**
4. テンプレート **Edit Cloudflare Workers** を使う（Pages のデプロイにも使える）  
   または **Create Custom Token** で最低限:
   - Account → Cloudflare Pages → Edit
   - Account → Account Settings → Read（Account ID 確認用。無くても可）
5. Account Resources で自分のアカウントを選択 → **Continue to summary** → **Create Token**
6. **一度だけ表示されるトークン文字列をコピー**（閉じると二度と見られない）
7. GitHub → 同じ **Actions secrets** 画面で
   - Name: `CLOUDFLARE_API_TOKEN`
   - Secret: さっきのトークン

トークンを紛失したら、古いのを削除して作り直せばよいです。

### C. 任意: Repository Variables（公開URL）

GitHub → **Settings** → **Secrets and variables** → **Actions** → **Variables** タブ

| Name | 値の例 |
|------|--------|
| `FCTZS_SITE_URL` | `https://fctzs.daruji.workers.dev` |
| `FCTZS_AUTH_REDIRECT_URL` | `https://fctzs.daruji.workers.dev/` |
| `FCTZS_API_BASE` | `https://fctzs-trpg.daruji.workers.dev` |

未設定でも `js/site-config.js` の既定値（上記と同じ）で `prepare-pages` が動きます。

---

## 1. ローカルで成果物を作る

```bash
node scripts/prepare-pages.mjs
```

任意の環境変数:

```bash
set FCTZS_SITE_URL=https://fctzs.daruji.workers.dev
set FCTZS_AUTH_REDIRECT_URL=https://fctzs.daruji.workers.dev/
set FCTZS_API_BASE=https://fctzs-trpg.daruji.workers.dev
node scripts/prepare-pages.mjs
```

`dist/` には `public/`・`worker/`・`tests/` を含めない。

## 2. Cloudflare / GitHub の準備チェックリスト

1. Pages プロジェクト名は **`fctzs`**（workflow と一致）
2. Secrets: `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`
3. Variables（推奨）: 上記 C

## 3. Supabase の Redirect URL を設定する（詳細）

Discord ログイン後に戻ってくる先を、新しいフロント URL に許可する設定です。

1. [Supabase Dashboard](https://supabase.com/dashboard) にログイン
2. プロジェクト `bcmxaqrjpelpfxafrtqu`（FCTZS 用）を開く
3. 左メニュー **Authentication**（認証）
4. 上タブまたは左下寄りの **URL Configuration**（URL 設定）を開く  
   - 場所が分からない場合: **Authentication** → **Sign In / Providers** の近く、または **Project Settings** → **Authentication**
5. 次を確認・編集する

| 項目 | 推奨値 | 注意 |
|------|--------|------|
| **Site URL** | `https://fctzs.daruji.workers.dev` | メインの戻り先。末尾スラッシュなしでも可 |
| **Redirect URLs** | 下のリストを追加 | **1行に1 URL**。許可されていない URL へはログイン後に戻れない |

Redirect URLs に入れる例（コピー用）:

```text
https://fctzs.daruji.workers.dev/
https://fctzs.daruji.workers.dev/**
https://ronitoak.github.io/FCTZS-TRPG/
https://ronitoak.github.io/FCTZS-TRPG/**
```

- 新フロント必須: `https://fctzs.daruji.workers.dev/`
- 移行中の保険: 旧 GitHub Pages の行も残してよい
- `/**` はサブパスへの戻りをまとめて許可する書き方（Supabase のワイルドカード対応時）
- 編集後は **Save** を必ず押す

6. 動作確認（設定後）
   - [https://fctzs.daruji.workers.dev/](https://fctzs.daruji.workers.dev/) を開く
   - **Discord Login** を押す
   - Discord 認証後、同じフロント URL に戻ってログイン状態になれば成功
   - 「redirect_uri is not allowed」等のエラーなら、Redirect URLs のスペル・`https`・末尾 `/` を見直す

---

## 4. API Worker に `SITE_URL` を設定する（詳細）

Discord 通知の「詳細を見る」リンクなどが、新しいフロントを指すようにします。  
対象は **API 用 Worker**（名前: `fctzs-trpg`）。フロント用の `fctzs` とは別です。

### 4.1 デプロイ経路（GitHub Actions）

本番の API Worker は **Deploy API Worker**（[`.github/workflows/cloudflare-worker.yml`](../.github/workflows/cloudflare-worker.yml)）で公開する。ローカルの `wrangler deploy` で本番を更新する手順ではない。

| きっかけ | 動作 |
|----------|------|
| `main` へ push し、変更が `worker/**` または `.github/workflows/cloudflare-worker.yml` に含まれる | `fctzs-trpg` をデプロイ |
| Actions → **Deploy API Worker** → **Run workflow**（ブランチ `main`） | 同じデプロイを手動実行 |
| プルリクエスト | デプロイしない |

ジョブはリポジトリルートで `deploy --config worker/wrangler.toml` を実行する。Secret はフロントと同じ `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID`。新しい GitHub Secret は増やさない。

**警告:** `wrangler deploy` は [`worker/wrangler.toml`](../worker/wrangler.toml) の平文 `[vars]` で、Dashboard の平文変数を上書きする。この workflow も、手元で同じコマンドを実行した場合も同じ。`SITE_URL` と observability は toml に書いてあり、deploy のたびに維持される。`DISCORD_GUILD_ID` などの秘密は Dashboard の Secret のままにし、toml にも workflow にも書かない（`[vars]` に置くと deploy で Secret が平文変数に置き換わる）。

### 4.2 Dashboard で値を確認する

正本は toml の `[vars]`。Dashboard だけで変えた平文変数は、次の `wrangler deploy` で toml の内容に戻る。

1. [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages**
2. 一覧から **`fctzs-trpg`**（API）を開く  
   - 間違えてフロントの `fctzs` を開かないこと
3. 上タブ **Settings**
4. **Variables and Secrets**（または Variables）を開く
5. **Add** / **Edit variables**
   - Type: **Text**（Plaintext）でよい（秘密情報ではない）
   - Variable name: `SITE_URL`
   - Value: `https://fctzs.daruji.workers.dev`  
     - **末尾に `/` を付けない**
6. 値を変える必要があるときは toml の `SITE_URL` を直し、`main` の workflow でデプロイする。Dashboard の **Save** だけで終えない（次の deploy で上書きされる）
7. 確認
   - 募集作成やセッション通知で Discord に飛ぶリンクが  
     `https://fctzs.daruji.workers.dev/...` になっていれば成功
   - まだ `github.io` のままなら、toml の `SITE_URL`（完全一致）と、デプロイした Worker が API 側 `fctzs-trpg` かを確認

---

## 5. GitHub Actions で Pages を手動デプロイする（詳細）

Secrets（`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`）を入れたあとで行う。

### 5.1 事前条件

- 変更が GitHub の `main` に push 済みであること  
  （workflow ファイルや `site-config.js` がリモートに無いと、古い定義で動く）
- リポジトリ: `ronitoak/FCTZS-TRPG`（自分の fork ならそのリポジトリ）

### 5.2 手動実行の手順

1. ブラウザでリポジトリを開く  
   例: `https://github.com/ronitoak/FCTZS-TRPG`
2. 上タブ **Actions**
3. 左の Workflows 一覧から **Deploy to Cloudflare Pages** を選ぶ  
   - 出てこない場合: `.github/workflows/cloudflare-pages.yml` が `main` に無い → push が必要
4. 右上の **Run workflow**
5. Branch は **`main`** のまま → 緑の **Run workflow** を押す
6. 下に新しい実行が並ぶので、その行をクリックしてログを見る

### 5.3 成功 / 失敗の見方

| 結果 | 意味 | 次にやること |
|------|------|----------------|
| 全体が緑（成功） | `dist` 生成 → Worker `fctzs` へ公開 → live の `utils.js` に MMG 等を確認 | [https://fctzs.daruji.workers.dev/](https://fctzs.daruji.workers.dev/) をハードリロードして確認。`Verify live MMG after deploy` が赤なら Workers Builds 競合やロールバックを疑う |
| `npx ... exit code 1` だけ見える | 昔の workflow が `pages deploy` して失敗していることが多い | 最新の workflow（`wrangler.frontend.toml` + `deploy`）を `main` に入れて再実行 |
| `Authentication error` / `401` / `403` | Token または Account ID が違う | Secrets を作り直し。Token は **Edit Cloudflare Workers** テンプレを使う |
| `Check Cloudflare secrets` で失敗 | Secret 名の typo か未設定 | `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` を確認 |
| `Prepare Pages artifact` で失敗 | Node / スクリプトエラー | ログの `prepare-pages.mjs` 行を読む |

ログの見方: 失敗したジョブ → **Publish frontend Worker**（または旧名 Publish to Cloudflare Pages）を開き、`wrangler` が出している赤いエラー行を確認する。

### 5.4 以後の自動デプロイ

- `main` に push するたびに、このフロント用 workflow（**Deploy to Cloudflare Pages**）が自動実行される
- `main` 向けのオープンかつドラフトでないプルリクエストは、GitGuardian Security Checks が成功し、他のチェックが成功・スキップ、または Workers Builds の `fctzs` がログなしで約0秒失敗しているとき、**Auto-merge pull requests** がマージコミットで取り込む。レビューは待たない。ただし `hold` ラベルが付いている間は条件を満たしていてもマージしない。ラベルがリポジトリに無ければ、この実行で `hold` を作る。外したあとは同じ条件で取り込む。この workflow 自身は `main` に入るまで動かないので、最初の1回は手動。マージ後は `workflow_dispatch` で **Deploy to Cloudflare Pages** を必ず起動し、差分が `worker/**` か API の workflow なら **Deploy API Worker**、Flutter の対象パスなら **Deploy Flutter Web** も起動する。マージ成功後は、本文の Fixes / Closes / Resolves（変化形を含む）が指すこのリポジトリの issue を同じトークンで閉じ、他リポジトリと既に閉じているものは対象にしない
- API Worker `fctzs-trpg` は [§4.1](#41-デプロイ経路github-actions) の **Deploy API Worker**。`worker/**` かその workflow ファイルが `main` に入ったときだけデプロイする
- 旧 **Deploy to GitHub Pages (legacy)** は手動専用。常用しない
- GitHub → **Settings** → **Pages** で Source が GitHub Actions のままなら、二重公開を避けるため無効化してよい

---

## 6. 設定後の通し確認（推奨順）

1. Actions のデプロイが緑
2. [https://fctzs.daruji.workers.dev/](https://fctzs.daruji.workers.dev/) で Home / Sessions / Character が開く
3. Discord Login → 戻ってきてログイン状態になる（Supabase Redirect）
4. 予定・募集など API が読める（API Worker 側）
5. （任意）募集を1件立てて Discord リンクが新 URL か見る（Worker `SITE_URL`）

## 7. 合格条件

- Home / Sessions / Character / Recruit / Schedule がフロント URL で表示できる
- Discord ログイン往復が成功する
- API Worker・R2 画像が従来どおり動く
- Discord 通知のリンクがフロント URL を指す

## 8. 移行の締め（最終チェック）

**状態（2026-07-17）: 通し確認成功・移行完了。**  
コード・CI・公開URLの正本は Cloudflare 側（フロント `fctzs` / API `fctzs-trpg`）です。

旧 GitHub Pages をまだ止めていない場合だけ、§8.2 C を実施すればよい。


### 8.1 すでに揃っているもの（自動確認済みの目安）

| 項目 | 状態 |
|------|------|
| フロント URL | `https://fctzs.daruji.workers.dev/` が応答 |
| `js/site-config.js` | `SITE_URL` / `AUTH_REDIRECT_URL` / `API_BASE` が上記に一致 |
| CI（フロント `fctzs`） | `main` push → **Deploy to Cloudflare Pages**。旧 GitHub Pages は `workflow_dispatch` のみ |
| CI（API `fctzs-trpg`） | `main` の `worker/**` または workflow 自身 → **Deploy API Worker**。プルリクエストではデプロイしない |
| API Worker `SITE_URL` | `worker/wrangler.toml` の `[vars]` に記載。`wrangler deploy` が平文 vars を上書きして維持する |

### 8.2 あなたがやること（この順）

**A. Supabase Redirect（必須）**

1. [§3](#3-supabase-の-redirect-url-を設定する詳細) のとおり Redirect URLs に新 URL があること
2. [https://fctzs.daruji.workers.dev/](https://fctzs.daruji.workers.dev/) で **Discord Login** → 同じ URL に戻ってログイン状態になること

**B. 画面通し（必須）**

新 URL で次を開く（ハードリロード推奨）:

- Home / Sessions / Character / Recruit / Schedule
- 画像（キャラ・シナリオ）が R2 から表示されること
- ログイン後、予定や募集が読めること

**C. 旧 GitHub Pages を止める（推奨）**

1. GitHub → リポジトリ **Settings** → **Pages**
2. Source を **None**（または Pages を Disable）にする  
   - 以後 `ronitoak.github.io/FCTZS-TRPG` は出なくなる（または 404）
3. Supabase の Redirect URLs から旧 `github.io` 行を消すかは任意  
   - もう旧 URL を使わないなら削除してよい
4. ブックマーク・Discord 案内を新 URL に差し替える

**D. 任意**

- Discord 通知の詳細リンクが `https://fctzs.daruji.workers.dev/...` であること（次回 Cron や手動通知で確認で可）
- `public/` 旧成果物をローカルから削除（正本ではない）

### 8.3 コード完了と運用締めの分離

| 区分 | 状態 | 内容 |
|------|------|------|
| コード・CI・公開URL | **完了**（2026-07-17） | §8.1。方針正本は [`platform-roadmap.md`](./platform-roadmap.md) |
| 運用チェック（Dashboard・案内） | **完了**（2026-07-21） | §8.2 A–D / §8.4 |

運用締めの完了定義（すべて Yes なら運用面も完了）:

1. 新 URL で主要画面が表示できる  
2. Discord ログイン往復が成功する  
3. 旧 GitHub Pages を停止した（または意図的に短期間だけ残している）  
4. メンバーへの案内 URL が新 URL になっている

### 8.4 運用締めチェックシート（人が記入）

コピーして Discord / Notion 等で管理してよい。コードリポジトリ上の進捗メモ用。

| # | 確認項目 | 状態 (Yes/No/N/A) | 確認日 | メモ |
|---|----------|-------------------|--------|------|
| A1 | Supabase Redirect に `https://fctzs.daruji.workers.dev/` がある | Yes | 2026-07-21 | 運用者確認 |
| A2 | 新 URL で Discord Login → ログイン状態で戻る | Yes | 2026-07-21 | |
| B1 | Home / Sessions / Character / Recruit / Schedule が開く | Yes | 2026-07-21 | |
| B2 | キャラ・シナリオ画像が R2 から表示される | Yes | 2026-07-21 | |
| C1 | GitHub Pages Source = None（または意図的に残置） | Yes | 2026-07-21 | |
| C2 | 旧 github.io Redirect を整理した（任意） | Yes | 2026-07-21 | |
| C3 | Discord・ブックマークの案内が新 URL | Yes | 2026-07-21 | |
| D1 | 通知リンクが新 URL ドメイン（任意） | Yes | 2026-07-21 | |

関連: Flutter 限定公開は [`flutter-web-deploy.md`](./flutter-web-deploy.md)。  
セキュリティ四半期テストは [`security-smoke-log.md`](./security-smoke-log.md)。
