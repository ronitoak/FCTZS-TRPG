# 公開シナリオサイト（`public-site/`）デプロイ手順

読者: リポジトリ所有者（本番 Cloudflare / Supabase の操作担当）。

## 概要

- **配信するもの**: 静的サイト `public-site/` のビルド成果物（シナリオ一覧 `index.html` と詳細 `detail.html` のみ）。
- **データ**: 本番 API Worker（`fctzs-trpg`）の公開エンドポイント。仕様は [`api-contract.md`](./api-contract.md) の「公開シナリオ API」を参照。
  - 一覧: `GET https://fctzs-trpg.daruji.workers.dev/api/public/scenarios`
  - 詳細: `GET https://fctzs-trpg.daruji.workers.dev/api/public/scenarios/:id`
  - カバー（一覧の遅延取得）: `GET https://fctzs-trpg.daruji.workers.dev/api/public/scenarios/:id/cover`
- **フロントの API ベース URL**: `public-site/js/public-config.js` の `PUBLIC_API_BASE_URL`（固定値 `https://fctzs-trpg.daruji.workers.dev`）。Pages の環境変数は不要。
- **旧方式の廃止**: Issue #140 ステップ5で想定していた「公開静的スナップショット（`public-snapshot/` + `scripts/build-public-snapshot.mjs`）」は **Issue #145 に置き換え**、本手順で API 連携の新公開サイトに置き換えた。リポジトリから旧クローン用の生成物・スクリプトは削除済み。

## 事前条件

1. Issue #145 のステップ1（Worker 公開 API）・ステップ2（`public-site/` 一覧・詳細）が **main にマージ済み**であること。
2. 本番 API Worker **`fctzs-trpg`** に公開 API がデプロイ済みであること（GitHub Actions の main デプロイ、または同等）。

### 公開 API の存在確認（curl）

認証は不要。CORS ヘッダは Origin 次第のため、まず Origin なしで JSON が返るか確認する:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" \
  "https://fctzs-trpg.daruji.workers.dev/api/public/scenarios"
```

`200` かつレスポンスが JSON 配列であること（先頭数文字が `[`）。

詳細（存在する ID に差し替え）:

```bash
curl -sS "https://fctzs-trpg.daruji.workers.dev/api/public/scenarios/<id>" | head -c 200
```

---

## ローカルビルド

リポジトリルートで:

```bash
node public-site/build.mjs
```

成果物は **`public-site/dist/`** に出力される（`.gitignore` 対象）。

| 成果物 | 内容 |
|--------|------|
| `index.html` | 一覧 |
| `detail.html` | 詳細（クエリ `?id=<シナリオID>`。一覧カードのリンクは `./detail.html?id=...`） |
| `js/` | `public-config.js`, `public-api.js`, `index.js`, `detail.js` 等 + ビルド時にコピーされた `scenario-tags.js`, `scenario-filter.js` |
| `css/style.css` | 本サイトと共有のスタイル（ビルド時コピー） |
| `assets/` | デフォルトカバー `default-scenario-cover.svg` 等 |

---

## Cloudflare Pages プロジェクト（任意・開発用プレビュー向け）

ダッシュボード: **Workers & Pages → Create → Pages → Connect to Git** で本リポジトリを接続。

| 設定項目 | 値 |
|----------|-----|
| Production branch | `main` |
| ルートディレクトリ（Root directory） | 空欄（リポジトリ直下） |
| ビルドコマンド | `node public-site/build.mjs` |
| ビルド出力ディレクトリ | `public-site/dist` |
| 環境変数 | **不要**（API URL は `public-config.js` 固定） |

### Pages の `*.pages.dev` では API が取れない点

公開 API の CORS は **`Origin: https://fctzs-static.daruji.workers.dev` と完全一致のときのみ** `Access-Control-Allow-Origin` を返す（[`api-contract.md`](./api-contract.md)、実装は `worker/public-scenarios.cjs` の `PUBLIC_ALLOWED_ORIGIN`）。

Pages 付与の `https://<project>.pages.dev` はこの許可リストに**入らない**ため、ブラウザから一覧 API を呼ぶと CORS で失敗し、画面は出てもデータが空／エラーになる。

- **動作確認**は本番 URL（下記 `fctzs-static.daruji.workers.dev`）引き継ぎ後に行うのが正。
- 一時的に `*.pages.dev` で API まで試す場合は、**別 PR** で `PUBLIC_ALLOWED_ORIGIN` と [`api-contract.md`](./api-contract.md) を同じオリジンに増やす必要がある（本手順では変更しない）。

---

## 本番 URL `https://fctzs-static.daruji.workers.dev` の引き継ぎ

### 重要: `*.workers.dev` と Pages の違い

- `fctzs-static.daruji.workers.dev` は **Worker 名 `fctzs-static` に紐づくサブドメイン**（Workers Static Assets 等）。
- Cloudflare Pages の `*.pages.dev` には **同じ workers.dev ホスト名を引き継げない**。
- 既存の旧クローンが Worker プロジェクト `fctzs-static` としてデプロイされている前提で、**同じ Worker 名の中身だけ**を `public-site/dist` に差し替える。

Wrangler 設定はリポジトリ直下の [`wrangler.public-static.toml`](../wrangler.public-static.toml)（本サイト用 [`wrangler.frontend.toml`](../wrangler.frontend.toml) と同様の Static Assets 構成）。

### 手順 A: Workers Builds（Cloudflare Git 連携）で自動デプロイ（正規・推奨）

**main** への push（およびマージ）をトリガーに、ビルドと `fctzs-static` へのデプロイを Cloudflare 側で実行する。GitHub Actions の公開サイト用ワークフローは不要（API Worker の main デプロイとは別経路）。

#### ダッシュボード設定値（そのまま入力）

| 設定項目 | 値 |
|----------|-----|
| リポジトリ | `ronitoak/FCTZS-TRPG` |
| プロダクションブランチ（Production branch） | `main` |
| ルートディレクトリ（Root directory） | リポジトリルート（空欄または `/`） |
| ビルドコマンド（Build command） | `node public-site/build.mjs` |
| デプロイコマンド（Deploy command） | `npx wrangler deploy --config wrangler.public-static.toml` |

環境変数は **不要**（API URL は `public-config.js` 固定）。

#### ダッシュボードでの接続・設定手順（概要）

UI のラベルやメニュー名は Cloudflare の更新で変わることがある。以下は 2025 年末時点の想定である。

1. **Cloudflare ダッシュボード** にログインする。
2. **Workers & Pages** を開く。
3. 既存 Worker **`fctzs-static`** を選ぶ（無い場合は **Create** から Worker を作成し、名前を `fctzs-static` にする。Static Assets 用の初回デプロイは別途 Wrangler または下記手順 C で一度成功させておく）。
4. **`fctzs-static`** の **Settings**（設定）を開く。
5. **Builds**（または **Workers Builds** / **Git 連携** に相当するセクション）で **Connect to Git**（Git に接続）を選び、GitHub の `ronitoak/FCTZS-TRPG` を authorize して接続する。
6. 上記表の **Production branch**・**Root directory**・**Build command**・**Deploy command** を設定して保存する。
7. **Save and deploy** または同等の操作で、連携後の初回ビルドが走ることを確認する（以降は **main** 更新のたびに自動実行）。

#### 運用上の注意

- 新サイトで動作確認が終わるまで、ダッシュボードで **直前のデプロイへロールバックできる状態**を保つ。確認後に不要な旧版デプロイを削除する。**Worker 名 `fctzs-static` 自体は削除しない**（削除すると `fctzs-static.daruji.workers.dev` が失われる）。
- 本リポジトリの `.cursorrules` にある「Workers Builds: fctzs」の 0 秒失敗は、本サイト Worker `fctzs` 側 Git 連携の既知ノイズであり、`fctzs-static` のビルドログと混同しないこと。

### 手順 B: ローカルから Wrangler で手動デプロイ（予備）

CI／Git 連携を使わず手元から反映する場合:

1. ビルド:

   ```bash
   node public-site/build.mjs
   ```

2. デプロイ（リポジトリルートで）:

   ```bash
   npx wrangler deploy --config wrangler.public-static.toml
   ```

   詳細 URL は `detail.html?id=...` 形式のため、[`wrangler.public-static.toml`](../wrangler.public-static.toml) の `not_found_handling` を `single-page-application` にする必要はない。

3. ロールバック・旧版整理は手順 A の「運用上の注意」と同様。

### 手順 C: ダッシュボードからアップロード（予備）

1. `node public-site/build.mjs` で `public-site/dist/` を生成。
2. **Workers & Pages** → プロジェクト **`fctzs-static`** を開く。
3. **新しいデプロイ / アップロード**（UI の名称は時期により異なる）で、`public-site/dist/` **の中身**（`index.html`, `detail.html`, `js/`, `css/`, `assets/`）をアップロードする。
4. ロールバック・旧版整理は手順 A と同様。

### 代替: Pages の URL を正とする（未決定）

- Pages の本番 URL（カスタムドメインまたは `*.pages.dev`）を公開サイトの正にする選択肢もある。
- その場合 **公開 URL が変わる**ため、ブラウザ CORS 用に **`worker/public-scenarios.cjs` の `PUBLIC_ALLOWED_ORIGIN` と `docs/api-contract.md` を新オリジンに合わせる別 PR** が必須。
- `fctzs-static.daruji.workers.dev` を使い続けるか、Pages URL に寄せるかは **所有者の判断（未決定）**。

---

## Worker 公開 API の CORS 確認

API ベース: `https://fctzs-trpg.daruji.workers.dev`

### 許可オリジン（GET）

```bash
curl -sS -D - -o /dev/null \
  -H "Origin: https://fctzs-static.daruji.workers.dev" \
  "https://fctzs-trpg.daruji.workers.dev/api/public/scenarios" \
  | grep -i access-control
```

`Access-Control-Allow-Origin: https://fctzs-static.daruji.workers.dev` および `Vary: Origin` があること。

### 非許可オリジン

```bash
curl -sS -D - -o /dev/null \
  -H "Origin: https://evil.example" \
  "https://fctzs-trpg.daruji.workers.dev/api/public/scenarios" \
  | grep -i access-control-allow-origin || true
```

`Access-Control-Allow-Origin` が **付かない**こと。

### OPTIONS プリフライト（204）

```bash
curl -sS -D - -o /dev/null -X OPTIONS \
  -H "Origin: https://fctzs-static.daruji.workers.dev" \
  -H "Access-Control-Request-Method: GET" \
  "https://fctzs-trpg.daruji.workers.dev/api/public/scenarios"
```

- ステータス **204**
- `Access-Control-Allow-Methods: GET, OPTIONS`
- `Access-Control-Allow-Headers: Content-Type`（仕様どおり）

---

## 公開後の動作確認チェックリスト

本番オリジン `https://fctzs-static.daruji.workers.dev` で確認（CORS が効く状態）。

- [ ] 一覧が表示され、シナリオが並ぶ
- [ ] 分類タグ絞り込み（ジャンル AND/OR トグル、上位12種＋展開・件数、他ファセット、ファセット間 AND）が効き、URL クエリに反映され、リロードで復元される
- [ ] 詳細ページで次が表示される: タイトル・作者・システム・説明・メモ・公式 URL・傾向3軸・人数・プレイ時間・ロスト率・分類タグ
- [ ] カバー画像: 公式 URL の OGP 画像が表示され、出典表示と公式 URL リンクがある。一覧カードでも遅延取得される
- [ ] OGP が取れないシナリオでは `assets/default-scenario-cover.svg` が表示される
- [ ] **廃止分類（`stage` / `place_format_tags` / `motif_tags` / `ho_format_tags` / `caution_tags`）** が一覧・詳細・絞り込み UI のどこにも出ない（API レスポンスにも含まれない）
- [ ] ログイン導線・共通ナビ・Runs/Characters へのリンク・本サイトへの導線・新規作成・権利/削除依頼窓口が出ない
- [ ] 存在しない ID の詳細でエラー表示になる（例: `detail.html?id=__no_such_scenario__`）

---

## ロールバック

1. **Cloudflare ダッシュボード** → Workers & Pages → **`fctzs-static`** → Deployments（または Versions）。
2. 新デプロイ前の、**旧クローン（静的スナップショット）が動いていたデプロイ**を選択し **Rollback / Promote**（UI 表記に従う）。
3. ロールバック後、上記チェックリストのうち一覧・詳細が旧挙動に戻ったことを確認。

旧クローン用のリポジトリ資産は削除済みのため、長期ロールバックは **ダッシュボード上の過去デプロイ**に依存する。重要デプロイ前に「戻せる版」が残っているか確認すること。

---

## 障害時の切り分け

| 確認場所 | 見ること |
|----------|----------|
| Pages / Worker のデプロイログ | ビルド失敗、`public-site/dist` が空、デプロイエラー |
| ブラウザ開発者ツール → Network | `api/public/scenarios` のステータス（403/404/5xx） |
| ブラウザ開発者ツール → Console | **CORS** エラー（`Access-Control-Allow-Origin`）か、JSON パース／API `error` か |
| ターミナル curl（Origin 付き） | 上記「CORS 確認」。CORS が通っても 500 なら Worker／DB 側 |
| `public-site/js/public-config.js` | `PUBLIC_API_BASE_URL` が `https://fctzs-trpg.daruji.workers.dev` か（フロント静的 `fctzs` ではない） |

---

## 未決定事項（PR / Issue で決める）

- 本番配信を **Workers Static Assets（`fctzs-static`）** に固定するか、**Cloudflare Pages** の URL（＋カスタムドメイン）を正とするか。

### 決定済み（Issue #152）

- **`wrangler.public-static.toml` はリポジトリ直下に置く**（[`wrangler.public-static.toml`](../wrangler.public-static.toml)）。
- 公開版の本番デプロイの正規経路は **Workers Builds（Cloudflare Git 連携）**（上記手順 A）。GitHub Actions による `public-site` 専用デプロイは行わない。
- **Workers Builds の Git 連携は設定済み**（2026-12-31、Cloudflare ダッシュボードで `fctzs-static` に接続）。以降は `main` へのマージで自動ビルド・自動デプロイされる。
