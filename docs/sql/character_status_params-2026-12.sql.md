# character_status_params（汎用ステータス／パラメータ）

Issue #6 / セッションルーム Ticket 1。書き込みポリシーは Issue #79（案1）で差し替える。

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。
初回のテーブル作成は Worker デプロイ前に適用してください。
Issue #79 の本番適用は、下のポリシー差し替え（`public_select` の `DROP POLICY` から `owner_delete` の `DROP POLICY` まで）だけです。

**ポリシー差し替えは 2026-12-09 に、ユーザーが Supabase Dashboard で適用しました。**

**2026-12-09 に、ユーザーが発覚した再現ケース（登録者が別のキャラクター）で、ステータス／パラメータ編集の保存ができることを確認しました。**

## 設計

- 1行 = 1項目。`kind` で2種類のリストを振り分ける
  - `status`: ステータス。`value` = 現在値、`max_value` = 最大値（NULL = 上限なし）
  - `param`: パラメータ。`value` = 値、`max_value` は使わない（NULL）
- ラベルは自由文字列。HP / MP / SAN 等の名前はスキーマに固定しない
- 既存の `character_attributes` / `characters.ability_*` は変更しない（後方互換）
- 既存キャラはアプリ側の遅延移行（初回表示・編集時）で本テーブルへ保存する

## 権限

兄弟テーブル（`character_attributes` / `character_skills` / `character_scenarios`）と同形にする。認可の実効層は Worker。RLS は二層目（Issue #77・案A）。

- 閲覧: `anon` / `authenticated`（`fctzs_character_status_params_public_select`。`FOR SELECT TO anon, authenticated`、`USING (true)`。現行のまま）
- 追加・更新・削除: `authenticated`（`fctzs_character_status_params_all_authenticated`。`FOR ALL TO authenticated`、`USING (true)` `WITH CHECK (true)`）
- `owner_insert` / `owner_update` / `owner_delete` は削除する。`characters.user_id = auth.uid()` による所有者判定は置かない
- anon の書き込みポリシーは作らない
- Worker の Service Role 経由は RLS をバイパスする
- 所有者ベースの制限は本修正では扱わない。案B で兄弟テーブルと一緒に設計し直す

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

-- Issue #79: ポリシー差し替え。本番ではこのコメントから owner_delete の DROP までを実行する。
DROP POLICY IF EXISTS fctzs_character_status_params_public_select ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_public_select ON public.character_status_params
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS fctzs_character_status_params_all_authenticated ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_all_authenticated ON public.character_status_params
  FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS fctzs_character_status_params_owner_insert ON public.character_status_params;
DROP POLICY IF EXISTS fctzs_character_status_params_owner_update ON public.character_status_params;
DROP POLICY IF EXISTS fctzs_character_status_params_owner_delete ON public.character_status_params;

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

適用後の `polname` は次の 2 件だけになる。

- `fctzs_character_status_params_public_select`
- `fctzs_character_status_params_all_authenticated`
