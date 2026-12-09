# 秘匿発言（Issue #73、secret_chat）

通常文で公開範囲が「全員」以外のとき、本文を `session_message_secrets.body` に置き、公開行 `session_messages` には本文を残さない。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は 2026-12-09 に、ユーザーが Supabase Dashboard で適用しました。**  
既に [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md) を適用済みのデータベースが対象です。部屋データは捨てません。  
未適用のままでも、既存の chat / dice / secret_dice / document は動き続けます。失敗し得るのは `secret_chat` の投稿と、その行を含む取得だけです。

閲覧判定の関数 `can_view_session_message_secret` と RLS ポリシーは作り直しません。secret_chat も同じ関数を使います。  
Realtime publication には secrets を追加しません。

## 変更

| 対象 | 内容 |
|------|------|
| `session_messages.kind` | `'secret_chat'` を許可 |
| `session_messages` | `kind = 'secret_chat'` の行は `body` が NULL |
| `session_message_secrets.body` | 秘匿発言の本文。`text NULL`。1〜2000 字 |
| `session_message_secrets.dice_result` | NULL 可。secret_dice は従来どおり結果だけ、secret_chat は本文だけ |

```sql
-- ---------------------------------------------------------------------------
-- kind に secret_chat を足す。既存の chat / dice / secret_dice / system / document はそのまま
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'session_messages'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%secret_dice%'
      AND pg_get_constraintdef(con.oid) LIKE '%''chat''%'
      AND pg_get_constraintdef(con.oid) NOT LIKE '%secret_chat%'
  LOOP
    EXECUTE format('ALTER TABLE public.session_messages DROP CONSTRAINT %I', r.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_messages_kind_check'
      AND conrelid = 'public.session_messages'::regclass
  ) THEN
    ALTER TABLE public.session_messages
      ADD CONSTRAINT session_messages_kind_check
      CHECK (kind IN ('chat', 'secret_chat', 'dice', 'secret_dice', 'system', 'document'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_messages_secret_chat_body_null_check'
      AND conrelid = 'public.session_messages'::regclass
  ) THEN
    ALTER TABLE public.session_messages
      ADD CONSTRAINT session_messages_secret_chat_body_null_check
      CHECK (kind <> 'secret_chat' OR body IS NULL);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 本文列。secret_dice の既存行は body NULL / dice_result ありのまま
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_message_secrets
  ADD COLUMN IF NOT EXISTS body text NULL;

ALTER TABLE public.session_message_secrets
  ALTER COLUMN dice_result DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_message_secrets_payload_check'
      AND conrelid = 'public.session_message_secrets'::regclass
  ) THEN
    ALTER TABLE public.session_message_secrets
      ADD CONSTRAINT session_message_secrets_payload_check
      CHECK (
        (
          dice_result IS NOT NULL
          AND body IS NULL
        )
        OR (
          dice_result IS NULL
          AND body IS NOT NULL
          AND char_length(trim(body)) BETWEEN 1 AND 2000
        )
      );
  END IF;
END $$;
```

## 確認

```sql
SELECT column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_message_secrets'
  AND column_name IN ('body', 'dice_result')
ORDER BY column_name;
-- body が NULL 可、dice_result も NULL 可

SELECT pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.session_messages'::regclass
  AND contype = 'c'
  AND pg_get_constraintdef(oid) LIKE '%secret_chat%';
-- kind の CHECK と、secret_chat の body IS NULL

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename = 'session_message_secrets';
-- 0 件（secrets は配信しない）
```
