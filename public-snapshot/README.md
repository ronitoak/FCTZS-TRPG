# 外部公開用スナップショットサイト

FCTZS TRPG 部の **読み取り専用** 公開コピーです。本サイトと同じレイアウト（`css/style.css`・カードグリッド）で、次だけを除きます。

- Discord ログイン
- 作成・編集・削除・応募・コメント投稿などの書き込み
- R2 画像取得（`img/` のデフォルト画像に差し替え）

一覧に加え、クエリ付き URL で次の詳細を閲覧できます（操作ボタンなし）。

| 画面 | 例 |
|------|-----|
| キャラクター | `characters.html?id=…`（能力・ステータス・技能・通過シナリオ・プレイヤー名） |
| シナリオ | `scenarios.html?id=…`（紹介・基本情報・公式・通過キャラ・気になる人数の表示のみ） |
| セッション | `sessions.html?id=…` |
| 募集 | `recruit.html?id=…`（募集主・応募者はプレイヤー名のみ） |
| プレイヤー | `players.html?name=…`（ID は JSON に含めません） |

なりチャ・セッションルーム・投票は含みません。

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

リポジトリにコミットする `data/*.json` は **空配列 `[]` のみ** とし、実データはデプロイ前にビルドで生成します。

### シナリオ紹介文の除外

`scripts/public-snapshot-exclusions.json` に、紹介文（`description`）を公開しないシナリオ ID の JSON 配列を書きます。初期値は空配列 `[]` です。

## ローカルでの閲覧

リポジトリルートで静的サーバを立て、`/public-snapshot/` を開きます。CSS は生成時に `public-snapshot/css/style.css` へコピーされます（リポジトリにも同梱）。

```bash
npx --yes serve . -p 4173
# http://localhost:4173/public-snapshot/
```

## 単体デプロイ（公開ホスト向け）

`public-snapshot/` だけをホスティングする場合:

1. `node scripts/build-public-snapshot.mjs` で JSON を生成
2. 生成された `public-snapshot/data/*.json` を目視確認する
3. Cloudflare の別プロジェクト `fctzs-static` へ、`public-snapshot/` の中身をアップロードする

Feedback は [本サイトの窓口](https://fctzs.daruji.workers.dev/feedback/) へリンクします。

## テスト

```bash
node --test tests/public-snapshot.test.cjs
# または
node --test tests/*.test.cjs
```

ホワイトリスト整形と自己チェックは `scripts/public-snapshot-lib.cjs` を対象にしています。