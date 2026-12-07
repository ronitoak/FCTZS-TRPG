# Phase C 棚卸し（SELECT のみ）

提示日: 2026-11-02  
状態: **棚卸し済み。RLS の追加有効化は実施しない**（2026-11-02 決定）。結果は [`security-smoke-log.md`](../security-smoke-log.md)。既定値は全行 `auth.uid()`、nightreign テーブルは 0件、`user_id` NULL の既存行は多数。このファイルにポリシー変更 SQL は含めない。C-1 以降は実行しない。

再実行する必要はない。記録として残している SELECT である。

`impressions` は C-0 原文の対象外で、後から追加されたテーブルなので追補に入れている。`vote_ballots` / `vote_quotes` は投票用 SQL 投入済みなら結果に出る。

---

## A. セキュリティ煙テスト（チェックリスト §1・§2・§5）

期待: 業務テーブルに `fctzs_*` 以外のポリシーが残っていない（意図的な例外があれば記録する）。

```sql
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND (
    policyname ILIKE '%anon%access%'
    OR policyname ILIKE '%dev_%'
    OR policyname NOT LIKE 'fctzs_%'
  )
ORDER BY tablename, policyname;
```

この SELECT は現状の記録用である。2026-11-02 の結果では、Phase C 未適用のため多くの業務テーブルは RLS 無効だった。有効だったのは `impressions`, `run_players`, `run_characters`, `scenario_interests`, `vote_ballots`, `vote_quotes`。

```sql
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'players', 'player_profiles', 'player_availability',
    'characters', 'character_attributes', 'character_skills', 'character_scenarios',
    'scenarios', 'scenario_interests', 'runs', 'run_players', 'run_characters', 'sessions',
    'recruitments', 'recruitment_applicants', 'comments', 'posts',
    'impressions', 'vote_ballots', 'vote_quotes'
  )
ORDER BY c.relname;
```

```sql
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated')
  AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE')
ORDER BY table_name, grantee, privilege_type;
```

期待: 0件。行があればアプリは参照しない。DROP するかは別判断。

```sql
SELECT tablename
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename LIKE 'nightreign%'
ORDER BY tablename;
```

---

## B. Phase C ゲート（C-0）

原文の対象。全行の `column_default` が `auth.uid()` であること。1件でも違えば Phase C を止める。

```sql
SELECT
  table_name,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND column_name = 'user_id'
  AND table_name IN (
    'players',
    'player_availability',
    'characters',
    'character_attributes',
    'character_skills',
    'character_scenarios',
    'scenarios',
    'runs',
    'run_players',
    'run_characters',
    'sessions',
    'recruitments',
    'recruitment_applicants',
    'comments',
    'posts'
  )
ORDER BY table_name;
```

期待: 0件。

```sql
SELECT table_name, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND column_name = 'user_id'
  AND table_name IN (
    'players', 'player_availability', 'characters', 'character_attributes',
    'character_skills', 'character_scenarios', 'scenarios', 'runs',
    'run_players', 'run_characters', 'sessions', 'recruitments',
    'recruitment_applicants', 'comments', 'posts'
  )
  AND coalesce(column_default, '') NOT IN ('auth.uid()', '(auth.uid())');
```

期待: 各件数を記録する。NULL は default では埋まらない。推測で一括更新しない。

```sql
SELECT 'players' AS table_name, count(*) AS null_owner_count FROM public.players WHERE user_id IS NULL
UNION ALL SELECT 'player_availability', count(*) FROM public.player_availability WHERE user_id IS NULL
UNION ALL SELECT 'characters', count(*) FROM public.characters WHERE user_id IS NULL
UNION ALL SELECT 'character_attributes', count(*) FROM public.character_attributes WHERE user_id IS NULL
UNION ALL SELECT 'character_skills', count(*) FROM public.character_skills WHERE user_id IS NULL
UNION ALL SELECT 'character_scenarios', count(*) FROM public.character_scenarios WHERE user_id IS NULL
UNION ALL SELECT 'scenarios', count(*) FROM public.scenarios WHERE user_id IS NULL
UNION ALL SELECT 'runs', count(*) FROM public.runs WHERE user_id IS NULL
UNION ALL SELECT 'run_players', count(*) FROM public.run_players WHERE user_id IS NULL
UNION ALL SELECT 'run_characters', count(*) FROM public.run_characters WHERE user_id IS NULL
UNION ALL SELECT 'sessions', count(*) FROM public.sessions WHERE user_id IS NULL
UNION ALL SELECT 'recruitments', count(*) FROM public.recruitments WHERE user_id IS NULL
UNION ALL SELECT 'recruitment_applicants', count(*) FROM public.recruitment_applicants WHERE user_id IS NULL
UNION ALL SELECT 'comments', count(*) FROM public.comments WHERE user_id IS NULL
UNION ALL SELECT 'posts', count(*) FROM public.posts WHERE user_id IS NULL
ORDER BY table_name;
```

### 追補（C-0 原文の後に追加された user_id）

`impressions` は本番スキーマ一覧にある。投票テーブルが未作成なら、この SELECT の投票行は「relation does not exist」になるので、その2行を外して再実行する。

```sql
SELECT table_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND column_name = 'user_id'
  AND table_name IN ('impressions', 'vote_ballots', 'vote_quotes')
ORDER BY table_name;
```

```sql
SELECT 'impressions' AS table_name, count(*) AS null_owner_count FROM public.impressions WHERE user_id IS NULL
UNION ALL SELECT 'vote_ballots', count(*) FROM public.vote_ballots WHERE user_id IS NULL
UNION ALL SELECT 'vote_quotes', count(*) FROM public.vote_quotes WHERE user_id IS NULL
ORDER BY table_name;
```
