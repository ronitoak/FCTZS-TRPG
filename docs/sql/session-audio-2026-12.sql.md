# セッションルーム BGM・SE（Issue #70）

セッションルームに BGM と SE の音源、再生状態、シーン連動を足す。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は 2026-12-09 に、ユーザーが Supabase Dashboard で適用しました。**  
未適用のままでも、既存の部屋機能（チャット・シーン・ダイス・掲示・パネルなど）は動き続けます。音源の新しいエンドポイントと、シーンへの BGM／SE 設定だけが失敗します。

対象は [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md) 適用済みのデータベースです。部屋データは捨てません。既存シーンの `bgm_action` は `keep` になります。

## 変更

| 対象 | 内容 |
|------|------|
| `session_room_audio_tracks` | BGM と SE の共用リスト。kind ごとに 20 件は Worker が拒否する。参加者 SELECT のみ。書込ポリシーは作らない |
| `session_rooms.bgm_track_id` | 再生中の BGM。NULL は停止 |
| `session_rooms.bgm_playing` | 再生中かどうか。一時停止は曲を残して false |
| `session_rooms.bgm_started_at` | 再生開始時刻。位置同期の基準 |
| `session_rooms.bgm_base_position_sec` | 開始時点の再生位置（秒）。通常 0 |
| `session_rooms.se_event_id` | SE を鳴らすたびに新しい text（UUID） |
| `session_rooms.se_track_id` | 最後に鳴らした SE |
| `session_rooms.se_event_at` | SE を鳴らした時刻 |
| `session_scenes.bgm_action` | `keep` / `play` / `stop`。既定 `keep` |
| `session_scenes.bgm_track_id` | `play` のときの曲 |
| `session_scenes.se_track_id` | そのシーンに入った瞬間に鳴らす SE。NULL 可 |
| `switch_session_scene` | シーン切替と同時に BGM の変更・停止と SE 発火を同じ UPDATE で行う |

キーの形は Worker が決める。`audio/<room_id>/<uuid>.<ext>`（ext は mp3 / ogg / m4a / wav）。  
配信は画像と同じ公開 URL。サーバーでは変換しない。

部屋を閉じたときは Worker が音源行と R2 を削除する。この SQL ではクローズ用のトリガーは作らない。  
`session_rooms` は既に Realtime publication に入っている。音源行の追加・変更・削除用に表を足す。

```sql
-- ---------------------------------------------------------------------------
-- 音源。CREATE TABLE だけでは、後から足した列は既存環境に増えない。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_room_audio_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  kind text NOT NULL,
  audio_key text NOT NULL,
  title text NOT NULL DEFAULT '',
  created_by_player_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS room_id uuid;
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS audio_key text;
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS created_by_player_id text;
ALTER TABLE public.session_room_audio_tracks
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_room_audio_tracks_kind_check'
      AND conrelid = 'public.session_room_audio_tracks'::regclass
  ) THEN
    ALTER TABLE public.session_room_audio_tracks
      ADD CONSTRAINT session_room_audio_tracks_kind_check
      CHECK (kind IN ('bgm', 'se'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_room_audio_tracks_title_len_check'
      AND conrelid = 'public.session_room_audio_tracks'::regclass
  ) THEN
    ALTER TABLE public.session_room_audio_tracks
      ADD CONSTRAINT session_room_audio_tracks_title_len_check
      CHECK (char_length(title) <= 100);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS session_room_audio_tracks_room_created_idx
  ON public.session_room_audio_tracks (room_id, kind, created_at);

-- ---------------------------------------------------------------------------
-- 再生状態は session_rooms の列。シーン切替と同じく部屋行の変更として配る。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS bgm_track_id uuid;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS bgm_playing boolean NOT NULL DEFAULT false;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS bgm_started_at timestamptz;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS bgm_base_position_sec double precision NOT NULL DEFAULT 0;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS se_event_id text;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS se_track_id uuid;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS se_event_at timestamptz;

-- ---------------------------------------------------------------------------
-- シーン側。既存行は keep / NULL。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_scenes
  ADD COLUMN IF NOT EXISTS bgm_action text NOT NULL DEFAULT 'keep';

ALTER TABLE public.session_scenes
  ADD COLUMN IF NOT EXISTS bgm_track_id uuid;

ALTER TABLE public.session_scenes
  ADD COLUMN IF NOT EXISTS se_track_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_scenes_bgm_action_check'
      AND conrelid = 'public.session_scenes'::regclass
  ) THEN
    ALTER TABLE public.session_scenes
      ADD CONSTRAINT session_scenes_bgm_action_check
      CHECK (bgm_action IN ('keep', 'play', 'stop'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- RLS。参加者の SELECT は既存の is_session_room_participant に集約する。
-- 書込ポリシーは作らない（Service Role の Worker だけが書く）。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_room_audio_tracks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_session_room_audio_tracks_select_participant
  ON public.session_room_audio_tracks;
CREATE POLICY fctzs_session_room_audio_tracks_select_participant
  ON public.session_room_audio_tracks
  FOR SELECT TO authenticated
  USING (public.is_session_room_participant(room_id));

GRANT SELECT ON public.session_room_audio_tracks TO authenticated;
GRANT ALL ON public.session_room_audio_tracks TO service_role;

-- Realtime。再生列は既掲載の session_rooms に乗る。音源行の追加・変更・削除用に表を足す。
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_audio_tracks;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;

-- ---------------------------------------------------------------------------
-- シーン切替 RPC。BGM の変更・停止と SE 発火を current_scene_id と同じ UPDATE で行う。
-- 指している曲が無い、または kind が違う項目だけは適用せず、切替自体は成功する。
-- シグネチャは変えない（既存の GRANT を維持する）。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.switch_session_scene(
  p_room_id uuid,
  p_scene_id uuid,
  p_actor_player_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.session_rooms%ROWTYPE;
  v_scene public.session_scenes%ROWTYPE;
  v_message public.session_messages%ROWTYPE;
  v_body text;
  v_bgm_action text;
  v_bgm_id uuid;
  v_stop_bgm boolean := false;
  v_apply_bgm boolean := false;
  v_se_id uuid;
  v_fire_se boolean := false;
BEGIN
  SELECT * INTO v_room
  FROM public.session_rooms
  WHERE id = p_room_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'room not found';
  END IF;
  IF v_room.status <> 'open' THEN
    RAISE EXCEPTION 'room is closed';
  END IF;

  SELECT * INTO v_scene
  FROM public.session_scenes
  WHERE id = p_scene_id AND room_id = p_room_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'scene not found';
  END IF;

  v_bgm_action := COALESCE(v_scene.bgm_action, 'keep');
  IF v_bgm_action = 'stop' THEN
    v_stop_bgm := true;
  ELSIF v_bgm_action = 'play' AND v_scene.bgm_track_id IS NOT NULL THEN
    SELECT id INTO v_bgm_id
    FROM public.session_room_audio_tracks
    WHERE id = v_scene.bgm_track_id
      AND room_id = p_room_id
      AND kind = 'bgm';
    IF FOUND THEN
      v_apply_bgm := true;
    END IF;
  END IF;

  IF v_scene.se_track_id IS NOT NULL THEN
    SELECT id INTO v_se_id
    FROM public.session_room_audio_tracks
    WHERE id = v_scene.se_track_id
      AND room_id = p_room_id
      AND kind = 'se';
    IF FOUND THEN
      v_fire_se := true;
    END IF;
  END IF;

  UPDATE public.session_rooms
  SET current_scene_id = v_scene.id,
      updated_at = now(),
      bgm_track_id = CASE
        WHEN v_stop_bgm THEN NULL
        WHEN v_apply_bgm THEN v_bgm_id
        ELSE bgm_track_id
      END,
      bgm_playing = CASE
        WHEN v_stop_bgm THEN false
        WHEN v_apply_bgm THEN true
        ELSE bgm_playing
      END,
      bgm_started_at = CASE
        WHEN v_stop_bgm THEN NULL
        WHEN v_apply_bgm THEN now()
        ELSE bgm_started_at
      END,
      bgm_base_position_sec = CASE
        WHEN v_stop_bgm THEN 0
        WHEN v_apply_bgm THEN 0
        ELSE bgm_base_position_sec
      END,
      se_event_id = CASE
        WHEN v_fire_se THEN gen_random_uuid()::text
        ELSE se_event_id
      END,
      se_track_id = CASE
        WHEN v_fire_se THEN v_se_id
        ELSE se_track_id
      END,
      se_event_at = CASE
        WHEN v_fire_se THEN now()
        ELSE se_event_at
      END
  WHERE id = p_room_id
  RETURNING * INTO v_room;

  v_body := '場面を' || trim(v_scene.name) || 'に切り替えました';

  INSERT INTO public.session_messages (
    room_id, kind, body, sender_player_id, sender_character_id, speaker_label,
    dice_command, dice_result, system_scene_id
  ) VALUES (
    p_room_id, 'system', v_body, NULL, NULL, NULL,
    NULL, NULL, v_scene.id
  )
  RETURNING * INTO v_message;

  RETURN jsonb_build_object(
    'room', to_jsonb(v_room),
    'scene', to_jsonb(v_scene),
    'message', to_jsonb(v_message)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.switch_session_scene(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.switch_session_scene(uuid, uuid, text) TO service_role;
```

## 確認

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_rooms'
  AND column_name IN (
    'bgm_track_id', 'bgm_playing', 'bgm_started_at', 'bgm_base_position_sec',
    'se_event_id', 'se_track_id', 'se_event_at'
  )
ORDER BY column_name;
-- 7 列あること

SELECT column_name, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_scenes'
  AND column_name IN ('bgm_action', 'bgm_track_id', 'se_track_id')
ORDER BY column_name;
-- bgm_action の既定が keep

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_room_audio_tracks'
ORDER BY ordinal_position;

SELECT polname, polcmd
FROM pg_policy
WHERE polrelid = 'public.session_room_audio_tracks'::regclass;
-- SELECT が 1 件。INSERT / UPDATE / DELETE のポリシーは無いこと

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename = 'session_room_audio_tracks';

SELECT pg_get_functiondef('public.switch_session_scene(uuid, uuid, text)'::regprocedure)
  LIKE '%bgm_playing%';
-- true（切替関数が再生列を更新する）
```
