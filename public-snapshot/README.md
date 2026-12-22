# 外部公開用スナップショットサイト

FCTZS TRPG 部の **読み取り専用** 公開コピーです。画像・ログイン・投稿機能はありません。

## データの生成

Supabase へは **Service Role** で接続します。本番相当の DB にはローカル検証時も不用意に繋がないよう、資格情報の取り扱いに注意してください。

```bash
export SUPABASE_URL="https://xxxx.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="（Dashboard の service_role key）"
node scripts/build-public-snapshot.mjs
```

生成物は `public-snapshot/data/*.json` です。書き込み前に JSON 文字列に次が含まれないことを検査し、含まれる場合は終了コード 1 で失敗します。

- `image_url`
- `discord_id`
- `user_id`
- `r2.dev`

### シナリオ紹介文の除外

`scripts/public-snapshot-exclusions.json` に、紹介文（`description`）を公開しないシナリオ ID の JSON 配列を書きます。初期値は空配列 `[]` です。2026-12-22の決定により、紹介文はそのまま掲載し、除外リストは空のまま運用します。

## ローカルでの閲覧

リポジトリルートで静的サーバを立て、`/public-snapshot/` を開きます。CSSは生成時に `public-snapshot/css/style.css` へコピーされます。

```bash
npx --yes serve . -p 4173
# http://localhost:4173/public-snapshot/
```

## 単体デプロイ（公開ホスト向け）

`public-snapshot/` だけをホスティングする場合:

1. `node scripts/build-public-snapshot.mjs` で JSON を生成（`css/style.css` も `public-snapshot/css/` へコピーされる）
2. 生成された `public-snapshot/data/*.json` を目視確認する
3. Cloudflare の別プロジェクト `fctzs-static`（https://fctzs-static.daruji.workers.dev）へ、`public-snapshot/` の中身をアップロードする

## テスト

```bash
node --test tests/public-snapshot.test.cjs
```

ホワイトリスト整形と自己チェックは `scripts/public-snapshot-lib.cjs` を対象にしています。