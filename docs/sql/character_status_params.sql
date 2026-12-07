-- キャラクターの汎用ステータス／パラメータ (Issue #6)
-- Supabase Dashboard の SQL Editor で実行してください（エージェントはDBを直接操作しません）。
--
-- 設計:
--   1行 = 1項目。kind で2種類のリストを振り分ける。
--     kind = 'status' : ステータス。value = 現在値、max_value = 最大値 (NULL = 上限なし)
--     kind = 'param'  : パラメータ。value = 値、max_value は使わない (NULL)
--   ラベルは自由文字列で、HP / MP / SAN 等の名前はコード・スキーマに固定しない。
--   既存の character_attributes / characters.ability_* 列は変更しない (後方互換)。
--   既存キャラの移行はアプリ側の換算 (js/character_status_params.js の
--   listsFromCharacter) で行い、編集保存されたキャラから順に本テーブルへ移る。
--
-- 権限:
--   閲覧はログイン済みユーザー全員 (キャラクター詳細が部内公開のため、
--   characters / character_attributes の閲覧範囲に合わせる)。
--   追加・更新・削除は本人の行のみ (user_id = auth.uid())。
--   Worker の Service Role 経由の操作は RLS を bypass する。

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

DROP POLICY IF EXISTS fctzs_character_status_params_select_all ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_select_all ON public.character_status_params
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS fctzs_character_status_params_insert_own ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_insert_own ON public.character_status_params
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_character_status_params_update_own ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_update_own ON public.character_status_params
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_character_status_params_delete_own ON public.character_status_params;
CREATE POLICY fctzs_character_status_params_delete_own ON public.character_status_params
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.character_status_params TO authenticated;
GRANT ALL ON public.character_status_params TO service_role;
