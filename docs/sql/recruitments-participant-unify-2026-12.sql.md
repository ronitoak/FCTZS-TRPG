# 参加者募集への一本化（owner_role / applicant_role / Issue #135）

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**適用順序:** 本 SQL 適用 → Worker / フロントのデプロイ（逆順でも旧列が残る間は互換あり。一覧ビューは本 SQL 後に `owner_role` を返す）。

## 設計

- `recruitments.owner_role`: 募集主が卓で担う役割（`GM` / `PL`）
- `recruitment_applicants.applicant_role`: 応募者が担う役割（`GM` / `PL`）
- 旧 `recruit_role`（募集する役割）は移行後も列は残し、Worker が書き込み時に `owner_role` の逆で同期する（段階的廃止用）

### 移行ルール（旧 → 新）

| 旧 `recruit_role` | 新 `owner_role` | 応募者の `applicant_role`（旧データ補完） |
|-------------------|-----------------|-------------------------------------------|
| PL（PLを募集）    | GM              | PL                                        |
| GM（GMを募集）    | PL              | GM                                        |

## 適用前チェック

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'recruitments'
  AND column_name IN ('owner_role', 'recruit_role');

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'recruitment_applicants'
  AND column_name = 'applicant_role';
```

## SQL（適用）

```sql
-- 1. 列追加
ALTER TABLE public.recruitments
  ADD COLUMN IF NOT EXISTS owner_role text;

ALTER TABLE public.recruitment_applicants
  ADD COLUMN IF NOT EXISTS applicant_role text;

-- 2. 既存行の owner_role
UPDATE public.recruitments
SET owner_role = CASE
  WHEN recruit_role = 'PL' THEN 'GM'
  WHEN recruit_role = 'GM' THEN 'PL'
  ELSE 'GM'
END
WHERE owner_role IS NULL;

ALTER TABLE public.recruitments
  ALTER COLUMN owner_role SET NOT NULL;

ALTER TABLE public.recruitments
  DROP CONSTRAINT IF EXISTS recruitments_owner_role_check;
ALTER TABLE public.recruitments
  ADD CONSTRAINT recruitments_owner_role_check
  CHECK (owner_role IN ('GM', 'PL'));

-- 3. 応募者の applicant_role（旧募集の募集対象役割から補完）
UPDATE public.recruitment_applicants AS ra
SET applicant_role = CASE
  WHEN r.recruit_role = 'PL' THEN 'PL'
  WHEN r.recruit_role = 'GM' THEN 'GM'
  ELSE 'PL'
END
FROM public.recruitments AS r
WHERE r.id = ra.recruitment_id
  AND ra.applicant_role IS NULL;

ALTER TABLE public.recruitment_applicants
  ALTER COLUMN applicant_role SET DEFAULT 'PL';

UPDATE public.recruitment_applicants
SET applicant_role = 'PL'
WHERE applicant_role IS NULL;

ALTER TABLE public.recruitment_applicants
  ALTER COLUMN applicant_role SET NOT NULL;

ALTER TABLE public.recruitment_applicants
  DROP CONSTRAINT IF EXISTS recruitment_applicants_applicant_role_check;
ALTER TABLE public.recruitment_applicants
  ADD CONSTRAINT recruitment_applicants_applicant_role_check
  CHECK (applicant_role IN ('GM', 'PL'));

-- 4. 一覧ビュー（recruit_role → owner_role）
DROP VIEW IF EXISTS public.recruitment_list;

CREATE VIEW public.recruitment_list
WITH (security_invoker = true)
AS
SELECT
  r.id,
  r.owner_player_id,
  p.player_name AS owner_player_name,
  r.scenario_id,
  s.title AS scenario_title,
  s.image_url AS scenario_image_url,
  r.owner_role,
  r.target_count,
  r.min_count,
  r.deadline,
  r.selection_mode,
  r.lottery_drawn_at,
  r.memo,
  r.status,
  r.created_at,
  count(ra.player_id)::integer AS applicant_count
FROM public.recruitments AS r
JOIN public.players AS p ON p.player_id = r.owner_player_id
LEFT JOIN public.scenarios AS s ON s.id = r.scenario_id
LEFT JOIN public.recruitment_applicants AS ra ON ra.recruitment_id = r.id
GROUP BY
  r.id,
  r.owner_player_id,
  p.player_name,
  r.scenario_id,
  s.title,
  s.image_url,
  r.owner_role,
  r.target_count,
  r.min_count,
  r.deadline,
  r.selection_mode,
  r.lottery_drawn_at,
  r.memo,
  r.status,
  r.created_at;
```

## 適用後チェック

```sql
SELECT owner_role, count(*) FROM public.recruitments GROUP BY owner_role;
SELECT applicant_role, count(*) FROM public.recruitment_applicants GROUP BY applicant_role;

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'recruitment_list'
ORDER BY ordinal_position;
-- owner_role が含まれること

SELECT id, owner_role, target_count FROM public.recruitment_list LIMIT 5;
```

## ロールバック（緊急時）

```sql
DROP VIEW IF EXISTS public.recruitment_list;

CREATE VIEW public.recruitment_list
WITH (security_invoker = true)
AS
SELECT
  r.id,
  r.owner_player_id,
  p.player_name AS owner_player_name,
  r.scenario_id,
  s.title AS scenario_title,
  s.image_url AS scenario_image_url,
  r.recruit_role,
  r.target_count,
  r.min_count,
  r.deadline,
  r.selection_mode,
  r.lottery_drawn_at,
  r.memo,
  r.status,
  r.created_at,
  count(ra.player_id)::integer AS applicant_count
FROM public.recruitments AS r
JOIN public.players AS p ON p.player_id = r.owner_player_id
LEFT JOIN public.scenarios AS s ON s.id = r.scenario_id
LEFT JOIN public.recruitment_applicants AS ra ON ra.recruitment_id = r.id
GROUP BY
  r.id, r.owner_player_id, p.player_name, r.scenario_id, s.title, s.image_url,
  r.recruit_role, r.target_count, r.min_count, r.deadline, r.selection_mode,
  r.lottery_drawn_at, r.memo, r.status, r.created_at;

-- 列削除はデータ喪失のため通常は行わない
-- ALTER TABLE public.recruitments DROP COLUMN IF EXISTS owner_role;
-- ALTER TABLE public.recruitment_applicants DROP COLUMN IF EXISTS applicant_role;
```