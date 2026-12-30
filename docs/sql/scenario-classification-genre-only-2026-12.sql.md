# シナリオ分類タグのジャンルのみ化（廃止列 DROP・scenario_summary 縮小 / Issue #149 ステップ2）

Supabase Dashboard の SQL Editor で**所有者が手動適用**してください。エージェント・CI は DB を直接操作しません。

**前提:** Issue #149 ステップ1（Worker／画面で `genre_tags` のみ扱う変更）が本番デプロイ済みであること。  
**語彙の正は `js/scenario-tags.js` の `GENRE_TAGS` です。** `genre_tags` の CHECK は `public.validate_controlled_tags` を引き続き使用します（本手順では関数は削除しません）。

**適用順序:** ステップ1 デプロイ → **本 SQL 適用**。列を先に DROP すると、未デプロイの旧 Worker／ビューが廃止列を参照している間はエラーになります。

**前提 SQL:** `docs/sql/scenario-classification-2026-12.sql.md`（Issue #140 ステップ1）が適用済みで、`scenarios` に分類 6 列と拡張済み `scenario_summary` がある想定です。分類列が無い環境では列 DROP は `IF EXISTS` で無害ですが、ビュー再作成は `genre_tags` 列の存在を必要とします。

## 変更内容

- `public.scenario_summary` を **DROP → CREATE** し、分類は `genre_tags` のみ（`run_count` の次）にする  
  - `CREATE OR REPLACE VIEW` では列を減らせないため、必ず DROP してから作り直す
  - `run_count` の算出（`count(r.id)::integer` と `LEFT JOIN public.runs`）は変えない
- `public.scenarios` から廃止 5 列を DROP: `stage`, `place_format_tags`, `motif_tags`, `ho_format_tags`, `caution_tags`
- 廃止列・MMG 専用に関する CHECK を DROP（`genre_tags` 用 `scenarios_genre_tags_controlled` は**残す**）:
  - `scenarios_stage_controlled`
  - `scenarios_place_format_tags_controlled`
  - `scenarios_motif_tags_controlled`
  - `scenarios_ho_format_tags_controlled`
  - `scenarios_caution_tags_controlled`
  - `scenarios_mmg_classification`
- `DROP VIEW` 後は `GRANT SELECT` が失われるため、`database-optimization.md` と同様に再付与する

## 適用前チェック

```sql
-- 現行 scenario_summary 定義（ロールバック用に保存すること）
SELECT pg_get_viewdef('public.scenario_summary'::regclass, true);

-- 現行 scenario_summary 列（分類 6 列付きなら 20 列程度）
SELECT column_name, ordinal_position, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenario_summary'
ORDER BY ordinal_position;

-- scenarios の分類列（genre_tags は残し、他 5 列が存在するか）
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenarios'
  AND column_name IN (
    'genre_tags',
    'stage',
    'place_format_tags',
    'motif_tags',
    'ho_format_tags',
    'caution_tags'
  )
ORDER BY column_name;

-- 削除対象の CHECK が存在するか
SELECT conname, pg_get_constraintdef(oid) AS def
FROM pg_constraint
WHERE conrelid = 'public.scenarios'::regclass
  AND conname IN (
    'scenarios_stage_controlled',
    'scenarios_place_format_tags_controlled',
    'scenarios_motif_tags_controlled',
    'scenarios_ho_format_tags_controlled',
    'scenarios_caution_tags_controlled',
    'scenarios_mmg_classification',
    'scenarios_genre_tags_controlled'
  )
ORDER BY conname;
```

**重要:** `pg_get_viewdef` の結果が下記「想定定義」と異なる場合（列順・集計式・JOIN が違う等）、本手順書の `CREATE VIEW` を**そのまま実行せず**、取得した定義をベースに、SELECT / GROUP BY から廃止 5 列（`stage`, `place_format_tags`, `motif_tags`, `ho_format_tags`, `caution_tags`）だけを除き、`genre_tags` は `run_count` の直後に残してください。特に `run_count` の算出を変えないこと。

## SQL

上から順に実行すれば、**ビュー再定義 → 制約削除 → 列削除**の順で完了します（いずれも冪等）。

```sql
-- ---------- scenario_summary: DROP → CREATE（genre_tags のみ追加列） ----------
DROP VIEW IF EXISTS public.scenario_summary;

CREATE VIEW public.scenario_summary
WITH (security_invoker = true)
AS
SELECT
  s.id,
  s.title,
  s.system,
  s.author,
  s.image_url,
  s.updated_at,
  s.trend_story_chaos,
  s.trend_avatar_clear,
  s.trend_harmony_active,
  s.min_players,
  s.max_players,
  s.play_time_minutes,
  s.lost_rate,
  count(r.id)::integer AS run_count,
  s.genre_tags
FROM public.scenarios AS s
LEFT JOIN public.runs AS r ON r.scenario_id = s.id
GROUP BY
  s.id,
  s.title,
  s.system,
  s.author,
  s.image_url,
  s.updated_at,
  s.trend_story_chaos,
  s.trend_avatar_clear,
  s.trend_harmony_active,
  s.min_players,
  s.max_players,
  s.play_time_minutes,
  s.lost_rate,
  s.genre_tags;

GRANT SELECT ON public.scenario_summary TO anon, authenticated, service_role;

-- ---------- scenarios: 廃止 CHECK 削除（genre_tags 用は残す） ----------
ALTER TABLE public.scenarios
  DROP CONSTRAINT IF EXISTS scenarios_mmg_classification,
  DROP CONSTRAINT IF EXISTS scenarios_stage_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_caution_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_ho_format_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_motif_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_place_format_tags_controlled;

-- ---------- scenarios: 廃止列削除 ----------
ALTER TABLE public.scenarios
  DROP COLUMN IF EXISTS caution_tags,
  DROP COLUMN IF EXISTS ho_format_tags,
  DROP COLUMN IF EXISTS motif_tags,
  DROP COLUMN IF EXISTS place_format_tags,
  DROP COLUMN IF EXISTS stage;
```

## 適用後チェック

```sql
-- 廃止列が scenarios に無いこと（0 行が期待）
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenarios'
  AND column_name IN (
    'stage',
    'place_format_tags',
    'motif_tags',
    'ho_format_tags',
    'caution_tags'
  )
ORDER BY column_name;

-- genre_tags が残っていること
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenarios'
  AND column_name = 'genre_tags';

-- 廃止 CHECK が無いこと（0 行が期待）
SELECT conname
FROM pg_constraint
WHERE conrelid = 'public.scenarios'::regclass
  AND conname IN (
    'scenarios_stage_controlled',
    'scenarios_place_format_tags_controlled',
    'scenarios_motif_tags_controlled',
    'scenarios_ho_format_tags_controlled',
    'scenarios_caution_tags_controlled',
    'scenarios_mmg_classification'
  );

-- genre_tags の CHECK と検証関数が残っていること
SELECT conname, pg_get_constraintdef(oid) AS def
FROM pg_constraint
WHERE conrelid = 'public.scenarios'::regclass
  AND conname = 'scenarios_genre_tags_controlled';

SELECT routine_name
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name = 'validate_controlled_tags'
  AND routine_type = 'FUNCTION';

-- scenario_summary: 15 列、末尾が genre_tags
SELECT column_name, ordinal_position
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenario_summary'
ORDER BY ordinal_position;

SELECT id, title, run_count, genre_tags
FROM public.scenario_summary
LIMIT 3;

-- ビュー権限（任意）
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'scenario_summary'
ORDER BY grantee, privilege_type;
```

適用後、PostgREST のスキーマキャッシュが古い場合は Supabase Dashboard から API schema reload を行ってください。

## ロールバック

データは復元できません。廃止列の中身は DROP で失われます。緊急時はステップ1 の分類列追加手順（`docs/sql/scenario-classification-2026-12.sql.md`）に沿って列・CHECK を戻し、適用前に保存した `pg_get_viewdef` で `scenario_summary` を 6 列付きに戻してください。

```sql
-- 1) 列・CHECK を scenario-classification-2026-12.sql.md の「SQL」ブロックで再追加
-- 2) ビューを Issue #140 適用後相当へ（保存定義または同手順書末尾の CREATE OR REPLACE VIEW）
-- 3) GRANT SELECT ON public.scenario_summary TO anon, authenticated, service_role;
```

ステップ2 適用後にステップ1 未デプロイの Worker を戻す必要は通常ありません。ビュー・列だけ戻しても、アプリは `genre_tags` のみ参照します。