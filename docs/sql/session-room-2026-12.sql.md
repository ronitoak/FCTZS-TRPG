# セッションルーム（Room / Scene / Message）— Issue #7 / #19

決定版定義（`issue-7-spec.md`）準拠。Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。  
**Worker デプロイ前に適用してください。**

既にこのスキーマを適用済みのデータベースへ秘匿の公開範囲（Issue #44）を足すときは、このファイルを再実行せず [`session-dice-visibility-2026-12.sql.md`](./session-dice-visibility-2026-12.sql.md) を実行してください。そちらの SQL も、この文書を書いた時点では本番に未適用です。

通常文の秘匿（Issue #73、`secret_chat`）を既適用のデータベースへ足すときは、このファイルを再実行せず [`session-secret-chat-2026-12.sql.md`](./session-secret-chat-2026-12.sql.md) を実行してください。そちらの SQL も、この文書を書いた時点では本番に未適用です。

> Issue #7 初版 SQL を既に適用済みの場合は、下の「A. 破壊的マイグレーション」を実行してから「B. 決定版スキーマ」を実行してください。  
> 部屋 UI（#9）未公開のため、既存ルームデータの破棄を許容します。Staging でデータが無い場合も同じ手順で問題ありません。

## 設計（命名は定義どおり）

| テーブル | 役割 |
|----------|------|
| `session_rooms` | 卓（`runs`）と 1:1。`status` open/closed・`last_seq`・現在シーン |
| `session_scenes` | 名前・`image_key`（R2）・並び |
| `session_messages` | chat / secret_chat / dice / secret_dice / system / document。秘匿の本文・結果と資料本文は別表。secret_chat の公開行に本文は置かない |
| `session_message_secrets` | 秘匿ダイス結果（jsonb）と秘匿発言の本文（`body`）。SELECT は GM・振った本人・開示先（`can_view_session_message_secret`。種別で分けない）。Realtime 非掲載。既存 DB への公開範囲は [`session-dice-visibility-2026-12.sql.md`](./session-dice-visibility-2026-12.sql.md)、本文列と `secret_chat` は [`session-secret-chat-2026-12.sql.md`](./session-secret-chat-2026-12.sql.md) |
| `session_message_documents` | 資料 title/body。参加者 SELECT。Realtime 非掲載 |
| `session_room_statuses` | ステータス行スナップショット（label/value/max_value）。シートへ書き戻さない |

### 権限

- Worker: `getRoomRole` → capability 表で判定（観戦者ロールは v1 なし）
- RLS: `is_session_room_participant` / `is_session_room_gm` に集約
- `session_messages` の authenticated SELECT は **`kind <> 'system'`**（隠し system）
- 書込ポリシーは authenticated に付けない（Service Role のみ）

### Realtime（Dashboard）

Publication `supabase_realtime` に追加: `session_rooms` / `session_scenes` / `session_messages` / `session_room_statuses`  
**追加しない**: `session_message_secrets` / `session_message_documents`

---

## A. 破壊的マイグレーション（#7 初版 → 決定版）

```sql
-- 旧 Realtime / ポリシー / 関数 / テーブルを撤去（データ破棄）
DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.session_rooms; EXCEPTION WHEN undefined_object THEN NULL; WHEN undefined_table THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.session_scenes; EXCEPTION WHEN undefined_object THEN NULL; WHEN undefined_table THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.session_messages; EXCEPTION WHEN undefined_object THEN NULL; WHEN undefined_table THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.session_room_character_states; EXCEPTION WHEN undefined_object THEN NULL; WHEN undefined_table THEN NULL; END;
END $$;

DROP TABLE IF EXISTS public.session_message_documents CASCADE;
DROP TABLE IF EXISTS public.session_message_secrets CASCADE;
DROP TABLE IF EXISTS public.session_messages CASCADE;
DROP TABLE IF EXISTS public.session_room_statuses CASCADE;
DROP TABLE IF EXISTS public.session_room_character_states CASCADE;
DROP TABLE IF EXISTS public.session_scenes CASCADE;
DROP TABLE IF EXISTS public.session_rooms CASCADE;

DROP FUNCTION IF EXISTS public.fctzs_next_session_message_seq(uuid);
DROP FUNCTION IF EXISTS public.switch_session_scene(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.delete_session_scene(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.assign_session_message_seq();
DROP FUNCTION IF EXISTS public.is_session_room_participant(uuid);
DROP FUNCTION IF EXISTS public.is_session_room_gm(uuid);
DROP FUNCTION IF EXISTS public.fctzs_session_room_run_id(uuid);
-- 旧ヘルパーは残しても害はないが、participant 集約は新関数を正とする
```

---

## B. 決定版スキーマ

```sql
-- ---------------------------------------------------------------------------
-- Auth → player / 参加者判定（RLS 用に集約）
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

CREATE OR REPLACE FUNCTION public.is_session_room_gm(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.session_rooms AS sr
    JOIN public.runs AS r ON r.id = sr.run_id
    WHERE sr.id = p_room_id
      AND r.gm_id IS NOT NULL
      AND r.gm_id = public.fctzs_auth_player_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_session_room_participant(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_session_room_gm(p_room_id)
    OR EXISTS (
      SELECT 1
      FROM public.session_rooms AS sr
      JOIN public.run_players AS rp ON rp.run_id = sr.run_id
      WHERE sr.id = p_room_id
        AND rp.player_id = public.fctzs_auth_player_id()
    );
$$;

-- 旧名互換エイリアス（既存ポリシー移行用）
CREATE OR REPLACE FUNCTION public.fctzs_is_run_gm(p_run_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.runs AS r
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
      SELECT 1 FROM public.run_players AS rp
      WHERE rp.run_id = p_run_id
        AND rp.player_id = public.fctzs_auth_player_id()
    );
$$;

REVOKE ALL ON FUNCTION public.fctzs_auth_player_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_session_room_run_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_session_room_gm(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_session_room_participant(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_is_run_gm(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fctzs_is_run_participant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fctzs_auth_player_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_session_room_run_id(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_session_room_gm(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_session_room_participant(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_is_run_gm(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fctzs_is_run_participant(text) TO authenticated;

-- ---------------------------------------------------------------------------
-- session_rooms
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id text NOT NULL REFERENCES public.runs (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  current_scene_id uuid NULL,
  last_seq bigint NOT NULL DEFAULT 0,
  created_by text NULL,
  user_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_rooms_run_id_unique UNIQUE (run_id)
);

CREATE INDEX IF NOT EXISTS session_rooms_status_idx ON public.session_rooms (status);

-- ---------------------------------------------------------------------------
-- session_scenes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_scenes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  image_key text NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_by text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_scenes_room_sort_idx
  ON public.session_scenes (room_id, sort_order, created_at);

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
-- session_messages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('chat', 'secret_chat', 'dice', 'secret_dice', 'system', 'document')),
  body text NULL,
  sender_player_id text NULL,
  sender_character_id text NULL REFERENCES public.characters (id) ON DELETE SET NULL,
  speaker_label text NULL,
  dice_command text NULL,
  dice_result jsonb NULL,
  system_scene_id uuid NULL REFERENCES public.session_scenes (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_messages_room_seq_unique UNIQUE (room_id, seq),
  CONSTRAINT session_messages_chat_body_check CHECK (
    kind <> 'chat' OR char_length(trim(body)) > 0
  ),
  CONSTRAINT session_messages_document_body_null_check CHECK (
    kind <> 'document' OR body IS NULL
  ),
  CONSTRAINT session_messages_secret_result_null_check CHECK (
    kind <> 'secret_dice' OR dice_result IS NULL
  ),
  CONSTRAINT session_messages_secret_chat_body_null_check CHECK (
    kind <> 'secret_chat' OR body IS NULL
  )
);

CREATE INDEX IF NOT EXISTS session_messages_room_kind_seq_idx
  ON public.session_messages (room_id, kind, seq);

-- ---------------------------------------------------------------------------
-- session_message_secrets
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_message_secrets (
  message_id uuid PRIMARY KEY REFERENCES public.session_messages (id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  dice_result jsonb NULL,
  body text NULL,
  visibility text NOT NULL DEFAULT 'gm' CHECK (visibility IN ('gm', 'selected')),
  visible_to_player_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_message_secrets_payload_check CHECK (
    (
      dice_result IS NOT NULL
      AND body IS NULL
    )
    OR (
      dice_result IS NULL
      AND body IS NOT NULL
      AND char_length(trim(body)) BETWEEN 1 AND 2000
    )
  )
);

CREATE INDEX IF NOT EXISTS session_message_secrets_room_idx
  ON public.session_message_secrets (room_id);

-- ---------------------------------------------------------------------------
-- session_message_documents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_message_documents (
  message_id uuid PRIMARY KEY REFERENCES public.session_messages (id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_message_documents_room_idx
  ON public.session_message_documents (room_id);

-- ---------------------------------------------------------------------------
-- session_room_statuses（行単位スナップショット）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_room_statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  character_id text NOT NULL REFERENCES public.characters (id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(trim(label)) > 0),
  value integer NOT NULL,
  max_value integer NULL,
  sort_order integer NOT NULL DEFAULT 0,
  updated_by text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_room_statuses_unique UNIQUE (room_id, character_id, label)
);

CREATE INDEX IF NOT EXISTS session_room_statuses_room_char_idx
  ON public.session_room_statuses (room_id, character_id, sort_order);

-- ---------------------------------------------------------------------------
-- seq 採番トリガー（定義 §3）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_session_message_seq()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq bigint;
BEGIN
  UPDATE public.session_rooms
  SET last_seq = last_seq + 1,
      updated_at = now()
  WHERE id = NEW.room_id
  RETURNING last_seq INTO v_seq;

  IF v_seq IS NULL THEN
    RAISE EXCEPTION 'session_room not found: %', NEW.room_id;
  END IF;

  NEW.seq := v_seq;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_assign_session_message_seq ON public.session_messages;
CREATE TRIGGER trg_assign_session_message_seq
  BEFORE INSERT ON public.session_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_session_message_seq();

-- ---------------------------------------------------------------------------
-- シーン切替 RPC（原子）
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

  UPDATE public.session_rooms
  SET current_scene_id = v_scene.id,
      updated_at = now()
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
-- シーン削除 RPC（現在シーンなら最小 sort_order へ移動＋隠し system）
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
-- 秘匿結果の可視（GM・振った本人・selected の開示先）
-- 'all' は secrets 行を作らない。既存行の DEFAULT は 'gm'。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_view_session_message_secret(p_message_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.session_message_secrets AS s
    JOIN public.session_messages AS m ON m.id = s.message_id
    WHERE s.message_id = p_message_id
      AND (
        public.is_session_room_gm(s.room_id)
        OR (
          m.sender_player_id IS NOT NULL
          AND m.sender_player_id = public.fctzs_auth_player_id()
        )
        OR (
          s.visibility = 'selected'
          AND public.fctzs_auth_player_id() IS NOT NULL
          AND public.fctzs_auth_player_id() = ANY (s.visible_to_player_ids)
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.can_view_session_message_secret(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_view_session_message_secret(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_scenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_message_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_message_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_room_statuses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_session_rooms_select_participant ON public.session_rooms;
CREATE POLICY fctzs_session_rooms_select_participant ON public.session_rooms
  FOR SELECT TO authenticated
  USING (public.is_session_room_participant(id));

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

DROP POLICY IF EXISTS fctzs_session_messages_select_participant ON public.session_messages;
CREATE POLICY fctzs_session_messages_select_participant ON public.session_messages
  FOR SELECT TO authenticated
  USING (
    public.is_session_room_participant(room_id)
    AND kind <> 'system'
  );

DROP POLICY IF EXISTS fctzs_session_message_secrets_gm_select ON public.session_message_secrets;
DROP POLICY IF EXISTS fctzs_session_message_secrets_select_viewer ON public.session_message_secrets;
CREATE POLICY fctzs_session_message_secrets_select_viewer ON public.session_message_secrets
  FOR SELECT TO authenticated
  USING (public.can_view_session_message_secret(message_id));

DROP POLICY IF EXISTS fctzs_session_message_documents_select_participant ON public.session_message_documents;
CREATE POLICY fctzs_session_message_documents_select_participant ON public.session_message_documents
  FOR SELECT TO authenticated
  USING (public.is_session_room_participant(room_id));

DROP POLICY IF EXISTS fctzs_session_room_statuses_select_participant ON public.session_room_statuses;
CREATE POLICY fctzs_session_room_statuses_select_participant ON public.session_room_statuses
  FOR SELECT TO authenticated
  USING (public.is_session_room_participant(room_id));

GRANT SELECT ON public.session_rooms TO authenticated;
GRANT SELECT ON public.session_scenes TO authenticated;
GRANT SELECT ON public.session_messages TO authenticated;
GRANT SELECT ON public.session_message_secrets TO authenticated;
GRANT SELECT ON public.session_message_documents TO authenticated;
GRANT SELECT ON public.session_room_statuses TO authenticated;

GRANT ALL ON public.session_rooms TO service_role;
GRANT ALL ON public.session_scenes TO service_role;
GRANT ALL ON public.session_messages TO service_role;
GRANT ALL ON public.session_message_secrets TO service_role;
GRANT ALL ON public.session_message_documents TO service_role;
GRANT ALL ON public.session_room_statuses TO service_role;

-- Realtime publication（secrets / documents は載せない）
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
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_statuses;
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

SELECT schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename LIKE 'session_%'
ORDER BY tablename;
-- secrets / documents が無いこと
```

## Staging メモ

1. 非参加者 JWT で SELECT → 0 件
2. 範囲外の PL JWT で secrets → 0 件。振った本人と selected の開示先は自分の行だけ見える。messages に system が混ざらない
3. closed 後に `include_system` は Worker API 経由のみ（RLS は常に system 除外）
4. authenticated 直 INSERT は拒否
```
