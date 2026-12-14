# セッションルーム Realtime 差分配信（Issue #92）

公開行は Postgres Changes のペイロードを画面へ載せる。秘匿の本文・結果は公開行に置かない。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は本番に未適用です。Worker をデプロイする前に実行してください。**  
既に [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md)、[`session-audio-2026-12.sql.md`](./session-audio-2026-12.sql.md)、[`session-room-panels-2026-12.sql.md`](./session-room-panels-2026-12.sql.md) を適用済みのデータベースが対象です。部屋データは捨てません。

`session_message_secrets` と `session_message_documents` は publication に追加しません。

## 変更

| 対象 | 内容 |
|------|------|
| `session_rooms.current_scene_image_key` | `text NULL`。現在シーンの `image_key`。シーン無しは NULL |
| `session_messages.client_nonce` | `text NULL`。任意。権限判定には使わない |
| `switch_session_scene` / `delete_session_scene` | `current_scene_id` と同じ UPDATE で `current_scene_image_key` も書く |
| 現在シーンの画像差し替え | `session_scenes.image_key` の UPDATE と同じトランザクションで部屋のキーを追従 |
| `session_scenes` の SELECT | GM のみ。参加者の「現在シーンだけ」は外す |
| publication | `session_room_panels` が未追加なら追加する。secrets / documents は追加しない |

## 適用前確認

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'session_rooms' AND column_name = 'current_scene_image_key')
    OR (table_name = 'session_messages' AND column_name = 'client_nonce')
  )
ORDER BY table_name, column_name;
-- 未適用なら 0 行

SELECT polname, pg_get_expr(polqual, polrelid) AS using_expr
FROM pg_policy
WHERE polrelid = 'public.session_scenes'::regclass
  AND polcmd = 'r';
-- 適用前は fctzs_session_scenes_select_participant（参加者は現在シーン）

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename IN (
    'session_room_panels',
    'session_message_secrets',
    'session_message_documents'
  )
ORDER BY tablename;
-- secrets / documents は 0 行。panels は以前の SQL で入っていることが多い
```

## 適用

```sql
-- ---------------------------------------------------------------------------
-- 列。既存部屋の image_key はバックフィルする。client_nonce は NULL のまま
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS current_scene_image_key text NULL;

ALTER TABLE public.session_messages
  ADD COLUMN IF NOT EXISTS client_nonce text NULL;

UPDATE public.session_rooms AS sr
SET current_scene_image_key = sc.image_key
FROM public.session_scenes AS sc
WHERE sr.current_scene_id = sc.id
  AND sr.current_scene_image_key IS DISTINCT FROM sc.image_key;

UPDATE public.session_rooms
SET current_scene_image_key = NULL
WHERE current_scene_id IS NULL
  AND current_scene_image_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 現在シーンの画像差し替え・取り外し。シーン行の UPDATE と同じトランザクションで部屋を追従する
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_session_room_scene_image_key()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.session_rooms
  SET current_scene_image_key = NEW.image_key,
      updated_at = now()
  WHERE id = NEW.room_id
    AND current_scene_id = NEW.id
    AND current_scene_image_key IS DISTINCT FROM NEW.image_key;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_session_room_scene_image_key() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_sync_session_room_scene_image_key ON public.session_scenes;
CREATE TRIGGER trg_sync_session_room_scene_image_key
  AFTER UPDATE OF image_key ON public.session_scenes
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_session_room_scene_image_key();

-- ---------------------------------------------------------------------------
-- シーン切替。BGM / SE は session-audio の定義を維持し、画像キーを同じ UPDATE に足す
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
      current_scene_image_key = v_scene.image_key,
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

-- ---------------------------------------------------------------------------
-- 現在シーン削除。次シーンが無ければ id も image_key も NULL
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_session_scene(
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
  v_target public.session_scenes%ROWTYPE;
  v_next public.session_scenes%ROWTYPE;
  v_message public.session_messages%ROWTYPE;
  v_is_current boolean;
  v_body text;
  v_has_next boolean := false;
  v_has_message boolean := false;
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

  SELECT * INTO v_target
  FROM public.session_scenes
  WHERE id = p_scene_id AND room_id = p_room_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'scene not found';
  END IF;

  v_is_current := (v_room.current_scene_id IS NOT NULL AND v_room.current_scene_id = v_target.id);

  DELETE FROM public.session_scenes WHERE id = v_target.id;

  IF v_is_current THEN
    SELECT * INTO v_next
    FROM public.session_scenes
    WHERE room_id = p_room_id
    ORDER BY sort_order ASC, created_at ASC
    LIMIT 1;
    v_has_next := FOUND;

    UPDATE public.session_rooms
    SET current_scene_id = CASE WHEN v_has_next THEN v_next.id ELSE NULL END,
        current_scene_image_key = CASE WHEN v_has_next THEN v_next.image_key ELSE NULL END,
        updated_at = now()
    WHERE id = p_room_id
    RETURNING * INTO v_room;

    IF v_has_next THEN
      v_body := '場面を' || trim(v_next.name) || 'に切り替えました';
    ELSE
      v_body := '場面を（背景なし）に切り替えました';
    END IF;

    INSERT INTO public.session_messages (
      room_id, kind, body, sender_player_id, sender_character_id, speaker_label,
      dice_command, dice_result, system_scene_id
    ) VALUES (
      p_room_id, 'system', v_body, NULL, NULL, NULL,
      NULL, NULL, CASE WHEN v_has_next THEN v_next.id ELSE NULL END
    )
    RETURNING * INTO v_message;
    v_has_message := FOUND;
  ELSE
    SELECT * INTO v_room FROM public.session_rooms WHERE id = p_room_id;
  END IF;

  RETURN jsonb_build_object(
    'room', to_jsonb(v_room),
    'deleted_scene_id', p_scene_id,
    'current_scene', CASE WHEN v_has_next THEN to_jsonb(v_next) ELSE NULL END,
    'message', CASE WHEN v_has_message THEN to_jsonb(v_message) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_session_scene(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_session_scene(uuid, uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- シーン行の SELECT は GM のみ。PL は rooms.current_scene_image_key で背景を受け取る
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS fctzs_session_scenes_select_participant ON public.session_scenes;
DROP POLICY IF EXISTS fctzs_session_scenes_select_gm ON public.session_scenes;
CREATE POLICY fctzs_session_scenes_select_gm ON public.session_scenes
  FOR SELECT TO authenticated
  USING (public.is_session_room_gm(room_id));

-- ---------------------------------------------------------------------------
-- publication。panels が無いときだけ足す。secrets / documents は足さない
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'session_room_panels'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_panels;
  END IF;
END $$;
```

## 適用後確認

```sql
SELECT column_name, is_nullable, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'session_rooms' AND column_name = 'current_scene_image_key')
    OR (table_name = 'session_messages' AND column_name = 'client_nonce')
  )
ORDER BY table_name, column_name;
-- どちらも text / YES

SELECT COUNT(*) AS mismatched
FROM public.session_rooms AS sr
JOIN public.session_scenes AS sc ON sc.id = sr.current_scene_id
WHERE sr.current_scene_image_key IS DISTINCT FROM sc.image_key;
-- 0

SELECT COUNT(*) AS scene_without_key
FROM public.session_rooms
WHERE current_scene_id IS NULL
  AND current_scene_image_key IS NOT NULL;
-- 0

SELECT polname
FROM pg_policy
WHERE polrelid = 'public.session_scenes'::regclass
ORDER BY polname;
-- fctzs_session_scenes_select_gm があり、
-- fctzs_session_scenes_select_participant が無いこと

SELECT pg_get_functiondef('public.switch_session_scene(uuid, uuid, text)'::regprocedure)
  LIKE '%current_scene_image_key%';
-- true

SELECT tgname
FROM pg_trigger
WHERE tgname = 'trg_sync_session_room_scene_image_key'
  AND tgrelid = 'public.session_scenes'::regclass;
-- 1 行

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename IN (
    'session_room_panels',
    'session_message_secrets',
    'session_message_documents'
  )
ORDER BY tablename;
-- session_room_panels のみ。secrets / documents は 0 行
```

## ロールバック

適用前のシーン SELECT（参加者は現在シーンのみ）と、画像キーを書かない切替・削除関数へ戻す。  
`session_room_panels` の publication は以前のパネル SQL が追加しているため、ここでは外さない。

```sql
DROP TRIGGER IF EXISTS trg_sync_session_room_scene_image_key ON public.session_scenes;
DROP FUNCTION IF EXISTS public.sync_session_room_scene_image_key();

-- 切替・削除は session-audio / session-room の定義（current_scene_image_key を書かない）へ戻す。
-- 列を落とす前に関数を置き換える。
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
  SELECT * INTO v_room FROM public.session_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'room not found'; END IF;
  IF v_room.status <> 'open' THEN RAISE EXCEPTION 'room is closed'; END IF;
  SELECT * INTO v_scene FROM public.session_scenes WHERE id = p_scene_id AND room_id = p_room_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'scene not found'; END IF;

  v_bgm_action := COALESCE(v_scene.bgm_action, 'keep');
  IF v_bgm_action = 'stop' THEN
    v_stop_bgm := true;
  ELSIF v_bgm_action = 'play' AND v_scene.bgm_track_id IS NOT NULL THEN
    SELECT id INTO v_bgm_id
    FROM public.session_room_audio_tracks
    WHERE id = v_scene.bgm_track_id AND room_id = p_room_id AND kind = 'bgm';
    IF FOUND THEN v_apply_bgm := true; END IF;
  END IF;
  IF v_scene.se_track_id IS NOT NULL THEN
    SELECT id INTO v_se_id
    FROM public.session_room_audio_tracks
    WHERE id = v_scene.se_track_id AND room_id = p_room_id AND kind = 'se';
    IF FOUND THEN v_fire_se := true; END IF;
  END IF;

  UPDATE public.session_rooms
  SET current_scene_id = v_scene.id,
      updated_at = now(),
      bgm_track_id = CASE WHEN v_stop_bgm THEN NULL WHEN v_apply_bgm THEN v_bgm_id ELSE bgm_track_id END,
      bgm_playing = CASE WHEN v_stop_bgm THEN false WHEN v_apply_bgm THEN true ELSE bgm_playing END,
      bgm_started_at = CASE WHEN v_stop_bgm THEN NULL WHEN v_apply_bgm THEN now() ELSE bgm_started_at END,
      bgm_base_position_sec = CASE WHEN v_stop_bgm THEN 0 WHEN v_apply_bgm THEN 0 ELSE bgm_base_position_sec END,
      se_event_id = CASE WHEN v_fire_se THEN gen_random_uuid()::text ELSE se_event_id END,
      se_track_id = CASE WHEN v_fire_se THEN v_se_id ELSE se_track_id END,
      se_event_at = CASE WHEN v_fire_se THEN now() ELSE se_event_at END
  WHERE id = p_room_id
  RETURNING * INTO v_room;

  v_body := '場面を' || trim(v_scene.name) || 'に切り替えました';
  INSERT INTO public.session_messages (
    room_id, kind, body, sender_player_id, sender_character_id, speaker_label,
    dice_command, dice_result, system_scene_id
  ) VALUES (
    p_room_id, 'system', v_body, NULL, NULL, NULL, NULL, NULL, v_scene.id
  )
  RETURNING * INTO v_message;

  RETURN jsonb_build_object('room', to_jsonb(v_room), 'scene', to_jsonb(v_scene), 'message', to_jsonb(v_message));
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_session_scene(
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
  v_target public.session_scenes%ROWTYPE;
  v_next public.session_scenes%ROWTYPE;
  v_message public.session_messages%ROWTYPE;
  v_is_current boolean;
  v_body text;
  v_has_next boolean := false;
  v_has_message boolean := false;
BEGIN
  SELECT * INTO v_room FROM public.session_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'room not found'; END IF;
  IF v_room.status <> 'open' THEN RAISE EXCEPTION 'room is closed'; END IF;
  SELECT * INTO v_target FROM public.session_scenes WHERE id = p_scene_id AND room_id = p_room_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'scene not found'; END IF;
  v_is_current := (v_room.current_scene_id IS NOT NULL AND v_room.current_scene_id = v_target.id);
  DELETE FROM public.session_scenes WHERE id = v_target.id;
  IF v_is_current THEN
    SELECT * INTO v_next FROM public.session_scenes
    WHERE room_id = p_room_id ORDER BY sort_order ASC, created_at ASC LIMIT 1;
    v_has_next := FOUND;
    UPDATE public.session_rooms
    SET current_scene_id = CASE WHEN v_has_next THEN v_next.id ELSE NULL END,
        updated_at = now()
    WHERE id = p_room_id
    RETURNING * INTO v_room;
    IF v_has_next THEN
      v_body := '場面を' || trim(v_next.name) || 'に切り替えました';
    ELSE
      v_body := '場面を（背景なし）に切り替えました';
    END IF;
    INSERT INTO public.session_messages (
      room_id, kind, body, sender_player_id, sender_character_id, speaker_label,
      dice_command, dice_result, system_scene_id
    ) VALUES (
      p_room_id, 'system', v_body, NULL, NULL, NULL,
      NULL, NULL, CASE WHEN v_has_next THEN v_next.id ELSE NULL END
    )
    RETURNING * INTO v_message;
    v_has_message := FOUND;
  ELSE
    SELECT * INTO v_room FROM public.session_rooms WHERE id = p_room_id;
  END IF;
  RETURN jsonb_build_object(
    'room', to_jsonb(v_room),
    'deleted_scene_id', p_scene_id,
    'current_scene', CASE WHEN v_has_next THEN to_jsonb(v_next) ELSE NULL END,
    'message', CASE WHEN v_has_message THEN to_jsonb(v_message) ELSE NULL END
  );
END;
$$;

DROP POLICY IF EXISTS fctzs_session_scenes_select_gm ON public.session_scenes;
DROP POLICY IF EXISTS fctzs_session_scenes_select_participant ON public.session_scenes;
CREATE POLICY fctzs_session_scenes_select_participant ON public.session_scenes
  FOR SELECT TO authenticated
  USING (
    public.is_session_room_gm(room_id)
    OR (
      public.is_session_room_participant(room_id)
      AND id = (
        SELECT sr.current_scene_id
        FROM public.session_rooms AS sr
        WHERE sr.id = session_scenes.room_id
      )
    )
  );

ALTER TABLE public.session_rooms DROP COLUMN IF EXISTS current_scene_image_key;
ALTER TABLE public.session_messages DROP COLUMN IF EXISTS client_nonce;
```
