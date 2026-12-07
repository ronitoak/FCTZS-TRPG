# character_status_params（汎用ステータス／パラメータ）

Issue #6 / セッションルーム Ticket 1。

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。
Worker デプロイ前に適用してください。

## 設計

- 1行 = 1項目。`kind` で2種類のリストを振り分ける
  - `status`: ステータス。`value` = 現在値、`max_value` = 最大値（NULL = 上限なし）
  - `param`: パラメータ。`value` = 値、`max_value` は使わない（NULL）
- ラベルは自由文字列。HP / MP / SAN 等の名前はスキーマに固定しない
- 既存の `character_attributes` / `characters.ability_*` は変更しない（後方互換）
- 既存キャラはアプリ側の遅延移行（初回表示・編集時）で本テーブルへ保存する

## 権限

`character_attributes` と同じ方針:

- 閲覧: `anon` / `authenticated` 全員
- 追加・更新・削除: 親 `characters.user_id = auth.uid()` の所有者のみ
- Worker の Service Role 経由は RLS を bypass

## SQL

```sql
CREATE TABLE IF NOT EXISTS public.character_status_params (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id text NOT NULL REFERENCES public.characters(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('status', 'param')),
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  value integer NOT NULL DEFAULT 0,
  max_value integer,
  sort_order integer NOT NULL DEFAULT 0,
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT character_status_params_unique_item UNIQUE (character_id, kind, label),
  CONSTRAINT character_status_params_param_no_max CHECK (kind = 'status' OR max_value IS NULL)
);

CREATE INDEX IF NOT EXISTS character_status_params_character_idx
  ON public.character_status_params (character_id, kind, sort_order);

ALTER TABLE public.character_status_params ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_character_status_params_public_select ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_public_select ON public.character_status_params
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS fctzs_character_status_params_owner_insert ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_owner_insert ON public.character_status_params
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.characters AS c
      WHERE c.id = character_status_params.character_id
        AND c.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS fctzs_character_status_params_owner_update ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_owner_update ON public.character_status_params
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.characters AS c
      WHERE c.id = character_status_params.character_id
        AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.characters AS c
      WHERE c.id = character_status_params.character_id
        AND c.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS fctzs_character_status_params_owner_delete ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_owner_delete ON public.character_status_params
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.characters AS c
      WHERE c.id = character_status_params.character_id
        AND c.user_id = auth.uid()
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.character_status_params TO authenticated;
GRANT SELECT ON public.character_status_params TO anon;
GRANT ALL ON public.character_status_params TO service_role;
```

## 確認

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'character_status_params'
ORDER BY ordinal_position;

SELECT polname, polcmd
FROM pg_policy
WHERE polrelid = 'public.character_status_params'::regclass;
```
