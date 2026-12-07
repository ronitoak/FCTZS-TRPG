# セキュリティ煙テスト記録

四半期ごと（または大きな RLS / Worker 変更の直後）に実施し、結果を本ファイル末尾へ追記する。  
手順の本体: [`security-checklist.md`](./security-checklist.md)

## 実施記録

### 2026-11-02（API・ポリシー・RLS・GRANT・C-0。本人JWTは未実施）

公開 Worker の確認に加え、運用者が Dashboard で出した3つの CSV を記録した。ポリシー変更はしていない。

| 項目 | 結果 | メモ |
|------|------|------|
| 日付 | 2026-11-02 | |
| 実施者 | エージェント（API）／運用者（Dashboard CSV） | |
| anon GET `/api/players` | OK | HTTP 200。配列 25 件 |
| anon POST `/api/comments` | OK | HTTP 401。本文は空 |
| 壊れた Bearer POST | OK | `Bearer not-a-real-jwt` で HTTP 401。本文は空 |
| 本人 JWT PATCH | 未実施 | ログインJWTが手元にない |
| 他人 JWT PATCH | 未実施 | 同上 |
| Discord テストWebhook | 未実施 | 本番チャンネルへの送信を避けるため未送信 |
| 寛容ポリシー §1 | OK | 業務テーブルに `fctzs_*` 以外は無い。例外は `system_attributes` と `system_skill_bases` の SELECT のみ（`public` / `authenticated`、`qual=true`、書込みポリシーなし） |
| RLS 有効状態 §2 | 記録 | 全対象が有効、ではない。有効: `impressions`, `run_players`, `run_characters`, `scenario_interests`, `vote_ballots`, `vote_quotes`。無効: `players`, `player_profiles`, `player_availability`, `characters`, `character_attributes`, `character_skills`, `character_scenarios`, `scenarios`, `runs`, `sessions`, `recruitments`, `recruitment_applicants`, `comments`, `posts`。`relforcerowsecurity` はすべて false。Phase C 未適用の現状 |
| 書込み GRANT §2 | 記録 | 結果に出たテーブルとビューはすべて、`anon` と `authenticated` の両方に INSERT / UPDATE / DELETE がある。テーブルは `characters` 一式、`players` / `player_profiles` / `player_availability`、`scenarios` / `scenario_interests`、`runs` / `run_players` / `run_characters`、`sessions`、`recruitments` / `recruitment_applicants`、`comments`、`posts`、`impressions`、`system_attributes`、`system_skill_bases`、`vote_ballots`、`vote_quotes`。ビューは `character_last_session`、`character_skill_list`、`character_skill_basecalc`、`player_detail_summary`、`recent_comments_with_names`、`recruitment_list`、`scenario_summary` |
| nightreign 残存 | OK | 0件。ソースにもルートは無い |
| `user_id` 既定値 | OK | C-0 対象は全行 `auth.uid()`。既定値がそれ以外の行は 0件 |
| `user_id` NULL 件数 | 記録 | 0件は `posts` と `recruitments` だけ。ほかは NULL あり（下表）。RLS を有効にしないため、対応表の作成や一括補完はしない |
| 追補（`impressions` / `vote_*`） | 未実施 | この CSV には無い |
| Phase C ポリシー変更 | 実施しない | 2026-11-02 決定。無効なテーブルへ RLS を有効化しない。既に有効な6テーブルは無効化しない |

NULL 件数（2026-11-02）:

| テーブル | NULL 件数 |
|----------|-----------|
| `character_skills` | 5448 |
| `player_availability` | 1699 |
| `character_attributes` | 857 |
| `run_players` | 168 |
| `run_characters` | 138 |
| `character_scenarios` | 115 |
| `sessions` | 113 |
| `characters` | 102 |
| `runs` | 53 |
| `scenarios` | 51 |
| `players` | 9 |
| `recruitment_applicants` | 4 |
| `comments` | 2 |
| `posts` | 0 |
| `recruitments` | 0 |

Worker の 401 は Worker 経由の書込みだけを止める。RLS が無効で、かつ `anon` に書込み GRANT があるテーブルは、ブラウザに入っている anon key から PostgREST へ直接書ける。画面の通常経路は Worker 経由である。この状態のまま、無効なテーブルへ RLS は有効化しない。

**次回**: 本人 / 他人 JWT の確認はログインできるときに。無効なテーブルへの RLS 有効化はしない。四半期、または Worker の大きな変更直後に煙テストを繰り返す。

---

### 2026-07-21（実施完了）

| 項目 | 結果 | メモ |
|------|------|------|
| 日付 | 2026-07-21 | 運用者確認済み |
| 実施者 | 運用者 | `security-checklist.md` §1–3 / §5 相当 |
| anon GET `/api/players` | OK | |
| anon POST `/api/comments` | OK | 書込み拒否を確認 |
| 壊れた Bearer POST | OK | 401 を確認 |
| 本人 JWT PATCH | OK | |
| 他人 JWT PATCH | OK | |
| Discord テストWebhook | OK | |
| RLS ポリシー SQL §1 | OK | |
| nightreign 残存 SQL §5 | OK | |

**次回**: 次回四半期、または RLS / Worker の大きな変更直後。

---

### （次回）YYYY-MM-DD

| 項目 | 結果 | メモ |
|------|------|------|
| 日付 | | |
| 実施者 | | |
| … | | |
