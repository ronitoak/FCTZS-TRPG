# 旧中核テーブル 14 件の RLS 有効化（案A）

Issue #77。

Supabase Dashboard の SQL Editor で、ユーザーが手動実行する。エージェントは本番データベースにこの SQL を実行しない。

**2026-12-09 にユーザーが Supabase Dashboard で適用。** このファイルをリポジトリへ追加しただけでは、データベースは変わらない。

Worker のデプロイとこの SQL の適用は順序不問。`getCharacterList` の characters 読み取りと、`GET /api/characters` の `character_scenarios` 先行取得は Service Role で行う。anon の SELECT ポリシーを先に適用しても、Worker の切替を先にデプロイしても、どちらでも壊れない。

## 方針

対象は次の 14 テーブル。セッションルーム系、vote 系、`character_status_params` は RLS 有効済みのため含めない。

`character_attributes` / `character_scenarios` / `character_skills` / `characters` / `comments` / `player_availability` / `player_profiles` / `players` / `posts` / `recruitment_applicants` / `recruitments` / `runs` / `scenarios` / `sessions`

各テーブルで `ENABLE ROW LEVEL SECURITY` し、ポリシーを 2 本置く。名前は `fctzs_<テーブル>_<操作>`。

| ポリシー | 内容 |
|----------|------|
| `fctzs_<table>_select_anon` | `FOR SELECT TO anon` `USING (true)` |
| `fctzs_<table>_all_authenticated` | `FOR ALL TO authenticated` `USING (true)` `WITH CHECK (true)` |

- anon の書き込みポリシーは作らない（INSERT / UPDATE / DELETE は拒否）
- 各ポリシーは冪等にするため `DROP POLICY IF EXISTS` を前置してから `CREATE POLICY` する
- 認可の実効層は従来どおり Worker のチェック。RLS は二層目（セッションルームの Issue #7 と同じ考え方）
- Service Role は RLS をバイパスする。内部処理はポリシー追加だけでは変えない

残存リスク: anon は 14 テーブルの SELECT が可能なまま（サイトで公開表示しているデータの範囲）。authenticated は全操作が可能なまま（悪用対策は Worker のチェックと案B が担う）。

案B（所有者ベースのポリシー、anon SELECT の範囲縮小、列レベルの GRANT）はこの SQL では扱わない。

## SQL

```sql
-- character_attributes
ALTER TABLE public.character_attributes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_character_attributes_select_anon ON public.character_attributes;
CREATE POLICY fctzs_character_attributes_select_anon ON public.character_attributes
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_character_attributes_all_authenticated ON public.character_attributes;
CREATE POLICY fctzs_character_attributes_all_authenticated ON public.character_attributes
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- character_scenarios
ALTER TABLE public.character_scenarios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_character_scenarios_select_anon ON public.character_scenarios;
CREATE POLICY fctzs_character_scenarios_select_anon ON public.character_scenarios
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_character_scenarios_all_authenticated ON public.character_scenarios;
CREATE POLICY fctzs_character_scenarios_all_authenticated ON public.character_scenarios
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- character_skills
ALTER TABLE public.character_skills ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_character_skills_select_anon ON public.character_skills;
CREATE POLICY fctzs_character_skills_select_anon ON public.character_skills
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_character_skills_all_authenticated ON public.character_skills;
CREATE POLICY fctzs_character_skills_all_authenticated ON public.character_skills
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- characters
ALTER TABLE public.characters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_characters_select_anon ON public.characters;
CREATE POLICY fctzs_characters_select_anon ON public.characters
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_characters_all_authenticated ON public.characters;
CREATE POLICY fctzs_characters_all_authenticated ON public.characters
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- comments
ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_comments_select_anon ON public.comments;
CREATE POLICY fctzs_comments_select_anon ON public.comments
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_comments_all_authenticated ON public.comments;
CREATE POLICY fctzs_comments_all_authenticated ON public.comments
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- player_availability
ALTER TABLE public.player_availability ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_player_availability_select_anon ON public.player_availability;
CREATE POLICY fctzs_player_availability_select_anon ON public.player_availability
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_player_availability_all_authenticated ON public.player_availability;
CREATE POLICY fctzs_player_availability_all_authenticated ON public.player_availability
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- player_profiles
ALTER TABLE public.player_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_player_profiles_select_anon ON public.player_profiles;
CREATE POLICY fctzs_player_profiles_select_anon ON public.player_profiles
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_player_profiles_all_authenticated ON public.player_profiles;
CREATE POLICY fctzs_player_profiles_all_authenticated ON public.player_profiles
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- players
ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_players_select_anon ON public.players;
CREATE POLICY fctzs_players_select_anon ON public.players
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_players_all_authenticated ON public.players;
CREATE POLICY fctzs_players_all_authenticated ON public.players
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- posts
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_posts_select_anon ON public.posts;
CREATE POLICY fctzs_posts_select_anon ON public.posts
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_posts_all_authenticated ON public.posts;
CREATE POLICY fctzs_posts_all_authenticated ON public.posts
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- recruitment_applicants
ALTER TABLE public.recruitment_applicants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_recruitment_applicants_select_anon ON public.recruitment_applicants;
CREATE POLICY fctzs_recruitment_applicants_select_anon ON public.recruitment_applicants
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_recruitment_applicants_all_authenticated ON public.recruitment_applicants;
CREATE POLICY fctzs_recruitment_applicants_all_authenticated ON public.recruitment_applicants
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- recruitments
ALTER TABLE public.recruitments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_recruitments_select_anon ON public.recruitments;
CREATE POLICY fctzs_recruitments_select_anon ON public.recruitments
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_recruitments_all_authenticated ON public.recruitments;
CREATE POLICY fctzs_recruitments_all_authenticated ON public.recruitments
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- runs
ALTER TABLE public.runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_runs_select_anon ON public.runs;
CREATE POLICY fctzs_runs_select_anon ON public.runs
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_runs_all_authenticated ON public.runs;
CREATE POLICY fctzs_runs_all_authenticated ON public.runs
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- scenarios
ALTER TABLE public.scenarios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_scenarios_select_anon ON public.scenarios;
CREATE POLICY fctzs_scenarios_select_anon ON public.scenarios
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_scenarios_all_authenticated ON public.scenarios;
CREATE POLICY fctzs_scenarios_all_authenticated ON public.scenarios
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- sessions
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_sessions_select_anon ON public.sessions;
CREATE POLICY fctzs_sessions_select_anon ON public.sessions
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS fctzs_sessions_all_authenticated ON public.sessions;
CREATE POLICY fctzs_sessions_all_authenticated ON public.sessions
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);
```

## 確認

適用後に SQL Editor で実行する。`rowsecurity = false` の public テーブルが 0 件であること。

```sql
SELECT schemaname, tablename
FROM pg_tables
WHERE schemaname = 'public'
  AND rowsecurity = false;
```

## ロールバック

ポリシーを削除し、対象 14 テーブルの RLS を無効に戻す。

```sql
-- character_attributes
DROP POLICY IF EXISTS fctzs_character_attributes_select_anon ON public.character_attributes;
DROP POLICY IF EXISTS fctzs_character_attributes_all_authenticated ON public.character_attributes;
ALTER TABLE public.character_attributes DISABLE ROW LEVEL SECURITY;

-- character_scenarios
DROP POLICY IF EXISTS fctzs_character_scenarios_select_anon ON public.character_scenarios;
DROP POLICY IF EXISTS fctzs_character_scenarios_all_authenticated ON public.character_scenarios;
ALTER TABLE public.character_scenarios DISABLE ROW LEVEL SECURITY;

-- character_skills
DROP POLICY IF EXISTS fctzs_character_skills_select_anon ON public.character_skills;
DROP POLICY IF EXISTS fctzs_character_skills_all_authenticated ON public.character_skills;
ALTER TABLE public.character_skills DISABLE ROW LEVEL SECURITY;

-- characters
DROP POLICY IF EXISTS fctzs_characters_select_anon ON public.characters;
DROP POLICY IF EXISTS fctzs_characters_all_authenticated ON public.characters;
ALTER TABLE public.characters DISABLE ROW LEVEL SECURITY;

-- comments
DROP POLICY IF EXISTS fctzs_comments_select_anon ON public.comments;
DROP POLICY IF EXISTS fctzs_comments_all_authenticated ON public.comments;
ALTER TABLE public.comments DISABLE ROW LEVEL SECURITY;

-- player_availability
DROP POLICY IF EXISTS fctzs_player_availability_select_anon ON public.player_availability;
DROP POLICY IF EXISTS fctzs_player_availability_all_authenticated ON public.player_availability;
ALTER TABLE public.player_availability DISABLE ROW LEVEL SECURITY;

-- player_profiles
DROP POLICY IF EXISTS fctzs_player_profiles_select_anon ON public.player_profiles;
DROP POLICY IF EXISTS fctzs_player_profiles_all_authenticated ON public.player_profiles;
ALTER TABLE public.player_profiles DISABLE ROW LEVEL SECURITY;

-- players
DROP POLICY IF EXISTS fctzs_players_select_anon ON public.players;
DROP POLICY IF EXISTS fctzs_players_all_authenticated ON public.players;
ALTER TABLE public.players DISABLE ROW LEVEL SECURITY;

-- posts
DROP POLICY IF EXISTS fctzs_posts_select_anon ON public.posts;
DROP POLICY IF EXISTS fctzs_posts_all_authenticated ON public.posts;
ALTER TABLE public.posts DISABLE ROW LEVEL SECURITY;

-- recruitment_applicants
DROP POLICY IF EXISTS fctzs_recruitment_applicants_select_anon ON public.recruitment_applicants;
DROP POLICY IF EXISTS fctzs_recruitment_applicants_all_authenticated ON public.recruitment_applicants;
ALTER TABLE public.recruitment_applicants DISABLE ROW LEVEL SECURITY;

-- recruitments
DROP POLICY IF EXISTS fctzs_recruitments_select_anon ON public.recruitments;
DROP POLICY IF EXISTS fctzs_recruitments_all_authenticated ON public.recruitments;
ALTER TABLE public.recruitments DISABLE ROW LEVEL SECURITY;

-- runs
DROP POLICY IF EXISTS fctzs_runs_select_anon ON public.runs;
DROP POLICY IF EXISTS fctzs_runs_all_authenticated ON public.runs;
ALTER TABLE public.runs DISABLE ROW LEVEL SECURITY;

-- scenarios
DROP POLICY IF EXISTS fctzs_scenarios_select_anon ON public.scenarios;
DROP POLICY IF EXISTS fctzs_scenarios_all_authenticated ON public.scenarios;
ALTER TABLE public.scenarios DISABLE ROW LEVEL SECURITY;

-- sessions
DROP POLICY IF EXISTS fctzs_sessions_select_anon ON public.sessions;
DROP POLICY IF EXISTS fctzs_sessions_all_authenticated ON public.sessions;
ALTER TABLE public.sessions DISABLE ROW LEVEL SECURITY;
```
