# 人気投票 セリフ2段階目（候補列・セリフ投票票 / 2026-12-28）

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**候補データの投入（`approved=true`・`character_id` 設定）は本手順書には含めません。** 別途用意した SQL を適用してください。

**適用順序:** 本 SQL 適用 → Worker デプロイ（逆順だとセリフ投票 API が DB エラーを返します）。

## 変更内容

- `vote_quotes` に `character_id`（`characters.id`、NULL可）と `approved boolean not null default false` を追加
- 新規 `vote_quote_ballots`（1人1票、再投票で上書き）
- RLS: `vote_quote_ballots` は有効化のみ。`anon` / `authenticated` 向けポリシーは作らず、Worker（Service Role）のみが読み書き（既存 `vote_ballots` / `vote_quotes` と同方針）

## 適用前チェック

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'vote_quotes'
  AND column_name IN ('character_id', 'approved');
-- 0 行なら列追加が未適用

SELECT to_regclass('public.vote_quote_ballots') AS vote_quote_ballots_exists;
-- NULL ならテーブル未作成
```

## SQL

```sql
ALTER TABLE public.vote_quotes
  ADD COLUMN IF NOT EXISTS character_id text REFERENCES public.characters (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS vote_quotes_year_approved_idx
  ON public.vote_quotes (year, approved)
  WHERE approved = true;

CREATE TABLE IF NOT EXISTS public.vote_quote_ballots (
  year integer NOT NULL,
  player_id text NOT NULL,
  quote_id uuid NOT NULL REFERENCES public.vote_quotes (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, player_id)
);

CREATE INDEX IF NOT EXISTS vote_quote_ballots_year_quote_id_idx
  ON public.vote_quote_ballots (year, quote_id);

ALTER TABLE public.vote_quote_ballots ENABLE ROW LEVEL SECURITY;

-- vote_quotes の既存 RLS（本人 SELECT/INSERT）はそのまま。approved 列の更新は Dashboard / Service Role 経由想定。

GRANT ALL ON public.vote_quote_ballots TO service_role;
```

## 適用後チェック

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'vote_quotes'
  AND column_name IN ('character_id', 'approved')
ORDER BY column_name;

SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'vote_quote_ballots'
ORDER BY ordinal_position;

SELECT relrowsecurity
FROM pg_class
WHERE oid = 'public.vote_quote_ballots'::regclass;
-- true

SELECT polname
FROM pg_policy
WHERE polrelid = 'public.vote_quote_ballots'::regclass;
-- 0 件（anon/authenticated ポリシーなし）

SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'vote_quote_ballots'
ORDER BY grantee, privilege_type;
-- service_role に ALL
```

## ロールバック

**注意:** セリフ投票票は削除されます。

```sql
DROP TABLE IF EXISTS public.vote_quote_ballots CASCADE;

DROP INDEX IF EXISTS public.vote_quotes_year_approved_idx;

ALTER TABLE public.vote_quotes
  DROP COLUMN IF EXISTS approved,
  DROP COLUMN IF EXISTS character_id;
```

ロールバック後、Worker のセリフ投票・結果 API は DB エラーまたは空応答になります。サイトの他機能は継続します。