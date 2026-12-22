# feedback_reports（バグ報告・要望の窓口 / Issue #102）

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**適用順序:** 本テーブル作成 → Worker デプロイ（逆順でも投稿・管理 API は未作成時 503 のみで他機能は動きます）。

## 設計

- 投稿は Worker の `POST /api/feedback` のみ（Service Role で INSERT）
- 閲覧・状態更新は `GET` / `PATCH /api/feedback/admin`（共有シークレット `FEEDBACK_ADMIN_TOKEN`）
- RLS 有効。`anon` / `authenticated` 向けポリシーは作らない
- `GRANT ALL` は `service_role` のみ

## 適用前チェック

```sql
SELECT to_regclass('public.feedback_reports') AS feedback_reports_exists;
-- NULL なら未作成（この手順書の本編 SQL を実行してよい）
-- 既に feedback_reports がある場合は作成ブロックをスキップし、インデックス・RLS・GRANT だけ要確認
```

## SQL（作成）

```sql
CREATE TABLE IF NOT EXISTS public.feedback_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('bug', 'request', 'other')),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 4000),
  player_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'wontfix')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS feedback_reports_status_created_at_idx
  ON public.feedback_reports (status, created_at DESC);

CREATE INDEX IF NOT EXISTS feedback_reports_player_created_at_idx
  ON public.feedback_reports (player_id, created_at DESC);

ALTER TABLE public.feedback_reports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.feedback_reports FROM PUBLIC;
REVOKE ALL ON public.feedback_reports FROM anon;
REVOKE ALL ON public.feedback_reports FROM authenticated;

GRANT ALL ON public.feedback_reports TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.feedback_reports_id_seq TO service_role;
```

## 適用後チェック

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'feedback_reports'
ORDER BY ordinal_position;

SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'feedback_reports'
ORDER BY indexname;

SELECT relrowsecurity
FROM pg_class
WHERE oid = 'public.feedback_reports'::regclass;
-- relrowsecurity = true

SELECT polname
FROM pg_policy
WHERE polrelid = 'public.feedback_reports'::regclass;
-- 0 件（anon/authenticated ポリシーなし）

SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'feedback_reports'
ORDER BY grantee, privilege_type;
-- service_role に ALL のみ
```

## ロールバック

**注意:** 保存済みの報告・要望は削除されます。本番ではバックアップ取得後に実行してください。

```sql
DROP TABLE IF EXISTS public.feedback_reports CASCADE;
```

ロールバック後、`to_regclass('public.feedback_reports')` は NULL になり、Worker の投稿・管理 API は 503 を返します（サイト全体は継続）。
## 2026-12-22 追加（未ログイン投稿可・権利依頼種別 / Issue #125）

```sql
ALTER TABLE public.feedback_reports
  DROP CONSTRAINT IF EXISTS feedback_reports_kind_check;
ALTER TABLE public.feedback_reports
  ADD CONSTRAINT feedback_reports_kind_check
  CHECK (kind IN ('bug', 'request', 'other', 'rights'));
ALTER TABLE public.feedback_reports
  ALTER COLUMN player_id DROP NOT NULL;
ALTER TABLE public.feedback_reports
  ADD COLUMN IF NOT EXISTS contact text CHECK (contact IS NULL OR char_length(contact) <= 200);
ALTER TABLE public.feedback_reports
  ADD COLUMN IF NOT EXISTS submitter_ip_hash text;
```

制約名が異なる場合は既存の kind CHECK 制約を確認して置き換える。適用順は SQL → デプロイ。
