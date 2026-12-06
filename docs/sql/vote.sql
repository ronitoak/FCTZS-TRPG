-- 年末人気投票（キャラ／シナリオ各最大3票、セリフ公募）
-- Supabase Dashboard の SQL Editor で実行してください（エージェントはDBを直接操作しません）。
-- 公開 SELECT は付けません。閲覧・集計は Worker（Service Role）経由です。

CREATE TABLE IF NOT EXISTS public.vote_ballots (
  year integer NOT NULL,
  player_id text NOT NULL,
  user_id uuid NOT NULL,
  character_ids text[] NOT NULL,
  scenario_ids text[] NOT NULL,
  npc_scenario text NOT NULL DEFAULT '',
  npc_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, player_id),
  CONSTRAINT vote_ballots_character_ids_len CHECK (cardinality(character_ids) BETWEEN 0 AND 3),
  CONSTRAINT vote_ballots_scenario_ids_len CHECK (cardinality(scenario_ids) BETWEEN 0 AND 3),
  CONSTRAINT vote_ballots_character_ids_unique CHECK (
    (character_ids[1] IS NULL OR character_ids[2] IS NULL OR character_ids[1] IS DISTINCT FROM character_ids[2])
    AND (character_ids[1] IS NULL OR character_ids[3] IS NULL OR character_ids[1] IS DISTINCT FROM character_ids[3])
    AND (character_ids[2] IS NULL OR character_ids[3] IS NULL OR character_ids[2] IS DISTINCT FROM character_ids[3])
  ),
  CONSTRAINT vote_ballots_scenario_ids_unique CHECK (
    (scenario_ids[1] IS NULL OR scenario_ids[2] IS NULL OR scenario_ids[1] IS DISTINCT FROM scenario_ids[2])
    AND (scenario_ids[1] IS NULL OR scenario_ids[3] IS NULL OR scenario_ids[1] IS DISTINCT FROM scenario_ids[3])
    AND (scenario_ids[2] IS NULL OR scenario_ids[3] IS NULL OR scenario_ids[2] IS DISTINCT FROM scenario_ids[3])
  )
);

CREATE TABLE IF NOT EXISTS public.vote_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year integer NOT NULL,
  player_id text NOT NULL,
  user_id uuid NOT NULL,
  author text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vote_quotes_body_not_blank CHECK (char_length(trim(body)) > 0)
);

CREATE INDEX IF NOT EXISTS vote_quotes_year_created_at_idx
  ON public.vote_quotes (year, created_at DESC);

CREATE INDEX IF NOT EXISTS vote_quotes_year_player_id_idx
  ON public.vote_quotes (year, player_id);

ALTER TABLE public.vote_ballots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vote_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_vote_ballots_select_own ON public.vote_ballots;
CREATE POLICY fctzs_vote_ballots_select_own ON public.vote_ballots
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_vote_ballots_insert_own ON public.vote_ballots;
CREATE POLICY fctzs_vote_ballots_insert_own ON public.vote_ballots
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_vote_ballots_update_own ON public.vote_ballots;
CREATE POLICY fctzs_vote_ballots_update_own ON public.vote_ballots
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_vote_quotes_select_own ON public.vote_quotes;
CREATE POLICY fctzs_vote_quotes_select_own ON public.vote_quotes
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS fctzs_vote_quotes_insert_own ON public.vote_quotes;
CREATE POLICY fctzs_vote_quotes_insert_own ON public.vote_quotes
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE ON public.vote_ballots TO authenticated;
GRANT SELECT, INSERT ON public.vote_quotes TO authenticated;
GRANT ALL ON public.vote_ballots TO service_role;
GRANT ALL ON public.vote_quotes TO service_role;

-- 既存DB向け: NPC自由欄
ALTER TABLE public.vote_ballots
  ADD COLUMN IF NOT EXISTS npc_scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS npc_name text NOT NULL DEFAULT '';

-- 既存DB向け: ちょうど3件制約を最大3件へ緩める
-- ALTER TABLE public.vote_ballots DROP CONSTRAINT IF EXISTS vote_ballots_character_ids_len;
-- ALTER TABLE public.vote_ballots DROP CONSTRAINT IF EXISTS vote_ballots_scenario_ids_len;
-- ALTER TABLE public.vote_ballots DROP CONSTRAINT IF EXISTS vote_ballots_character_ids_unique;
-- ALTER TABLE public.vote_ballots DROP CONSTRAINT IF EXISTS vote_ballots_scenario_ids_unique;
-- ALTER TABLE public.vote_ballots
--   ADD CONSTRAINT vote_ballots_character_ids_len CHECK (cardinality(character_ids) BETWEEN 0 AND 3),
--   ADD CONSTRAINT vote_ballots_scenario_ids_len CHECK (cardinality(scenario_ids) BETWEEN 0 AND 3),
--   ADD CONSTRAINT vote_ballots_character_ids_unique CHECK (
--     (character_ids[1] IS NULL OR character_ids[2] IS NULL OR character_ids[1] IS DISTINCT FROM character_ids[2])
--     AND (character_ids[1] IS NULL OR character_ids[3] IS NULL OR character_ids[1] IS DISTINCT FROM character_ids[3])
--     AND (character_ids[2] IS NULL OR character_ids[3] IS NULL OR character_ids[2] IS DISTINCT FROM character_ids[3])
--   ),
--   ADD CONSTRAINT vote_ballots_scenario_ids_unique CHECK (
--     (scenario_ids[1] IS NULL OR scenario_ids[2] IS NULL OR scenario_ids[1] IS DISTINCT FROM scenario_ids[2])
--     AND (scenario_ids[1] IS NULL OR scenario_ids[3] IS NULL OR scenario_ids[1] IS DISTINCT FROM scenario_ids[3])
--     AND (scenario_ids[2] IS NULL OR scenario_ids[3] IS NULL OR scenario_ids[2] IS DISTINCT FROM scenario_ids[3])
--   );
