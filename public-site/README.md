# 公開シナリオサイト（`public-site/`）

部内向け本サイトとは別に、シナリオ一覧・詳細のみを配信する静的サイトです。データは Worker の公開 API から取得します。

## ビルド

リポジトリ直下の共有ファイルをコピーし、`public-site/dist/` に出力します。

```bash
node public-site/build.mjs
```

環境変数 `PUBLIC_SITE_OUT_DIR` に出力先を指定できます（テスト用）。

## Cloudflare Pages（想定）

| 項目 | 値 |
|------|-----|
| ルートディレクトリ | リポジトリ直下 |
| ビルドコマンド | `node public-site/build.mjs` |
| 出力ディレクトリ | `public-site/dist` |

配信 URL の想定: `https://fctzs-static.daruji.workers.dev`（Worker 公開 API の CORS 許可オリジンと一致させること）。

本番デプロイ・URL 引き継ぎの手順: [`docs/public-site-deploy.md`](../docs/public-site-deploy.md)

## 一覧ページの URL クエリ（本サイトに無い項目）

分類タグは本サイトと同じパラメータ（`genre`, `genre_mode`, `stage`, `place`, `motif`, `ho`）。本サイトの分類 UI に無い除外系クエリは公開側では無視し、URL にも書き戻しません。

その他の絞り込み（本サイトは URL 未同期のため、公開側で次の名前を使用）:

| パラメータ | 意味 |
|-----------|------|
| `keyword` | タイトル・作者の部分一致 |
| `system` | システム（`scenarios.system` の値） |
| `players` | 指定人数でプレイ可能なシナリオ |
| `max_play_time` | プレイ時間上限（分） |
| `trend` | 傾向（カンマ区切り: `story`, `chaos`, `avatar`, `clear`, `harmony`, `active`） |

## ローカルプレビュー

`file://` や CORS 未許可オリジンからは公開 API を取得できない場合があります。`public-site/dist` を同一オリジンで配信するか、Pages のプレビュー URL を利用してください。