# シナリオ分類タグ（scenarios 列追加・scenario_summary 拡張 / Issue #140 ステップ1）

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**語彙の正は `js/scenario-tags.js` の定数です。** CHECK 制約内の配列リテラルはそれと完全一致させています。語彙を変えるときは同じ PR で JS と本手順書の両方を更新してください。GIN インデックスは張りません。

**適用順序（ステップ2以降の Worker／画面デプロイを見据えた一般則）:** 本 SQL 適用 → デプロイ。  
**ステップ1のみの現状:** `js/scenario-tags.js` はどの画面からも読み込まれないため、SQL 未適用のままデプロイしても既存機能は壊れません。逆に、本 SQL だけ先に適用しても、分類列を参照する Worker／UI が未デプロイなら既存 API は従来どおり動作します（`scenario_summary` は列が増えるだけ）。

## 変更内容

- `public.scenarios` に分類用 6 列を追加（すべて既存行はデフォルトで空配列／stage は NULL）
  - `genre_tags text[] NOT NULL DEFAULT '{}'`
  - `stage text`（NULL 可。空文字はアプリ側で NULL として保存する想定）
  - `place_format_tags text[] NOT NULL DEFAULT '{}'`
  - `motif_tags text[] NOT NULL DEFAULT '{}'`
  - `ho_format_tags text[] NOT NULL DEFAULT '{}'`
  - `caution_tags text[] NOT NULL DEFAULT '{}'`
- 各配列列: 語彙内のみ、重複なし、NULL 要素なし（CHECK）
- `stage`: 語彙内または NULL（CHECK）
- `system = 'MMG'` のとき `stage IS NULL` かつ `ho_format_tags` に `秘匿HO` を含まない（CHECK）
- `scenario_summary` ビューを再作成し、上記 6 列を**既存列の後ろ**に追加（`run_count` の次）

`beginner_fit` / `stream_fit` 列は作成しません。

## 適用前チェック

```sql
-- 分類列が未追加であること（6 列とも 0 行が期待）
SELECT column_name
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

-- system 実値（MMG 制約の前提確認）
SELECT system, count(*) AS n
FROM public.scenarios
GROUP BY system
ORDER BY system;

-- 現行 scenario_summary 定義の取得（ロールバック用にも保存すること）
SELECT pg_get_viewdef('public.scenario_summary'::regclass, true);

-- 現行列一覧（docs/DB_info.txt 想定: id … lost_rate, run_count の 14 列）
SELECT column_name, ordinal_position, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenario_summary'
ORDER BY ordinal_position;
```

**重要:** `pg_get_viewdef` の結果が下記「想定定義」と異なる場合（列順・集計式・JOIN が違う等）、本手順書末尾の `CREATE OR REPLACE VIEW` を**そのまま実行せず**、取得した定義をベースに既存 14 列を維持したまま 6 列だけ末尾に足してください。特に `run_count` の算出を変えないこと。

## SQL

```sql
-- ---------- scenarios: 列追加 ----------
ALTER TABLE public.scenarios
  ADD COLUMN IF NOT EXISTS genre_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS stage text,
  ADD COLUMN IF NOT EXISTS place_format_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS motif_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS ho_format_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS caution_tags text[] NOT NULL DEFAULT '{}'::text[];

-- ---------- scenarios: CHECK（冪等） ----------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_genre_tags_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_genre_tags_controlled CHECK (
      COALESCE((SELECT bool_and(elem IS NOT NULL) FROM unnest(genre_tags) AS elem), true)
      AND cardinality(genre_tags) = COALESCE(
        (SELECT count(DISTINCT elem) FROM unnest(genre_tags) AS elem),
        0
      )
      AND genre_tags <@ ARRAY[
        'ホラー','コズミックホラー','心理ホラー','民俗ホラー','ゴシックホラー','B級ホラー','パニックホラー',
        'サスペンス','シリアス','ダーク','コメディ','日常','ほのぼの','エモ','ヒューマンドラマ','青春','恋愛',
        '家族','群像劇','ミステリー','探索・調査','謎解き','冒険','アクション・戦闘','脱出','生存','捜査・刑事',
        '犯罪・怪盗','陰謀・カルト','救済','復讐','成長','選択・葛藤','対立・PvP'
      ]::text[]
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_place_format_tags_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_place_format_tags_controlled CHECK (
      COALESCE((SELECT bool_and(elem IS NOT NULL) FROM unnest(place_format_tags) AS elem), true)
      AND cardinality(place_format_tags) = COALESCE(
        (SELECT count(DISTINCT elem) FROM unnest(place_format_tags) AS elem),
        0
      )
      AND place_format_tags <@ ARRAY[
        'シティ','クローズド','半クローズド','因習村','孤島・無人島','館・屋敷','学校・学園','病院・施設',
        '船・列車','旅行・ロードムービー','海洋','雪山・山岳','遺跡・砂漠'
      ]::text[]
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_motif_tags_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_motif_tags_controlled CHECK (
      COALESCE((SELECT bool_and(elem IS NOT NULL) FROM unnest(motif_tags) AS elem), true)
      AND cardinality(motif_tags) = COALESCE(
        (SELECT count(DISTINCT elem) FROM unnest(motif_tags) AS elem),
        0
      )
      AND motif_tags <@ ARRAY[
        '怪異・都市伝説','幽霊','呪い','夢','記憶','時間ループ','並行世界','人外','天使・悪魔','神話生物',
        '邪神','魔術・魔道書','AI・電脳','医療','音楽・アイドル','スポーツ','料理・グルメ','動物','海洋生物'
      ]::text[]
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_ho_format_tags_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_ho_format_tags_controlled CHECK (
      COALESCE((SELECT bool_and(elem IS NOT NULL) FROM unnest(ho_format_tags) AS elem), true)
      AND cardinality(ho_format_tags) = COALESCE(
        (SELECT count(DISTINCT elem) FROM unnest(ho_format_tags) AS elem),
        0
      )
      AND ho_format_tags <@ ARRAY[
        '秘匿HO','公開HO','共通HO','職業HO','家族HO','人外HO','悪役HO','協力型','ソロ可','タイマン',
        'キャンペーン・複数話','ショート','周回可','継続可','新規限定','KPCあり','キーパー不要'
      ]::text[]
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_caution_tags_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_caution_tags_controlled CHECK (
      COALESCE((SELECT bool_and(elem IS NOT NULL) FROM unnest(caution_tags) AS elem), true)
      AND cardinality(caution_tags) = COALESCE(
        (SELECT count(DISTINCT elem) FROM unnest(caution_tags) AS elem),
        0
      )
      AND caution_tags <@ ARRAY[
        'グロ・ゴア','性的描写','自殺・自傷','虐待・暴力','差別表現','薬物','宗教・信仰',
        '高ロスト率','SAN減少多め','後遺症可能性'
      ]::text[]
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_stage_controlled'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_stage_controlled CHECK (
      stage IS NULL OR stage = ANY (ARRAY[
        '現代日本','現代海外','1920年代クラシック','ガスライト','大正・帝都','平安・時代劇','西部劇',
        '戦時・軍事','近未来・SF','宇宙','幻夢境・異世界','ダークファンタジー','パルプ'
      ]::text[])
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scenarios_mmg_classification'
  ) THEN
    ALTER TABLE public.scenarios ADD CONSTRAINT scenarios_mmg_classification CHECK (
      system IS DISTINCT FROM 'MMG'
      OR (
        stage IS NULL
        AND NOT (ho_format_tags @> ARRAY['秘匿HO']::text[])
      )
    );
  END IF;
END $$;

-- ---------- scenario_summary: 再作成（想定定義ベース） ----------
-- 適用前チェックで取得した定義と差分がある場合は、既存 SELECT/GROUP BY を維持して 6 列のみ末尾追加すること。
CREATE OR REPLACE VIEW public.scenario_summary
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
  s.genre_tags,
  s.stage,
  s.place_format_tags,
  s.motif_tags,
  s.ho_format_tags,
  s.caution_tags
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
  s.genre_tags,
  s.stage,
  s.place_format_tags,
  s.motif_tags,
  s.ho_format_tags,
  s.caution_tags;
```

## 適用後チェック

```sql
SELECT column_name, data_type, is_nullable, column_default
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

SELECT conname, pg_get_constraintdef(oid) AS def
FROM pg_constraint
WHERE conrelid = 'public.scenarios'::regclass
  AND conname IN (
    'scenarios_genre_tags_controlled',
    'scenarios_place_format_tags_controlled',
    'scenarios_motif_tags_controlled',
    'scenarios_ho_format_tags_controlled',
    'scenarios_caution_tags_controlled',
    'scenarios_stage_controlled',
    'scenarios_mmg_classification'
  )
ORDER BY conname;

SELECT column_name, ordinal_position
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'scenario_summary'
ORDER BY ordinal_position;
-- 末尾 6 列が genre_tags, stage, place_format_tags, motif_tags, ho_format_tags, caution_tags

SELECT id, title, run_count, genre_tags, stage
FROM public.scenario_summary
LIMIT 3;
```

### MMG 制約の動作確認（任意・テスト用行）

本番データを汚さないよう、存在する MMG 行があれば読み取りのみ確認し、更新テストは Dashboard 上でロールバック可能なトランザクション内で行ってください。

```sql
BEGIN;

-- 期待: 0 行（違反する MMG 行が無いこと）
SELECT id, title, stage, ho_format_tags
FROM public.scenarios
WHERE system = 'MMG'
  AND (stage IS NOT NULL OR ho_format_tags @> ARRAY['秘匿HO']::text[]);

-- 文法チェック用（MMG 行が 1 件以上ある場合の例。id は読み替える）
-- UPDATE public.scenarios SET stage = '現代日本' WHERE id = '...' AND system = 'MMG';
-- → scenarios_mmg_classification 違反で失敗すること

ROLLBACK;
```

## ロールバック

1. 適用前に保存した `pg_get_viewdef('public.scenario_summary')` の出力でビューを元に戻す。
2. 下記で列と CHECK を削除する。

```sql
-- ビューを分類列追加前の定義へ（適用前チェックで保存した SQL をここに貼る）
-- 例（docs/database-optimization.md 想定。本番で差分があれば保存定義を使う）:
CREATE OR REPLACE VIEW public.scenario_summary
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
  count(r.id)::integer AS run_count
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
  s.lost_rate;

ALTER TABLE public.scenarios
  DROP CONSTRAINT IF EXISTS scenarios_mmg_classification,
  DROP CONSTRAINT IF EXISTS scenarios_stage_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_caution_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_ho_format_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_motif_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_place_format_tags_controlled,
  DROP CONSTRAINT IF EXISTS scenarios_genre_tags_controlled;

ALTER TABLE public.scenarios
  DROP COLUMN IF EXISTS caution_tags,
  DROP COLUMN IF EXISTS ho_format_tags,
  DROP COLUMN IF EXISTS motif_tags,
  DROP COLUMN IF EXISTS place_format_tags,
  DROP COLUMN IF EXISTS stage,
  DROP COLUMN IF EXISTS genre_tags;
```

ロールバック後、分類列を参照する Worker／UI（ステップ2以降）がデプロイ済みの場合は API エラーになります。ステップ1のみの状態では既存 API は従来どおりです。