# FCTZS-TRPG データベース概要

最終更新: 2026-12-09  
関連ファイル: [`DB_info.txt`](./DB_info.txt)（列の機械可読一覧）、[`database-optimization.md`](./database-optimization.md)（移行・検証SQL）、[`security-checklist.md`](./security-checklist.md)（RLS/GRANT監査）、[`platform-roadmap.md`](./platform-roadmap.md) / [`api-contract.md`](./api-contract.md)（公開基盤・API正本）、[`junction-read-progress.md`](./junction-read-progress.md)  
ファイル名: `DB-overview.md`（GitHub Pages / ツール互換のため ASCII 名）

この文書は、Supabase `public` スキーマの**全体像**を人間向けにまとめたものです。列の詳細は `DB_info.txt` を参照してください。

---

## 1. ひとことで言うと

TRPGコミュニティ向けの会員・キャラクター・シナリオ・卓（ラン）・セッション・募集・コメント・感想を管理するDBです。

- **読み取り**は公開寄り（一覧・詳細の参照）
- **書き込み**の実効的な認可は Worker。旧中核 14 テーブルの RLS は §9（案A）
- 卓の参加者の**正**は `run_players` / `run_characters`（Worker が洗替）。`runs` の配列列は非推奨（DROP 候補）
- シナリオ「気になる」は `scenario_interests`、GM可能・部活外通過は `player_profiles` 上の列で持つ

---

## 2. ドメインの中心構造

```text
players ──┬── player_profiles
          │     (推し / GM可能 / 部活外通過)
          ├── player_availability
          └── characters ──┬── character_attributes
                           ├── character_status_params
                           ├── character_skills
                           └── character_scenarios ── scenarios
                                                        │
scenarios ◄── scenario_interests (気になる)              │
     ▲                                                  │
     └────────────────────────── runs ──────────────────┘
                                       │
                    ┌──────────────────┼──────────────────┐
                    │                  │                  │
              run_players        run_characters       sessions
              (参加者junction)   (参加キャラjunction)   (日程・配信)
                    │                  │
                 players           characters

recruitments ── recruitment_applicants
     │
  scenarios / players

comments  … 任意対象 (run / session / recruitment / scenario / character / player / post)
impressions … 卓単位の感想（閲覧は公開）
posts     … なりきりチャット投稿

session_rooms ──┬── session_scenes
                ├── session_messages ──┬── session_message_secrets（秘匿ダイス結果・秘匿発言本文・GM/本人/開示先）
                │                      └── session_message_documents（資料本文）
                ├── session_room_statuses
                ├── session_room_panels（ステージ上の画像。closed で削除）
                └── session_room_audio_tracks（BGM・SE。closed で行と R2 を削除）
```

### 関係の読み方

| 関係 | 意味 |
|------|------|
| プレイヤー → キャラクター | 1人が複数キャラを所持（`characters.player_id`）。`user_id` は作成者（編集権限） |
| シナリオ → 卓 | 1シナリオに複数卓（`runs.scenario_id`） |
| 卓 → セッション | 1卓に複数回の開催予定/実績（`sessions.run_id`） |
| 卓 ↔ プレイヤー | **書込み**: Worker が `run_players` のみ洗替。**読取**: junction のみ（応答キー `player_ids` は互換） |
| 卓 ↔ キャラクター | **書込み**: Worker が `run_characters` のみ洗替。**読取**: junction のみ（応答キー `characters` は互換） |
| キャラ ↔ シナリオ | プレイ履歴・紐付け（`character_scenarios`） |
| プレイヤー ↔ シナリオ（気になる） | `scenario_interests`。初回ON時に GM可能登録者へ DM |
| 募集 | GM/PL募集。人数レンジ・締切・先着/抽選。応募は `recruitment_applicants`（抽選結果は `is_selected`） |

---

## 3. テーブル一覧（本体）

| テーブル | 役割 |
|----------|------|
| **players** | プレイヤーマスタ。`player_id` が業務キー。`user_id` で Auth と紐付け |
| **player_profiles** | アイコン・自己紹介・志向・ティア・推し・GM可能・部活外通過 |
| **player_availability** | 日付×時間帯の空き状況 |
| **characters** | キャラクター本体（`player_id`=所有者、`user_id`=作成者） |
| **character_attributes** | 能力値・感情などキー値属性（技能・感情・旧フォールバック用） |
| **character_status_params** | 汎用ステータス（label/value/max）とパラメータ（label/value）。項目数・ラベル可変。SQL: `docs/sql/character_status_params-2026-12.sql.md` |
| **character_skills** | スキル値 |
| **character_scenarios** | キャラが関わったシナリオ |
| **scenarios** | シナリオマスタ（傾向・人数・所要時間など） |
| **scenario_interests** | シナリオへの「気になる」（player×scenario） |
| **runs** | 卓。タイトル・GM・状態を保持（参加者は junction） |
| **run_players** | 卓×プレイヤーの順序付きjunction（書込みの正） |
| **run_characters** | 卓×キャラクターの順序付きjunction（書込みの正） |
| **sessions** | セッション（開始時刻・状態・配信/リプレイURL） |
| **recruitments** | 募集投稿 |
| **recruitment_applicants** | 募集への応募 |
| **comments** | 各画面へのコメント |
| **impressions** | 卓（run）またはシナリオ単位の感想。`run_id` NULL 可。閲覧は公開。ネタバレは表示操作まで隠す。読み取りは Worker の Service Role 経由。一覧は `impressions/` |
| **posts** | なりきりチャット投稿 |
| **session_rooms** | セッションルーム。`runs` と 1:1（`run_id` UNIQUE）。`status` open/closed。SQL: `docs/sql/session-room-2026-12.sql.md` |
| **session_scenes** | ルーム内シーン（名前・並び・`image_key`）。PL の SELECT は現在シーンのみ |
| **session_messages** | chat/secret_chat/dice/secret_dice/system/document。秘匿の本文・結果と資料本文は別表。secret_chat の公開行に本文は置かない。system は RLS で進行中非表示 |
| **session_message_secrets** | 秘匿ダイス結果（jsonb）、秘匿発言の `body`、`visibility` / `visible_to_player_ids`。SELECT は GM・投稿者本人・開示先（`can_view_session_message_secret`）。Realtime 非掲載。SQL: `docs/sql/session-dice-visibility-2026-12.sql.md`（2026-12-08 にユーザーが Supabase Dashboard で適用）、`docs/sql/session-secret-chat-2026-12.sql.md`（2026-12-09 にユーザーが Supabase Dashboard で適用） |
| **session_message_documents** | 資料 title/body。参加者 SELECT。Realtime 非掲載 |
| **session_room_statuses** | 部屋内ステータス行スナップショット（シートへ書き戻さない） |
| **session_room_panels** | ステージ上のパネル画像。1部屋30枚。PL の SELECT は visible のみ。部屋クローズで行と R2 を削除。SQL: `docs/sql/session-room-panels-2026-12.sql.md`（2026-12-09 にユーザーが Supabase Dashboard で適用。未適用でも既存の部屋機能は動き、パネルの新しいエンドポイントだけが失敗する） |
| **session_room_audio_tracks** | BGM と SE。kind ごとに20件。部屋クローズで行と R2 を削除。SQL: `docs/sql/session-audio-2026-12.sql.md`（2026-12-09 にユーザーが Supabase Dashboard で適用。未適用でも既存の部屋機能は動き、音源の新しいエンドポイントだけが失敗する） |
| **system_attributes** | システム別属性マスタ |
| **system_skill_bases** | システム別スキル基礎値マスタ |

---

## 4. ビュー一覧

### 4.1 軽量ビュー（最適化後・API推奨）

いずれも `security_invoker = true`（基底テーブルのRLSを尊重）。

| ビュー | 用途 | 主な出力 |
|--------|------|----------|
| **character_last_session** | キャラの最終セッション日 | `character_id`, `last_session_start`（`run_characters` 経由） |
| **recruitment_list** | 募集カード一覧 | 募集列 + 主催者名 + シナリオ名・画像 + 応募数 |
| **scenario_summary** | シナリオ一覧 | 一覧表示列 + `run_count`（長文descriptionなし） |
| **recent_comments_with_names** | 最近コメント | コメント列 + 解決済み `target_name` |
| **player_detail_summary** | プレイヤー詳細ヘッダ | プロフィール要約 + `character_count` |

### 4.2 レガシービュー（互換・フォールバック）

| ビュー | 用途 |
|--------|------|
| **scenario_list** / **session_list** | **DROP 済**（2026-07-21）。API は 410。再作成が必要なら `database-optimization.md` |
| **character_skill_list** / **character_skill_basecalc** | スキル表示用 |
| **v_character_details** / **v_character_list** | 巨大集約ビュー。**DROP 済**（2026-07-21）。手順メモ: [`sql/drop-character-detail-views-2026-07.sql.md`](./sql/drop-character-detail-views-2026-07.sql.md) |

新規画面は軽量ビュー優先。

---

## 5. 配列とjunction（移行中の重要ルール）

```text
書き込み経路（現行）:
  アプリ → Worker
           └─ run_players / run_characters を明示洗替（正）
              ※ runs.player_ids / characters 列には書かない

読み取り経路:
  一覧・結合・権限・Cron・フィルタ → run_players / run_characters のみ
  API 応答の player_ids / characters キー → junction から組み立て（互換）
```

| 項目 | 内容 |
|------|------|
| 正（書込み） | `run_players`, `run_characters`（Worker 明示洗替） |
| 配列列 | **DROP 済**（2026-07-21）。API 応答キーは junction から組み立て |
| 順序 | `sort_order`（同一IDは先頭のみ） |
| 所有者列 | junction の `user_id` は親runの `user_id` をコピー |

詳細は [`junction-read-progress.md`](./junction-read-progress.md)。

---

## 6. トリガー / 関数

| 名前 | 種別 | 内容 |
|------|------|------|
| **sync_run_arrays_to_junctions** | FUNCTION | （旧）配列→junction 同期。**DROP 済**（2026-07-21） |
| **trg_runs_sync_arrays_to_junctions** | TRIGGER | （旧）配列変更後の洗替。**DROP 済**（2026-07-21） |

復元が必要なら `database-optimization.md` A-3。手順メモ: [`sql/disable-array-to-junction-trigger-2026-07.sql.md`](./sql/disable-array-to-junction-trigger-2026-07.sql.md)。

---

## 7. インデックス（最適化で追加）

| インデックス | 対象 | 目的 |
|--------------|------|------|
| `idx_sessions_status_start` | `sessions(status, start)` | 状態×日程の絞り込み |
| `idx_characters_player_id` | `characters(player_id)` | プレイヤー配下キャラ一覧 |
| `idx_character_scenarios_scenario_character` | `character_scenarios(scenario_id, character_id)` | シナリオ側からの参照 |
| `idx_recruitments_owner_status_created` | `recruitments(owner_player_id, status, created_at DESC)` | 自分の募集一覧 |
| `idx_posts_created_at_desc` | `posts(created_at DESC)` | 新着投稿 |
| `uq_players_user_id_not_null` | `players(user_id) WHERE user_id IS NOT NULL` | Auth紐付けの一意性 |

これ以外にも、主キー・既存の `sessions(run_id, …)` / `runs(scenario_id, status)` / `comments(target_type, target_id, …)` などがあります。詳細な作成手順は `database-optimization.md` を参照してください。

---

## 8. 外部キー・制約（移行関連）

| 制約 | 内容 |
|------|------|
| `run_players` / `run_characters` | 親 `runs` は CASCADE、プレイヤー/キャラは RESTRICT |
| `sessions_run_id_fkey_restrict` | `sessions.run_id` → `runs.id` ON DELETE RESTRICT（移行で追加しうる） |
| `runs_scenario_id_fkey_restrict` | `runs.scenario_id` → `scenarios.id` ON DELETE RESTRICT（同上） |

既存FKと同列に二重になる場合があるため、適用時は名前を確認してから整理します。

---

## 9. 権限・RLSの考え方

認可の実効層は Worker のチェック。RLS は二層目（セッションルームの Issue #7 と同じ考え方）。

### 旧中核 14 テーブル（案A、Issue #77）

対象は次の 14 テーブル。セッションルーム系、vote 系、`character_status_params` は RLS 有効済みのため含めない。

`character_attributes` / `character_scenarios` / `character_skills` / `characters` / `comments` / `player_availability` / `player_profiles` / `players` / `posts` / `recruitment_applicants` / `recruitments` / `runs` / `scenarios` / `sessions`

| ポリシー | 内容 |
|----------|------|
| `fctzs_<table>_select_anon` | `FOR SELECT TO anon`、`USING (true)` |
| `fctzs_<table>_all_authenticated` | `FOR ALL TO authenticated`、`USING (true)` `WITH CHECK (true)` |

anon の書き込みポリシーは作らない。Service Role は RLS をバイパスする。

SQL: [`sql/rls-legacy-tables-2026-12.sql.md`](./sql/rls-legacy-tables-2026-12.sql.md)。Supabase Dashboard の SQL Editor でユーザーが実行する。2026-12-09 にユーザーが Supabase Dashboard で適用。Worker のデプロイと SQL 適用の順序は問わない。

残存リスク: anon は 14 テーブルの SELECT が可能なまま（サイトで公開表示しているデータの範囲）。authenticated は全操作が可能なまま（悪用対策は Worker のチェックと案B が担う）。所有者ベースのポリシー、anon SELECT の範囲縮小、列レベルの GRANT は対象外。

Discord 通知の `getCharacterList` は `characters` の `id`・`name`・`image_url` を Service Role で読む。失敗時は空配列。`GET /api/characters` の `scenario_id` 絞り込みは `character_scenarios` の先行取得だけを Service Role で行う。0件なら `[]`。キャラクター本体の取得を含む、それ以外の通常読み書きは `sbFetch` のまま。

| 操作 | 方針 |
|------|------|
| Discord / 内部同期 | Worker の Service Role。利用者JWTとは分離 |
| junction | SELECTは公開。DMLは authenticated（trigger経由含む） |

ポリシー名は `fctzs_*` プレフィックス。

---

## 10. APIとの対応（ざっくり）

| 画面・用途 | 主な参照先 |
|------------|------------|
| ホーム / コメント | `runs`/`sessions`（予定）、`player_profiles`（カレンダー）、`recent_comments_with_names` |
| なりきりチャット | `posts` |
| プレイヤー詳細 | `player_detail_summary` + `player_profiles`（推し/GM可能/部活外） |
| キャラ一覧/詳細 | `characters` (+ attributes/skills)、`character_last_session` |
| シナリオ一覧 | `scenario_summary` |
| シナリオ詳細（気になる） | `scenario_interests` + `player_profiles.gmable_scenario_ids` |
| 卓・セッション | `runs`, `sessions` |
| 募集一覧 | `recruitment_list` |
| 予定合わせ | `player_availability`（年月スコープ） |

Worker は列限定 `select=` と IDスコープを基本とし、`select=*` の全件結合を避けます。

---

## 11. `DB_info.txt` のメンテ方法

1. Supabase Dashboard → SQL Editor で `DB_info.txt` 先頭の再取得SQLを実行する  
2. 結果をCSV/表でコピーし、`docs/DB_info.txt` の表部分を置き換える  
3. スキーマ変更（テーブル/ビュー/列追加）があったら、この概要の該当節もあわせて更新する  
4. 大きな移行手順そのものは `database-optimization.md` に残す（本ファイルは「地図」、最適化文書は「工事手順書」）

---

## 12. 用語メモ

| 用語 | 意味 |
|------|------|
| 卓 / run | シナリオを遊ぶ単位。参加者・キャラ・複数セッションを束ねる |
| junction | 多対多を行で持つ中間表（配列の正規化先） |
| 軽量ビュー | 画面カード用に必要列だけ返すビュー |
| security_invoker | ビュー実行時に呼び出し側の権限・RLSを使う設定 |
| 互換期間 | junction を正としつつ配列列をミラー／フォールバックとして残している期間 |
