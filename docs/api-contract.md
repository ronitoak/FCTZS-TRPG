# Worker API 契約（Web / Flutter 共通正本）

最終更新: 2026-12-07  
実装: [`worker/index.js`](../worker/index.js)  
静的契約テスト: [`tests/contracts.test.cjs`](../tests/contracts.test.cjs)

## 基本

| 項目 | 内容 |
|------|------|
| Base URL | `https://fctzs-trpg.daruji.workers.dev`（`FCTZS_API_BASE` で変更可） |
| 形式 | JSON |
| CORS | `Access-Control-Allow-Origin: *`。許可ヘッダに `Authorization` / `Content-Type` / `X-Discord-Provider-Token` |
| GET | 認証任意（付けると利用者 JWT が PostgREST へ転送される）。`GET /api/me` は例外で Bearer 必須 |
| POST / PATCH / DELETE | 原則として**有効な Bearer JWT 必須**（Auth API で実検証） |
| Discord Interaction | `/api/interactions` のみ Ed25519。Bearer 不要。スラッシュコマンド `/session` は名簿連携済みの卓GM・参加PLだけが開催回を追加し、卓詳細と同じくその日の昼・夜を × にする。終了済み卓は候補に出さない。結果はチャンネルに表示する |
| 卓チャンネル | `POST /api/runs` の `create_discord_channel: true`、または `POST /api/runs/discord-channel`。完結時の閲覧専用・削除は `POST /api/runs/discord-channel/access`。サーバー ID は Secret `DISCORD_GUILD_ID`。チャンネル ID は `runs.discord_channel_id` |

所有権の最終防衛線は Supabase RLS。Worker は募集・応募・予定などで `player_id` を JWT から上書きする。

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
| 6 | GET | `/api/characters` | キャラ一覧（列限定） |
| 6b | GET | `/api/character_status_params?character_id=` | 汎用ステータス／パラメータ行（Issue #6）。書込は POST upsert / DELETE 洗替。作成時は `POST /api/character_full` の `status_params` |
| 6c | GET | `/api/session-rooms?run_id=` | セッションルーム復元（Issue #7/#19）。Bearer + 名簿連携必須。参加者のみ。秘匿結果は GM 応答にだけ付く |
| 7 | GET | `/api/comments/recent/with_names` | 最近コメント。失敗時は `/api/comments/recent` |
| 8 | GET | `/api/schedule_match` | 複数人の予定照合（全員空き／不可／調整中） |
| 9 | GET | `/api/schedule_free` | 特定日に空いている人（名簿全員・昼/夜） |
| 10 | GET | `/api/impressions/recent` | トップ向け新着感想。ネタバレ本文は `body: null` |
| 11 | GET | `/api/schedule_input_status` | 表示月の入力状況（未入力／入力済／入力完了） |

クエリは PostgREST 風（`id=eq...`, `order=...`）を Worker が中継する画面がある。新規クライアントは **パス＋必要最小限の query** に留める。

---

## 書込み（Web 安定後に1機能だけ移植）

| Method | Path | 注意 |
|--------|------|------|
| POST | `/api/comments` | author はサーバー側で上書きしうる |
| POST | `/api/recruitments` | `owner_player_id` はサーバー解決。`min_count` / `target_count` / `deadline` / `selection_mode`（`first_come`\|`lottery`）必須系 |
| POST | `/api/recruitments/draw` | 募集主のみ。抽選募集の抽選実行（`{ recruitment_id }`） |
| POST | `/api/recruitment_applicants` | `player_id` はサーバー解決。先着は満員・期限切れで 409 |
| POST | `/api/player_availability` | 自分の `player_id` のみ |
| POST | `/api/player_availability/session_block` | 卓メンバー検証後に参加者予定を NG |
| POST | `/api/upload` | multipart。画像 MIME / 5MB / type 制限。任意の `replace_url`（自バケットの旧公開URL）があれば put 成功後に旧オブジェクトを削除（`_default/` は除外）。応答 `{ url, replaced }` |
| PATCH | `/api/player_profiles/external_passed` | 認証不要。対象プレイヤーの部活外通過履歴を追加・削除する共同編集用 |
| GET | `/api/scenario_interests?scenario_id=` | `{ interested, count }`。interested はログイン本人のみ |
| POST | `/api/scenario_interests` | `{ scenario_id }`。新規ON時のみ GM可能者へ Discord DM |
| DELETE | `/api/scenario_interests?scenario_id=` | 本人の気になる解除（通知なし） |
| GET | `/api/me` | ログイン本人の連携状態（下記「プレイヤー自己連携」） |
| POST | `/api/me/link` | 名簿の自分の行へ自己連携（下記） |

本人解決は次の順で行う（Auth UUID と Discord snowflake を直接比較しない）:

1. `players.user_id = auth.users.id`（Auth UUID）
2. 未連携なら `players.discord_id = Discord snowflake` で検索し、見つかれば `user_id` を自動連携

どちらでも解決できない JWT は、所有者必須の API で 403 になる。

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

## 作成通知（管理者向け Discord）

主要リソースの **POST（新規作成）成功時**に、管理者へ Discord 通知する（応答本体は従来どおり。通知は `waitUntil` で非同期）。

| 対象 | 経路 |
|------|------|
| キャラクター | `POST /api/character_full` |
| シナリオ | `POST /api/scenarios` |
| 卓 | `POST /api/runs` |
| セッション | `POST /api/sessions` |
| 募集 | `POST /api/recruitments` |
| なりきりチャット | `POST /api/posts` |
| 感想 | `POST /api/impressions` |

メッセージ内容: 種別・名前（タイトル）・追加者（プレイヤー名と ID）・詳細 URL（ある場合）。

### 感想（impressions）

| Method | Path | 認証 | 内容 |
|--------|------|------|------|
| GET | `/api/impressions?run_id=` | 認証任意（ゲスト可） | 卓の感想全件。`can_view_all: true`。`can_post` は名簿連携時のみ true |
| GET | `/api/impressions?scenario_id=` | 認証任意（ゲスト可） | シナリオの感想全件（卓あり／卓なし）。`runs` メタ付き |
| GET | `/api/impressions/feed` | 認証任意（ゲスト可） | 一覧用フィード。任意で `scenario_id` / `author_player_id` / `limit`（最大100） |
| GET | `/api/impressions/recent` | 認証任意（ゲスト可） | トップ向け最新感想。`limit` 既定5・最大20。`is_spoiler=true` のとき `body` は必ず `null`。本文は感想ページ（`/api/impressions` / feed）でのみ返す |
| POST | `/api/impressions` | Bearer + 名簿連携 | `{ run_id?, scenario_id?, body, is_spoiler? }`。卓ありは `run_id`、卓なし（部活外等）は `scenario_id` のみ。既定 `is_spoiler=true`。作成通知あり |

閲覧は公開。ネタバレ本文のワンクッションは画面側（`is_spoiler`）。投稿だけ Discord ログインと名簿連携が必要。画面: `impressions/index.html`。SQL: [`sql/impressions.sql`](./sql/impressions.sql)。

### 年末人気投票（vote）

画面: `vote/index.html`（公開URL `/vote/`）。トップの赤帯からリンクする。ナビへの掲載と `VOTE_ENFORCE_WINDOW=true` は未実施。SQL: [`sql/vote.sql`](./sql/vote.sql)。

| Method | Path | 認証 | 内容 |
|--------|------|------|------|
| GET | `/api/vote` | 任意 | `{ year, starts_at, ends_at, open, character_votes: 3, scenario_votes: 3 }`。案内期間は 2026-12-01 12:00〜2026-12-31 12:00（JST） |
| GET | `/api/vote/me` | Bearer + 名簿連携 | 自分の投票とセリフ投稿 |
| POST | `/api/vote` | Bearer + 名簿連携 | `{ character_ids: [0〜3件], scenario_ids: [0〜3件] }`。同一対象の重ね票不可。キャラかシナリオを1つ以上。上書き可。ナビ非公開中は期間外でも受付 |
| POST | `/api/vote/quotes` | Bearer + 名簿連携 | `{ body }`。件数無制限。最大2000文字。ナビ非公開中は期間外でも受付 |

Worker 変数: `VOTE_START` / `VOTE_END`（ISO日時）、`VOTE_YEAR`。期間を厳密にするときだけ `VOTE_ENFORCE_WINDOW=true`。`VOTE_FORCE_OPEN=true` は期間強制時の上書き。

環境変数:

| キー | 内容 |
|------|------|
| `CREATE_NOTIFY_PLAYER_ID` | 通知先 players.player_id（省略時 `p-001`） |
| `CREATE_NOTIFY_ENABLED` | `"false"` / `"0"` で無効化 |
| `DISCORD_USE_TEST_WEBHOOK` | `"true"` のとき実 DM せず `DISCORD_TEST_WEBHOOK_URL` へプレビュー |
| `DISCORD_BOT_TOKEN` | 本番 DM に必要（宛先の `discord_id` は名簿から取得） |

---

## セッションルーム（Issue #7 / #19）

SQL: [`sql/session-room-2026-12.sql.md`](./sql/session-room-2026-12.sql.md)。Dashboard 適用後に Worker をデプロイする。  
同期の配信は Supabase Realtime（自作 WS / Durable Objects なし）。書込は Worker（Service Role）経由。クライアント直 INSERT は RLS で不可。  
命名・権限は決定版定義（`issue-7-spec.md`）に統一。

共通条件:

- Bearer JWT + 名簿連携（`resolveCallerPlayerId`）必須
- ロールは `getRoomRole` → `'gm' | 'pl' | null`。capability 表で判定。観戦不可
- `session_rooms.status === 'closed'` または `runs.status === 'done'` のとき書込系は 409。closed は終端（再開なし）
- done の卓では部屋を新規作成しない（ensure は 409）
- 秘匿ダイス結果は `session_message_secrets`（jsonb）に分離。非 GM の JSON に `dice_result` キーを載せない
- シーン一覧の `image_key` は GM に全件、PL には現在シーンのみ
- 進行中のメッセージ取得は `kind=system` を返さない。`include_system=1` は closed 時のみ
- 発言（chat）本文上限 2000 字。超過は 400（切り捨てない）
- 発言者（`sender_character_id` / `speaker_label`）はクライアント指定可。`sender_player_id` のみサーバー固定

| Method | Path | 内容 |
|--------|------|------|
| POST | `/api/session-rooms/ensure` | `{ run_id }`。無ければ Room + 初期シーン「本編」＋ statuses スナップショット。done は新規作成せず 409 |
| GET | `/api/session-rooms?run_id=` または `?id=` | 既存ルームのスナップショット。未作成は 404 |
| POST | `/api/session-rooms/close` | GM のみ。`{ room_id }`。`status=closed` |
| POST | `/api/session-rooms/switch-scene` | GM のみ。`{ room_id, scene_id }`。RPC `switch_session_scene`（原子） |
| GET | `/api/session-scenes?room_id=` | シーン一覧（PL は現在シーンのみ） |
| POST | `/api/session-scenes` | GM のみ。`{ room_id, name, sort_order? }`（image_key 更新は #10） |
| PATCH | `/api/session-scenes?id=` | GM のみ。名前 / 並び（image_key は受け付けない） |
| DELETE | `/api/session-scenes?id=` | GM のみ。現在シーン削除時は最小 sort_order へ自動移動＋隠し system（残り無しは NULL） |
| GET | `/api/session-messages?room_id=` | ログ。`after_seq` / `limit` / `include_system`（closed のみ）。秘匿は GM のみ結果付き。document は title のみ |
| POST | `/api/session-messages` | 参加者。`kind=chat|document`（dice は #8）。document は title/body を別表へ対で保存 |
| GET | `/api/session-message-documents?message_id=` | 資料本文。参加者のみ（closed 後も可） |
| PATCH | `/api/session-room-statuses` | `{ room_id, character_id, label, value }`。membership 必須。GM=全キャラ、PL=自キャラ。値はクランプしない |

卓を `PATCH /api/runs` で `status=done` にしたとき、対応 Room を `closed` にする（再オープンはしない）。

Realtime（クライアント向けメモ）: `session_rooms` / `session_scenes` / `session_messages` / `session_room_statuses` を JWT + `room_id` フィルタで購読。`session_message_secrets` と `session_message_documents` は Publication に載せない。system 行は RLS で authenticated SELECT から除外。

## スケジュール（ゲスト閲覧可）

認証任意の GET。名簿と `player_availability` は公開 SELECT。Web: `schedule/index.html`。

### `GET /api/schedule_match`

複数プレイヤーの予定を AND 照合する。既存クライアント向けにキー付きオブジェクトを返す。

| 項目 | 内容 |
|------|------|
| Query | `player_ids`（カンマ区切り、1〜100件）、`start_date` / `end_date`（`YYYY-MM-DD`） |
| 400 | `player_ids required` / `valid start_date and end_date required` / `player_ids must contain 1 to 100 values` |

成功キー: `{date}_{afternoon|night}`。値は `{ color, symbol, label }`（調整中は `maybe_players` もある）。`ng` は「不可あり」。行なしと `none`（画面上の `-`）は「未入力」。`ok` / `maybe` だけが揃った場合は全員空きまたは調整中。

### `GET /api/schedule_free`

特定日について名簿全員を昼・夜に振り分ける。空きは `ok`、調整中は `maybe`。`ng` と未入力（`none` 含む）は別グループ。

| 項目 | 内容 |
|------|------|
| Query | `date`（`YYYY-MM-DD`、必須） |
| 400 | `valid date required` |
| 502 | 名簿または予定の JSON が不正 |

成功（200）の例:

```json
{
  "date": "2026-09-19",
  "afternoon": {
    "ok": [{ "player_id": "p-001", "player_name": "一郎" }],
    "maybe": [],
    "ng": [],
    "unset": [{ "player_id": "p-002", "player_name": "二郎" }]
  },
  "night": {
    "ok": [{ "player_id": "p-001", "player_name": "一郎" }],
    "maybe": [],
    "ng": [],
    "unset": [{ "player_id": "p-002", "player_name": "二郎" }]
  },
  "both_ok": [{ "player_id": "p-001", "player_name": "一郎" }]
}
```

- `both_ok` は昼も夜も `ok` の交差
- 各グループは `player_name` の日本語順
- Flutter クライアント: `FctzsApiClient.fetchScheduleFree`

### `GET /api/schedule_input_status`

表示月について、名簿（または比較対象）ごとの入力状況を集計する。ゲスト閲覧可。PostgREST の既定 1000 行制限を避けるため Worker 側で集計する。

| 項目 | 内容 |
|------|------|
| Query | `start_date` / `end_date`（その月の 1 日〜末日、`YYYY-MM-DD`）、`player_ids`（任意・カンマ区切り、1〜100件） |
| 400 | `valid start_date and end_date required` / `start_date must be on or before end_date` / `start_date and end_date must be in the same month` / `start_date and end_date must cover the whole month` / `player_ids must contain 1 to 100 values` |
| 502 | 名簿または予定の JSON が不正 |

判定（表示月の全日）:

- 未入力 (`unset`): ○△× が 1 マスもない（行なしと `none` は同じ未入力）
- 入力済 (`partial`): ○△× はあるが、昼夜とも `-` の日が 1 日以上残っている
- 入力完了 (`complete`): 全日で昼か夜の少なくとも一方が ○△×

並びは 未入力 → 入力済 → 入力完了、同順位は `player_name` の日本語順。`player_ids` 省略時は名簿全員。

成功（200）の例:

```json
{
  "start_date": "2026-11-01",
  "end_date": "2026-11-30",
  "day_count": 30,
  "players": [
    { "player_id": "p-002", "player_name": "二郎", "status": "unset" },
    { "player_id": "p-001", "player_name": "一郎", "status": "complete" }
  ],
  "counts": { "unset": 1, "partial": 0, "complete": 1 }
}
```

Web: `schedule/index.html` の入力状況表。Flutter には出さない。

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
