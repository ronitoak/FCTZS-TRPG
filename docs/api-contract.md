# Worker API 契約（Web / Flutter 共通正本）

最終更新: 2026-12-17  
実装: [`worker/index.js`](../worker/index.js)  
静的契約テスト: [`tests/contracts.test.cjs`](../tests/contracts.test.cjs)

## 基本

| 項目 | 内容 |
|------|------|
| Base URL | `https://fctzs-trpg.daruji.workers.dev`（`FCTZS_API_BASE` で変更可） |
| 形式 | JSON |
| CORS | `Access-Control-Allow-Origin: *`。許可ヘッダに `Authorization` / `Content-Type` / `X-Discord-Provider-Token` / `X-Feedback-Admin-Token` |
| GET | 原則認証任意（付けると利用者 JWT が PostgREST へ転送される）。**Bearer 必須**（名簿連携が要るものは **403**）: `GET /api/me`、`GET /api/session-rooms` 系（例: `/api/session-rooms`、`/api/session-rooms/documents`）、`GET /api/vote/me`、`GET /api/vote/quotes/ballot/me` |
| POST / PATCH / DELETE | 原則**有効な Bearer JWT 必須**（Auth API で実検証）。例外: `/api/interactions`（Ed25519）、`PATCH /api/player_profiles/external_passed`（認証不要）、`/api/feedback/admin`（`X-Feedback-Admin-Token`、Bearer 不要） |
| Discord Interaction | `/api/interactions` のみ Ed25519。Bearer 不要。スラッシュコマンド `/session` は名簿連携済みの卓GM・参加PLだけが開催回を追加し、卓詳細と同じくその日の昼と夜を × にする。終了済み卓は候補に出さない。結果はチャンネルに表示する |
| 卓チャンネル | `POST /api/runs` の `create_discord_channel: true`、または `POST /api/runs/discord-channel`。完結時の閲覧専用・削除は `POST /api/runs/discord-channel/access`。サーバー ID は Secret `DISCORD_GUILD_ID`。チャンネル ID は `runs.discord_channel_id` |

旧中核 14 テーブル（`character_attributes` / `character_scenarios` / `character_skills` / `characters` / `comments` / `player_availability` / `player_profiles` / `players` / `posts` / `recruitment_applicants` / `recruitments` / `runs` / `scenarios` / `sessions`）の認可の実効層は Worker のチェックで、RLS は二層目。ポリシーは `fctzs_<table>_select_anon`（`FOR SELECT TO anon`、`USING (true)`）と `fctzs_<table>_all_authenticated`（`FOR ALL TO authenticated`、`USING (true)` `WITH CHECK (true)`）。anon の書き込みポリシーはない。SQL は [`sql/rls-legacy-tables-2026-12.sql.md`](./sql/rls-legacy-tables-2026-12.sql.md)。2026-12-09 にユーザーが Supabase Dashboard で適用。Worker のデプロイと適用の順序は問わない。

残存リスク: anon は 14 テーブルの SELECT が可能なまま（サイトで公開表示しているデータの範囲）。authenticated は全操作が可能なまま（悪用対策は Worker のチェックと案B が担う）。所有者ベースのポリシー、anon SELECT の範囲縮小、列レベルの GRANT は対象外。

`getCharacterList`（Discord 通知用の `characters` の `id`・`name`・`image_url`）は Service Role で読む。失敗時は空配列。`GET /api/characters` は、`scenario_id` があるときだけ `character_scenarios` の `character_id` 先行取得を Service Role で行う。0件なら `[]`。先行取得が失敗したときは絞り込み条件を足さない。キャラクター本体の取得は `sbFetch` のまま。それ以外の通常読み書きも `sbFetch`（anon キー、または利用者 JWT）のまま。

Worker は募集・応募・予定などで `player_id` を JWT から上書きする。

例外として `PATCH /api/player_profiles/external_passed` は部活外通過履歴の共同編集専用で、Bearer JWT不要。`player_id` と最大100件の `external_passed_scenarios` だけを受け付け、ほかのプロフィール列は変更できない。

関連: [`DB-overview.md`](./DB-overview.md) / [`security-checklist.md`](./security-checklist.md)

---

## Flutter / 新規クライアントが最初に使う GET

読み取り専用の並列アプリはこの順で実装する。

| 順 | Method | Path | 用途 |
|----|--------|------|------|
| 1 | GET | `/api/players` | プレイヤー名簿 |
| 2 | GET | `/api/scenario_summary` | シナリオ一覧（軽量）。正パス |
| 3 | GET | `/api/recruitment_list` | 募集カード。失敗時は `/api/recruitments` |
| 4 | GET | `/api/runs` | 卓一覧。membership は `run_players` / `run_characters` のみ。POST/PATCH も junction 洗替のみ（配列列非更新）。応答の `player_ids`/`characters` は junction 組み立て |
| 5 | GET | `/api/sessions` | 開催予定（列限定） |
| 6 | GET | `/api/characters` | キャラ一覧（列限定）。`scenario_id` の `character_scenarios` 先行取得だけ Service Role。本体は `sbFetch` |
| 6b | GET | `/api/character_status_params?character_id=` | 汎用ステータス／パラメータ行（Issue #6）。書込は POST upsert / DELETE 洗替。作成時は `POST /api/character_full` の `status_params` |
| 6c | GET | `/api/session-rooms?run_id=` | セッションルーム復元（Issue #7/#19）。Bearer + 名簿連携必須。参加者のみ。秘匿（ダイス結果・発言本文）は GM・投稿者・開示先の応答にだけ付く |
| 7 | GET | `/api/comments/recent/with_names` | 最近コメント。失敗時は `/api/comments/recent` |

クエリは PostgREST 風（`id=eq...`, `order=...`）を Worker が中継する画面がある。新規クライアントは **パス＋必要最小限の query** に留める。

---

## 書込み（Web 安定後に1機能だけ移植）

| Method | Path | 注意 |
|--------|------|------|
| POST | `/api/comments` | author はサーバー側で上書きしうる |
| POST | `/api/recruitments` | `owner_player_id` はサーバー解決。`owner_role`（`GM`\|`PL`、募集主の役割）必須。`min_count` / `target_count` は PL 人数レンジ。`deadline` / `selection_mode`（`first_come`\|`lottery`）必須系 |
| POST | `/api/recruitments/draw` | 募集主のみ。抽選募集の抽選実行（`{ recruitment_id }`）。当選枠は PL 応募のみ（募集主 PL のとき本人分を除く） |
| POST | `/api/recruitment_applicants` | `player_id` はサーバー解決。募集主が PL のとき `applicant_role`（`GM`\|`PL`）必須。GM 枠は先着1人。募集主が GM のとき応募者は PL 固定。先着は満員・期限切れで 409 |
| POST | `/api/player_availability` | 自分の `player_id` のみ |
| POST | `/api/player_availability/session_block` | 卓メンバー検証後に参加者予定を NG |
| POST | `/api/upload` | multipart。画像 MIME / 5MB / type 制限。任意の `replace_url`（自バケットの旧公開URL）があれば put 成功後に旧オブジェクトを削除（`_default/` は除外）。応答 `{ url, replaced }` |
| PATCH | `/api/player_profiles/external_passed` | 認証不要。対象プレイヤーの部活外通過履歴を追加・削除する共同編集用 |
| GET | `/api/scenario_interests?scenario_id=` | `{ interested, count }`。interested はログイン本人のみ |
| POST | `/api/scenario_interests` | `{ scenario_id }`。新規ON時のみ GM可能者へ Discord DM |
| DELETE | `/api/scenario_interests?scenario_id=` | 本人の気になる解除（通知なし） |
| POST | `/api/scenarios` | 新規シナリオ。分類は `genre_tags` のみ（省略時は空配列）。語彙は `js/scenario-tags.js`。廃止列（`stage`, `place_format_tags`, `motif_tags`, `ho_format_tags`, `caution_tags`）を送ると 400 |
| PATCH | `/api/scenarios?id=eq.<id>` | 汎用 PATCH。`genre_tags` を含むとき Worker が同語彙で検証。廃止列は受け付けず保存しない |
| GET | `/api/me` | ログイン本人の連携状態（下記「プレイヤー自己連携」） |
| POST | `/api/me/link` | 名簿の自分の行へ自己連携（下記） |
| POST | `/api/feedback` | バグ報告・要望（下記「バグ報告・要望」） |

本人解決は次の順で行う（Auth UUID と Discord snowflake を直接比較しない）:

1. `players.user_id = auth.users.id`（Auth UUID）
2. 未連携なら `players.discord_id = Discord snowflake` で検索し、見つかれば `user_id` を自動連携

どちらでも解決できない JWT は、所有者必須の API で 403 になる。

---

## バグ報告・要望・権利依頼

SQL: [`sql/feedback-reports-2026-12.sql.md`](./sql/feedback-reports-2026-12.sql.md)。Web: [`feedback/index.html`](../feedback/index.html)。

### `POST /api/feedback`

| 項目 | 内容 |
|------|------|
| 認証 | 不要（未ログイン投稿可）。名簿連携済みの認証があれば `player_id` を記録し、無ければ `player_id` は null |
| ボディ | `{ "kind": "bug" \| "request" \| "other" \| "rights", "title": string, "body": string, "contact"?: string }`。`title` は trim 後 1〜100 字、`body` は trim 後 1〜4000 字、`contact` は任意で最大200字。範囲外は **400**（切り詰めない）。`player_id` は受け付けない |
| 連投 | 同一 `player_id`（未ログインは送信元IPのSHA-256ハッシュ）の直近 10 分以内が 3 件以上なら **429**。IPアドレス自体は保存しない |
| 成功 | **201** `{ "ok": true, "id": number }` |
| テーブル未作成等 | **503** `{ "error": "現在、バグ報告・要望の受付を一時停止しています。…" }`（他 API へ波及しない） |

### 管理 API（共有シークレット）

Bearer 不要。`X-Feedback-Admin-Token` を Worker の `FEEDBACK_ADMIN_TOKEN` と定数時間比較。env 未設定は管理のみ **503**（投稿 API は利用可）。不一致は **401**。

| Method | Path | 内容 |
|--------|------|------|
| GET | `/api/feedback/admin` | クエリ `status`（任意、省略時 `open` のみ）、`limit`（既定 50、最大 200）。**200** `{ "ok": true, "reports": [{ id, kind, title, body, player_id, player_name, contact, status, created_at, updated_at }] }`（新しい順）。テーブル未作成は **503** |
| PATCH | `/api/feedback/admin` | `{ "id": number, "status": "open" \| "in_progress" \| "done" \| "wontfix" }`。不正 status は **400**、無い ID は **404**。成功 `{ "ok": true, "id", "status" }` |

`feedback_reports` は汎用 PATCH/DELETE ホワイトリストに含めない。anon / authenticated からの直接 SELECT ポリシーはない。

---

## プレイヤー自己連携

ホームの未連携バナーなど、ログイン後に名簿へ紐づけるための正本 API。  
Web 実装: [`js/home.js`](../js/home.js) の `resolvePlayerLinkBanner`。

### Discord ID の解決順（Worker）

`resolveDiscordIdForRequest` は次の順で Discord snowflake を求める:

1. Auth ユーザーメタデータ（`user_metadata` / identities）
2. Bearer JWT ペイロード内のメタデータ
3. Supabase Auth Admin API（Service Role）
4. リクエストの `X-Discord-Provider-Token` ヘッダ、または `POST /api/me/link` ボディの `provider_token` で Discord `GET /users/@me`

フロントは OAuth 直後の `session.provider_token` をヘッダ／ボディに渡せる。

### `GET /api/me`

| 項目 | 内容 |
|------|------|
| 認証 | Bearer JWT **必須**（未ログインは 401） |
| 任意ヘッダ | `X-Discord-Provider-Token`（Discord ID 補完用） |

成功レスポンス（200）の例:

```json
{
  "linked": false,
  "player": null,
  "discord_id": "123456789012345678",
  "auth_user_id": "<auth.users.id>",
  "claimable_players": [
    { "player_id": "...", "player_name": "...", "discord_id": "", "user_id": null }
  ]
}
```

- `linked: true` のとき `player` は名簿行、`claimable_players` は空配列
- `linked: false` のとき `claimable_players` は `user_id` 未設定の名簿（Discord 一致行を先頭）
- サーバー側で Discord 一致が見つかれば `resolveCallerPlayerId` により自動で `user_id` 連携しうる

### `POST /api/me/link`

| 項目 | 内容 |
|------|------|
| 認証 | Bearer JWT **必須** |
| ボディ | `{ "player_id": "<必須>", "provider_token": "<任意>" }` |
| 任意ヘッダ | `X-Discord-Provider-Token`（ボディの token と同等） |

成功（200）: `{ "linked": true, "player": { ... } }`

主なエラー:

| HTTP | 条件 |
|------|------|
| 400 | JSON 不正 / `player_id` 欠落 / Discord ID 取得失敗 |
| 401 | 未認証 |
| 403 | 対象行が別 Auth / 別 Discord に既に紐づいている |
| 404 | 対象 `player_id` が存在しない |
| 409 | 自分が別プレイヤーへ既連携、または自分の Discord が別行に登録済み |

---

## 年末人気投票（セリフ2段階目・結果）

SQL: [`sql/vote-quote-stage2-2026-12.sql.md`](./sql/vote-quote-stage2-2026-12.sql.md)。既存1段階目は [`sql/vote.sql`](./sql/vote.sql)。

| Method | Path | 認証 | 公開条件 |
|--------|------|------|----------|
| GET | `/api/vote/quotes/candidates` | 任意 | **2026-12-28T07:30+09:00** 以降。それ以前は **403**。`approved=true` の候補のみ。応答 `{ year, items: [{ id, body, character_id, character_name, character_image_url }] }`（投稿者情報なし） |
| GET | `/api/vote/quotes/ballot/me` | Bearer + 名簿連携 | 候補公開以降。**403**（未連携）。応答 `{ year, quote_id }`（未投票は `null`） |
| POST | `/api/vote/quotes/ballot` | Bearer + 名簿連携 | **2026-12-28T07:30+09:00** 〜 **2026-12-31T23:59:59+09:00**。ボディ `{ quote_id }`。1人1票・再投票で上書き（upsert）。期間外 **403** |
| GET | `/api/vote/results` | 任意 | **2027-01-01T00:00+09:00** 以降。それ以前は **403**。キャラ・シナリオは順位点（1位3・2位2・3位1）と票数、NPC はシナリオ名＋NPC名の集計、セリフは票数順。投票者情報なし |

時刻の上書き（任意）: `VOTE_QUOTE_CANDIDATES_START` / `VOTE_QUOTE_BALLOT_END` / `VOTE_RESULTS_START` / `VOTE_YEAR`。

---

## 作成通知（管理者向け Discord）

主要リソースの **POST（新規作成）成功時**に、管理者へ Discord 通知する（応答本体は従来どおり。通知は `waitUntil` で非同期）。

| 対象 | 経路 |
|------|------|
| キャラクター | `POST /api/character_full` |
| シナリオ | `POST /api/scenarios`（分類6列は `js/scenario-tags.js` の語彙で Worker が検証） |
| 卓 | `POST /api/runs` |
| セッション | `POST /api/sessions` |
| 募集 | `POST /api/recruitments` |
| なりきりチャット | `POST /api/posts` |
| 感想 | `POST /api/impressions` |

メッセージ内容: 種別・名前（タイトル）・追加者（プレイヤー名と ID）・詳細 URL（ある場合）。

### 感想（impressions）

| Method | Path | 認証 | 内容 |
|--------|------|------|------|
| GET | `/api/impressions?run_id=` | 認証任意 | 卓の感想。閲覧は公開です。 |
| GET | `/api/impressions?scenario_id=` | 認証任意 | シナリオの感想。閲覧は公開です。`runs` メタ付き |
| GET | `/api/impressions/feed` | 認証任意 | 一覧用フィード。任意で `scenario_id` / `author_player_id` / `limit`（最大100） |
| POST | `/api/impressions` | Bearer + 名簿連携 | `{ run_id?, scenario_id?, body, is_spoiler? }`。卓ありは `run_id`、卓なし（部活外等）は `scenario_id` のみ。既定 `is_spoiler=true`。作成通知あり |

閲覧は公開です。画面: `impressions/index.html`。SQL: [`sql/impressions.sql`](./sql/impressions.sql)。

環境変数:

| キー | 内容 |
|------|------|
| `CREATE_NOTIFY_PLAYER_ID` | 通知先 players.player_id（省略時 `p-001`） |
| `CREATE_NOTIFY_ENABLED` | `"false"` / `"0"` で無効化 |
| `DISCORD_USE_TEST_WEBHOOK` | `"true"` のとき実 DM せず `DISCORD_TEST_WEBHOOK_URL` へプレビュー |
| `DISCORD_BOT_TOKEN` | 本番 DM に必要（宛先の `discord_id` は名簿から取得） |

---

## セッションルーム（Issue #7 / #19）

SQL: [`sql/session-room-2026-12.sql.md`](./sql/session-room-2026-12.sql.md)。既適用の DB へ公開範囲を足す差分は [`sql/session-dice-visibility-2026-12.sql.md`](./sql/session-dice-visibility-2026-12.sql.md)（2026-12-08 にユーザーが Supabase Dashboard で適用）。通常文の秘匿（`secret_chat`）は [`sql/session-secret-chat-2026-12.sql.md`](./sql/session-secret-chat-2026-12.sql.md)（2026-12-09 にユーザーが Supabase Dashboard で適用）。未適用でも既存の部屋機能は動き、`secret_chat` の投稿と、その行を含む取得だけが失敗し得る。  
同期の配信は Supabase Realtime（自作 WS / Durable Objects なし）。書込は Worker（Service Role）経由。クライアント直 INSERT は RLS で不可。  
命名・権限は決定版定義（`issue-7-spec.md`）に統一。

共通条件:

- Bearer JWT + 名簿連携（`resolveCallerPlayerId`）必須
- ロールは `getRoomRole` → `'gm' | 'pl' | null`。capability 表で判定。観戦不可
- `session_rooms.status === 'closed'` または `runs.status === 'done'` のとき書込系は 409。closed は終端（再開なし）
- done の卓では部屋を新規作成しない（ensure は 409）
- 秘匿ダイス結果は `session_message_secrets`（jsonb）に分離。`visibility` が `gm` / `selected` のときだけ別表。範囲外の JSON には `dice_result` / `visibility` / `visible_to_player_ids` をキーごと載せない。見られるのは GM・振った本人・開示先。終了後も同じ
- 通常文も同じ公開範囲。`gm` / `selected` は `kind=secret_chat`。本文は `session_message_secrets.body` のみで、公開行の `body` は NULL。範囲外の JSON には `body` / `visibility` / `visible_to_player_ids` をキーごと載せない。見られる人は secret_dice と同じ（`can_view_session_message_secret`）。終了後も同じ。資料（document）は対象外。発言上限は 2000 字のまま
- シーン一覧の `image_key` / `image_url` は Worker API では GM に全件、PL には現在シーンのみ（公開 r2.dev URL。推測不能キーで担保）。authenticated の直接 SELECT と Realtime の `session_scenes` は GM のみ（PL は 0 行）。PL の背景は `session_rooms.current_scene_image_key` から組み立てる
- シーン画像の書込は `POST`/`DELETE` `/api/session-scenes/image` のみ。認可→検証→R2 put→DB→旧削除。DB 失敗時は新オブジェクトを巻き戻す
- 進行中のメッセージ取得は `kind=system` を返さない。`include_system=1` は closed 時のみ
- 発言（chat）本文上限 2000 字。超過は 400（切り捨てない）
- 発言者（`sender_character_id` / `speaker_label`）はクライアント指定可。`sender_player_id` のみサーバー固定

| Method | Path | 内容 |
|--------|------|------|
| POST | `/api/session-rooms/ensure` | `{ run_id }`。無ければ Room + 初期シーン「本編」＋ statuses スナップショット。done は新規作成せず 409 |
| GET | `/api/session-rooms?run_id=` または `?id=` | 既存ルームのスナップショット。未作成は 404。`board_images`（参加者全員・URL 付き）と `spotlight`（表示中のみ `{ id, title, image_url }`、なければ null）と `panels` と `audio` を同梱。`panels` は open の部屋だけ。PL には `visible` のパネルだけ（非表示は行ごと省き、URL・タイトル・説明文・キーを含めない）。GM は非表示も含む。画像キーは返さない。`audio` は `{ bgm_tracks, se_tracks, bgm, se_event }`。音源キーは返さない。掲示・パネル・音源の表が未作成の環境ではその項目は空で、部屋の既存項目は返す |
| POST | `/api/session-rooms/close` | GM のみ。`{ room_id }`。`status=closed`。表示中の直接アップロード分は R2 を削除しスポット列をクリア（失敗しても close は成功）。パネルと音源の DB 行と R2 も削除し、再生列は戻す。R2 削除の失敗で close は失敗しない。closed のスナップショットにパネルは含まれない |
| POST | `/api/session-rooms/switch-scene` | GM のみ。`{ room_id, scene_id }`。RPC `switch_session_scene`（原子） |
| GET | `/api/session-scenes?room_id=` | シーン一覧（PL は現在シーンのみ）。各行に `image_key` と組み立てた `image_url` |
| POST | `/api/session-scenes` | GM のみ。`{ room_id, name, sort_order? }`（image_key はここでは受け付けない） |
| POST | `/api/session-scenes/image` | GM・open のみ。multipart `room_id`/`scene_id`/`file`。PNG/JPEG/WebP・圧縮後 10MB。キー `scenes/<room>/<scene>/<uuid>.<ext>`。201 `{ scene_id, image_key, image_url }`。汎用 `/api/upload` は使わない |
| DELETE | `/api/session-scenes/image?room_id=&scene_id=` | GM・open のみ。`image_key` を NULL にし旧 R2 オブジェクトを削除 |
| PATCH | `/api/session-scenes?id=` | GM のみ。名前 / 並び（image_key は受け付けない。専用 image エンドポイントを使う）。`bgm_action`（`keep` / `play` / `stop`）と `bgm_track_id` と `se_track_id` は `edit_audio`。`play` は部屋の BGM 曲が必要。`keep` / `stop` の `bgm_track_id` は null |
| DELETE | `/api/session-scenes?id=` | GM のみ。現在シーン削除時は最小 sort_order へ自動移動＋隠し system（残り無しは NULL）。削除成功後に旧 `image_key` の R2 も削除 |
| GET | `/api/session-messages?room_id=` | ログ。`latest=1`（最新 N・未指定時の既定） / `latest=0`（先頭から昇順・Issue #11） / `before_seq`（過去方向） / `after_seq`（前方追従） / `message_id`（その1件） / `limit`（上限 500） / `include_system`（closed のみ） / `kinds`（カンマ区切りの kind フィルター、例 `dice,secret_dice`。判定のみに `secret_chat` は含めない）。`after_seq` と `before_seq`／`latest=1` は排他。秘匿（secret_dice の結果、secret_chat の本文）は GM・投稿者本人・開示先だけ。終了後も公開範囲は維持。document は title のみ |
| POST | `/api/session-messages` | 参加者。`kind=chat|document`（dice / secret_dice は専用エンドポイント。secret_chat はクライアントが送る kind ではなく、chat の visibility からサーバーが付ける）。chat は `visibility` が `all`（省略時）なら従来の `kind=chat`。`gm` / `selected` は `kind=secret_chat`（本文は secrets のみ。公開行の body は NULL）。`selected` の検証はダイスと同じ `invalid_visibility`。document は title/body を別表へ対で保存し、visibility は見ない。任意の `client_nonce` は文字列かつ 128 字以内だけを見て、そのまま保存する。権限判定には使わない |
| POST | `/api/session-dice-rolls` | 参加者（GM / PL）。`{ room_id, command, visibility?, visible_to_player_ids?, sender_character_id?, speaker_label? }`。`visibility` は `all`（省略時）/ `gm` / `selected`。`selected` は開示先 1 件以上かつ全員が参加者。不正は 400 `invalid_visibility` で行を作らない。`all` は `kind=dice`、`gm` / `selected` は `kind=secret_dice`（結果は secrets のみ）。版は卓シナリオから自動決定。エラー時は理由コード（`parse_error` / `unknown_placeholder` / `edition_unresolved` / `limit_exceeded` / `invalid_visibility`）付き 400 で行を作らない |
| GET | `/api/session-message-documents?message_id=` | 資料本文。参加者のみ（closed 後も可） |
| PATCH | `/api/session-room-statuses` | `{ room_id, character_id, label, value }`。membership 必須。GM=全キャラ、PL=自キャラ。値はクランプしない |
| POST | `/api/session-panels` | GM・open のみ（`edit_panels`）。multipart `room_id` / `title?` / `description?` / `file`。形式はシーン画像と同じ（PNG/JPEG/WebP、圧縮後 10MB、長辺 2560）。キー `panels/<room>/<uuid>.<ext>`。初期位置は x=35, y=35, 幅 30%。z_order は現在の最大+1。30枚超過は 400 `Panel limit reached`。201 `{ panel }`。掲示画像をパネルとしては置かない |
| PATCH | `/api/session-panels` | GM・open のみ。JSON `{ room_id, panel_id, x_pct?, y_pct?, width_pct?, z_order?, visible?, title?, description? }`。位置と幅はステージ内にクランプ。タイトル 100 字、説明文 500 字。超過は切り捨てず 400。closed は 409 |
| DELETE | `/api/session-panels` | GM・open のみ。JSON `{ room_id, panel_id }`。行と R2 を削除。R2 失敗は成功扱い |
| POST | `/api/session-audio-tracks` | GM・open のみ（`edit_audio`）。multipart `room_id` / `kind`（`bgm` または `se`） / `title?` / `file`。mp3 / ogg / m4a / wav。変換しない。20MB 超は 413。kind ごとに 21 件目は 400 `Audio track limit reached`。キー `audio/<room>/<uuid>.<ext>`。201 `{ track: { id, kind, title, audio_url, created_at } }`。キーは返さない |
| PATCH | `/api/session-audio-tracks` | GM・open のみ。JSON `{ room_id, track_id, title }`。タイトルは 100 字まで。超過は切り捨てず 400。空は許す |
| DELETE | `/api/session-audio-tracks` | GM・open のみ。JSON `{ room_id, track_id }`。行と R2 を削除。再生中の BGM なら停止する。シーンの参照は null に戻す（BGM 参照を外すシーンの `bgm_action` は `keep`）。R2 失敗は成功扱い |
| POST | `/api/session-rooms/bgm` | GM・open のみ。`{ room_id, action: "play" \| "stop" \| "pause", track_id? }`。`stop` は曲なし。`pause` は現在位置を `bgm_base_position_sec` に書いて `bgm_playing` を false。同じ曲の `play` は一時停止中ならその位置から、別の曲は 0 から。再生中の同じ曲への `play` は状態を変えない |
| POST | `/api/session-rooms/se` | GM・open のみ。`{ room_id, track_id }`。SE を 1 回分の新しい `se_event_id` で発火する |
| POST | `/api/session-board-images` | GM・open のみ（`edit_board`）。multipart `room_id` / `title?` / `file`。PNG/JPEG/WebP・10MB。キー `board/<room>/<uuid>.<ext>`。30件超過は 400 `Board image limit reached`。201 `{ board_image: { id, title, image_url, sort_order } }` |
| PATCH | `/api/session-board-images` | GM・open のみ。JSON `{ room_id, board_image_id, title }`。タイトルは 100 字まで |
| DELETE | `/api/session-board-images` | GM・open のみ。JSON `{ room_id, board_image_id }`。行と R2 を削除。表示中の掲示画像ならスポットも終了。R2 削除失敗は成功扱い |
| POST | `/api/session-rooms/spotlight` | GM・open のみ（`spotlight`）。`{ room_id, board_image_id }` で開始、`{ room_id, clear: true }` で終了。メッセージは作らない。掲示由来の終了では R2 を消さない |
| POST | `/api/session-rooms/spotlight-image` | GM・open のみ。multipart `room_id` / `file` / `title?` / `add_to_board?`（`"1"` で掲示にも追加）。キー `spotlight/<room>/<uuid>.<ext>`。直接アップロード分は終了・差し替え・close で R2 を削除 |

卓を `PATCH /api/runs` で `status=done` にしたとき、対応 Room を `closed` にする（再オープンはしない）。直接アップロードのスポットが残っていれば、その R2 削除と列クリアも試みる。

掲示とスポットの SQL は [`sql/session-board-spotlight-2026-12.sql.md`](./sql/session-board-spotlight-2026-12.sql.md)（2026-12-08 にユーザーが Supabase Dashboard で適用）。パネルの SQL は [`sql/session-room-panels-2026-12.sql.md`](./sql/session-room-panels-2026-12.sql.md)（2026-12-09 にユーザーが Supabase Dashboard で適用）。BGM・SE の SQL は [`sql/session-audio-2026-12.sql.md`](./sql/session-audio-2026-12.sql.md)（2026-12-09 にユーザーが Supabase Dashboard で適用）。未適用でも既存の部屋 API は動き、音源の新しいエンドポイントだけが失敗する。

Realtime（クライアント向けメモ）: `session_rooms` / `session_scenes` / `session_messages` / `session_room_statuses` / `session_room_board_images` / `session_room_panels` / `session_room_audio_tracks` を JWT + `room_id` フィルタで購読。スポットと BGM・SE の再生状態は `session_rooms` の列変更として届く（メッセージ行は作らない）。パネルと音源行の変更も `session_rooms.updated_at` を更新し、合図のあとスナップショットを再取得する（ドラッグ中の連続同期はしない）。非表示パネルは PL の SELECT に含まれない。`session_message_secrets` と `session_message_documents` は Publication に載せない。system 行は RLS で authenticated SELECT から除外。

---

## 公開シナリオ API（ログイン不要・静的サイト向け）

実装: [`worker/public-scenarios.cjs`](../worker/public-scenarios.cjs)（ルーティングは [`worker/index.js`](../worker/index.js) で汎用 `OPTIONS` より前）。

| 項目 | 内容 |
|------|------|
| 認証 | 不要。`Authorization` が付いていても無視する |
| DB | Service Role（`sbServiceFetch`）。列は下記ホワイトリストのみ `select` し、返却前にも同じキーだけ `pick` する |
| CORS | `Origin: https://fctzs-static.daruji.workers.dev` と**完全一致**のときだけ `Access-Control-Allow-Origin` にそのオリジン。常に `Vary: Origin`。他オリジン・Origin なしでは CORS 許可ヘッダを付けない（既存 `/api/*` の `*` CORS は変更しない） |
| OPTIONS | 上記許可オリジンのみ `Access-Control-Allow-Methods: GET, OPTIONS` / `Access-Control-Allow-Headers: Content-Type` で **204** |
| その他メソッド | **405** `{ "error": "Method not allowed" }` |

### `GET /api/public/scenarios`

全件配列。並びは `updated_at.desc`（部サイト一覧と同じ）。クエリでの絞り込みは受け付けない。

返却列（各要素）: `id`, `title`, `author`, `system`, `description`, `notes`, `official_url`, `trend_story_chaos`, `trend_avatar_clear`, `trend_harmony_active`, `min_players`, `max_players`, `play_time_minutes`, `lost_rate`, `genre_tags`, `updated_at`

**返さない列（例）**: `stage`, `place_format_tags`, `motif_tags`, `ho_format_tags`, `caution_tags`, `discord_id`, `user_id`, `image_url`（R2 カバー）, 連絡先

### `GET /api/public/scenarios/:id`

上記列に加え `og_image_url`（公式 `official_url` の HTML から Worker が `og:image` を取得。失敗時は `null`）。存在しなければ **404** `{ "error": "Not found" }`。`:id` が空・過長・不正なら **400**。

任意 URL パラメータでの OGP 取得は不可（SSRF 対策）。`official_url` が無い・`http`/`https` 以外なら取得せず `og_image_url: null`。

### `GET /api/public/scenarios/:id/cover`

`{ "id": "<id>", "og_image_url": "<url|null>" }` のみ。シナリオが無ければ **404**。OGP 取得条件は詳細と同じ。

### OGP 取得の制約

- タイムアウト（例 3 秒）、本文は最大 512KB まで読み取り（超過分は打ち切り、その範囲で `og:image` を抽出）、`Content-Type` に `text/html` または `application/xhtml+xml` を含むとき解析
- リダイレクトは追従。最終 URL も `http`/`https` であること
- 結果は Cache API（`caches.default`）で、**リクエストのオリジン**上の `/_og-image-cache?url=<encodeURIComponent(official_url)>` をキーにキャッシュ（成功は長 TTL、失敗 `null` は短 TTL）。オリジンが取れない環境（単体テスト等）やキャッシュ API が無い環境ではキャッシュをスキップ

---

## 互換のために残すレガシー入口

`/api/character_skill_list`（Web キャラ詳細）、`/api/character_full`（作成）など。  
`/api/scenario_list`・`/api/session_list`・`/api/character_details` は **410 Gone**。  
一覧ビュー DROP: [`sql/drop-legacy-list-views-2026-07.sql.md`](./sql/drop-legacy-list-views-2026-07.sql.md)。  
キャラ詳細ビュー DROP: [`sql/drop-character-detail-views-2026-07.sql.md`](./sql/drop-character-detail-views-2026-07.sql.md)。

---

## レスポンス方針（Flutter 移行配慮）

- 成功: JSON 配列またはオブジェクト（画面ごとに既存形を維持）
- 失敗: HTTP ステータス + `{ "error": "..." }` または PostgREST 原文
- 一覧は列限定。詳細は `id` 指定時に広い select を許す経路がある
