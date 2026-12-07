# 秘匿ダイスの公開範囲（Issue #44）

`session_message_secrets` に公開範囲を足し、RLS を「GM のみ」から「GM・振った本人・開示先」へ変える。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は本番に未適用です。Worker をデプロイする前に実行してください。**  
既に [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md) を適用済みのデータベースが対象です。部屋データは捨てません。

## 変更

| 対象 | 内容 |
|------|------|
| `session_message_secrets.visibility` | `text NOT NULL DEFAULT 'gm'`。`'gm'` または `'selected'`。既存行は DEFAULT で `'gm'` |
| `session_message_secrets.visible_to_player_ids` | `text[] NOT NULL DEFAULT '{}'`。`'selected'` の開示先 |
| RLS | `fctzs_session_message_secrets_gm_select` を外し、`can_view_session_message_secret(message_id)` で SELECT |

`'all'`（全員）は secrets 行を作らず、`session_messages.kind = 'dice'` の `dice_result` に残します。  
Realtime publication には secrets を追加しません。

```sql
-- ---------------------------------------------------------------------------
-- 列追加。既存の秘匿行は visibility='gm' / 開示先なし（旧仕様と等価）
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_message_secrets
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'gm';

ALTER TABLE public.session_message_secrets
  ADD COLUMN IF NOT EXISTS visible_to_player_ids text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_message_secrets_visibility_check'
  ) THEN
    ALTER TABLE public.session_message_secrets
      ADD CONSTRAINT session_message_secrets_visibility_check
      CHECK (visibility IN ('gm', 'selected'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- GM・振った本人・selected の開示先だけ SELECT できる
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

DROP POLICY IF EXISTS fctzs_session_message_secrets_gm_select ON public.session_message_secrets;
DROP POLICY IF EXISTS fctzs_session_message_secrets_select_viewer ON public.session_message_secrets;
CREATE POLICY fctzs_session_message_secrets_select_viewer ON public.session_message_secrets
  FOR SELECT TO authenticated
  USING (public.can_view_session_message_secret(message_id));
```

## 確認

```sql
SELECT column_name, column_default, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_message_secrets'
  AND column_name IN ('visibility', 'visible_to_player_ids')
ORDER BY column_name;

SELECT polname
FROM pg_policy
WHERE polrelid = 'public.session_message_secrets'::regclass
ORDER BY polname;
-- fctzs_session_message_secrets_select_viewer があり、
-- fctzs_session_message_secrets_gm_select が無いこと

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename = 'session_message_secrets';
-- 0 件（secrets は配信しない）
```
