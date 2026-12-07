# セッションルーム（Room / Scene / Message）

Issue #7 / セッションルーム Ticket 2。

Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。
Worker デプロイ前に適用してください。

## 設計

| テーブル | 役割 |
|----------|------|
| `session_rooms` | 卓（`runs`）と 1:1。現在シーン・`open`/`closed`・メッセージ連番カウンタ |
| `session_scenes` | 部屋内シーン（名前・並び・R2 キー）。初期シーン名は「本編」 |
| `session_messages` | 発言 / 公開ダイス / 秘匿ダイス / システム（シーン切替）。公開列のみ |
| `session_message_secrets` | 秘匿ダイスの数値・成否。**GM のみ SELECT** |
| `session_room_character_states` | 部屋内ステータス（シートへは書き戻さない） |

### 権限方針

- 新しいロールは作らない。`runs.gm_id` / `run_players` を `players.user_id = auth.uid()` で判定
- **SELECT**: 当該卓の GM / PL のみ（シーンは PL に現在シーンだけ）
- **秘匿結果**: `session_message_secrets` は GM のみ
- **書込**: クライアント直書きは不可。Worker（Service Role）経由のみ
- Realtime: 下記 Publication。秘匿テーブルは載せない（数値漏洩防止）。GM は Worker API で秘匿を取得

### Realtime（Dashboard 作業）

1. Database → Publications → `supabase_realtime` に次を追加:
   - `session_rooms`
   - `session_scenes`
   - `session_messages`
   - `session_room_character_states`
2. **追加しない**: `session_message_secrets`
3. クライアントは JWT 付きで `room_id` フィルタの channel を購読する（RLS が参加者以外を遮断）

推奨チャネル設計（フロント Ticket 4 向けメモ）:

| イベント源 | filter | 用途 |
|------------|--------|------|
| `session_messages` | `room_id=eq.<id>` | チャット追加 |
| `session_rooms` | `id=eq.<id>` | `current_scene_id` / `state` 変更 |
| `session_room_character_states` | `room_id=eq.<id>` | ステータス増減 |
| `session_scenes` | `room_id=eq.<id>` | GM 向けシーン CRUD（PL は RLS で現在シーンのみ） |

## SQL

```sql
-- ---------------------------------------------------------------------------
-- ヘルパー: 卓の参加者 / GM（Auth UUID 経由。新ロールは作らない）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fctzs_auth_player_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.player_id
  FROM public.players AS p
  WHERE p.user_id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.fctzs_is_run_gm(p_run_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.runs AS r
    WHERE r.id = p_run_id
      AND r.gm_id IS NOT NULL
      AND r.gm_id = public.fctzs_auth_player_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.fctzs_is_run_participant(p_run_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.fctzs_is_run_gm(p_run_id)
    OR EXISTS (
      SELECT 1
      FROM public.run_players AS rp
      WHERE rp.run_id = p_run_id
        AND rp.player_id = public.fctzs_auth_player_id()
    );
$$;

CREATE OR REPLACE FUNCTION public.fctzs_session_room_run_id(p_room_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT sr.run_id
  FROM public.session_rooms AS sr
  WHERE sr.id = p_room_id;
$$;

REVOKE ALL ON FUNCTION public.fctzs_auth_player_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_is_run_gm(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_is_run_participant(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_session_room_run_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fctzs_auth_player_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_is_run_gm(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_is_run_participant(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_session_room_run_id(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- session_rooms
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id text NOT NULL REFERENCES public.runs (id) ON DELETE CASCADE,
  current_scene_id uuid NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  next_message_seq integer NOT NULL DEFAULT 0 CHECK (next_message_seq >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_rooms_run_id_unique UNIQUE (run_id)
);

CREATE INDEX IF NOT EXISTS session_rooms_state_idx
  ON public.session_rooms (state);

COMMENT ON TABLE public.session_rooms IS 'セッションルーム。卓(runs)と1:1。Ticket 2 / Issue #7';

-- ---------------------------------------------------------------------------
-- session_scenes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_scenes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  sort_order integer NOT NULL DEFAULT 0,
  background_r2_key text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_scenes_room_sort_idx
  ON public.session_scenes (room_id, sort_order, created_at);

COMMENT ON TABLE public.session_scenes IS 'ルーム内シーン。背景は R2 キーのみ保持';

-- 現在シーン FK（シーン作成後に張る）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'session_rooms_current_scene_id_fkey'
  ) THEN
    ALTER TABLE public.session_rooms
      ADD CONSTRAINT session_rooms_current_scene_id_fkey
      FOREIGN KEY (current_scene_id)
      REFERENCES public.session_scenes (id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- session_messages（公開列。秘匿数値は secrets へ分離）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq > 0),
  kind text NOT NULL CHECK (kind IN ('speech', 'dice_public', 'dice_secret', 'system')),
  speaker_character_id text NULL REFERENCES public.characters (id) ON DELETE SET NULL,
  speaker_name text NULL,
  speaker_color text NULL,
  speaker_icon_url text NULL,
  body text NULL,
  dice_command text NULL,
  dice_result text NULL,
  is_secret boolean NOT NULL DEFAULT false,
  created_by_player_id text NULL REFERENCES public.players (player_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_messages_room_seq_unique UNIQUE (room_id, seq),
  CONSTRAINT session_messages_secret_kind_check CHECK (
    (kind = 'dice_secret' AND is_secret = true AND dice_result IS NULL)
    OR (kind <> 'dice_secret' AND is_secret = false)
  )
);

CREATE INDEX IF NOT EXISTS session_messages_room_seq_idx
  ON public.session_messages (room_id, seq);

COMMENT ON TABLE public.session_messages IS 'ルームチャット。dice_secret の数値は session_message_secrets のみ';

-- ---------------------------------------------------------------------------
-- session_message_secrets（GM のみ読取）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_message_secrets (
  message_id uuid PRIMARY KEY REFERENCES public.session_messages (id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  dice_result text NOT NULL CHECK (char_length(trim(dice_result)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_message_secrets_room_idx
  ON public.session_message_secrets (room_id);

COMMENT ON TABLE public.session_message_secrets IS '秘匿ダイス結果。非 GM には一切見せない';

-- ---------------------------------------------------------------------------
-- session_room_character_states（部屋内ステータス）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_room_character_states (
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  character_id text NOT NULL REFERENCES public.characters (id) ON DELETE CASCADE,
  status_list jsonb NOT NULL DEFAULT '[]'::jsonb,
  seeded_from_character_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, character_id),
  CONSTRAINT session_room_character_states_status_list_is_array CHECK (jsonb_typeof(status_list) = 'array')
);

COMMENT ON TABLE public.session_room_character_states IS '部屋内ステータス。シート本体へは v1 で書き戻さない';

-- ---------------------------------------------------------------------------
-- 連番採番（Worker / 将来 RPC 用）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fctzs_next_session_message_seq(p_room_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq integer;
BEGIN
  UPDATE public.session_rooms
  SET next_message_seq = next_message_seq + 1,
      updated_at = now()
  WHERE id = p_room_id
  RETURNING next_message_seq INTO v_seq;

  IF v_seq IS NULL THEN
    RAISE EXCEPTION 'session_room not found: %', p_room_id;
  END IF;
  RETURN v_seq;
END;
$$;

REVOKE ALL ON FUNCTION public.fctzs_next_session_message_seq(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fctzs_next_session_message_seq(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_scenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_message_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_room_character_states ENABLE ROW LEVEL SECURITY;

-- session_rooms: 参加者のみ SELECT
DROP POLICY IF EXISTS fctzs_session_rooms_participant_select ON public.session_rooms;
CREATE POLICY fctzs_session_rooms_participant_select ON public.session_rooms
  FOR SELECT TO authenticated
  USING (public.fctzs_is_run_participant(run_id));

-- session_scenes: GM は全件、PL は現在シーンのみ（背景キー漏洩防止）
DROP POLICY IF EXISTS fctzs_session_scenes_participant_select ON public.session_scenes;
CREATE POLICY fctzs_session_scenes_participant_select ON public.session_scenes
  FOR SELECT TO authenticated
  USING (
    public.fctzs_is_run_participant(public.fctzs_session_room_run_id(room_id))
    AND (
      public.fctzs_is_run_gm(public.fctzs_session_room_run_id(room_id))
      OR id = (
        SELECT sr.current_scene_id
        FROM public.session_rooms AS sr
        WHERE sr.id = session_scenes.room_id
      )
    )
  );

-- session_messages: 参加者のみ（秘匿行は公開メタのみ。数値列は常に NULL）
DROP POLICY IF EXISTS fctzs_session_messages_participant_select ON public.session_messages;
CREATE POLICY fctzs_session_messages_participant_select ON public.session_messages
  FOR SELECT TO authenticated
  USING (public.fctzs_is_run_participant(public.fctzs_session_room_run_id(room_id)));

-- session_message_secrets: GM のみ
DROP POLICY IF EXISTS fctzs_session_message_secrets_gm_select ON public.session_message_secrets;
CREATE POLICY fctzs_session_message_secrets_gm_select ON public.session_message_secrets
  FOR SELECT TO authenticated
  USING (public.fctzs_is_run_gm(public.fctzs_session_room_run_id(room_id)));

-- character_states: 参加者のみ
DROP POLICY IF EXISTS fctzs_session_room_character_states_participant_select ON public.session_room_character_states;
CREATE POLICY fctzs_session_room_character_states_participant_select ON public.session_room_character_states
  FOR SELECT TO authenticated
  USING (public.fctzs_is_run_participant(public.fctzs_session_room_run_id(room_id)));

-- 書込ポリシーは付けない（Worker Service Role のみ）

GRANT SELECT ON public.session_rooms TO authenticated;
GRANT SELECT ON public.session_scenes TO authenticated;
GRANT SELECT ON public.session_messages TO authenticated;
GRANT SELECT ON public.session_message_secrets TO authenticated;
GRANT SELECT ON public.session_room_character_states TO authenticated;

GRANT ALL ON public.session_rooms TO service_role;
GRANT ALL ON public.session_scenes TO service_role;
GRANT ALL ON public.session_messages TO service_role;
GRANT ALL ON public.session_message_secrets TO service_role;
GRANT ALL ON public.session_room_character_states TO service_role;

-- Realtime publication（既に入っていればエラーになる場合あり。その行だけスキップ可）
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_rooms;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_scenes;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_messages;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_character_states;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
```

## 確認

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name LIKE 'session_%'
ORDER BY table_name;

SELECT polrelid::regclass AS table_name, polname, polcmd
FROM pg_policy
WHERE polrelid::regclass::text LIKE 'session_%'
ORDER BY 1, 2;

-- 秘匿が Realtime に載っていないこと
SELECT schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename LIKE 'session_%'
ORDER BY tablename;
```

## Staging での権限検証メモ

1. 非参加者 JWT で `session_rooms` / `session_messages` を SELECT → 0 件
2. PL JWT で `session_message_secrets` を SELECT → 0 件（数字が出ない）
3. PL JWT で `session_scenes` → `current_scene_id` の行のみ
4. GM JWT で secrets / 全シーンが読める
5. authenticated で INSERT を試みる → ポリシーなしで拒否
```
