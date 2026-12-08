# 掲示ボードとスポット表示（Issue #54）

セッションルームに掲示画像と、部屋の状態としてのスポット表示を足す。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は本番に未適用です。** ユーザーが Dashboard で実行します。  
未適用のあいだ、既存の部屋機能（チャット・シーン・ダイスなど）は動き続けます。掲示・スポットの新しいエンドポイントだけが失敗します。

対象は [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md) 適用済みのデータベースです。部屋データは捨てません。

## 変更

| 対象 | 内容 |
|------|------|
| `session_room_board_images` | 掲示画像。1部屋30件は Worker が拒否する。参加者 SELECT のみ。書込ポリシーは作らない |
| `session_rooms.spotlight_id` | 表示ごとに新しい text（UUID）。同じ画像の再表示でも新しい値 |
| `session_rooms.spotlight_image_key` | 表示中画像の R2 キー。非表示は NULL |
| `session_rooms.spotlight_title` | 任意タイトル。非表示は NULL |
| `session_rooms.spotlight_board_image_id` | 掲示由来ならその id。直接アップロードは NULL |

キーの形は Worker が決める。掲示は `board/<room_id>/<uuid>.<ext>`、直接アップロードは `spotlight/<room_id>/<uuid>.<ext>`。  
スポットはメッセージ行を作らない。`session_rooms` は既に Realtime publication に入っているので、列の変更は部屋の更新として届く。

```sql
-- ---------------------------------------------------------------------------
-- 掲示画像。CREATE TABLE だけでは、後から足した列は既存環境に増えない。
-- テーブル作成のあと、列も ADD COLUMN IF NOT EXISTS で揃える。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_room_board_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  image_key text NOT NULL,
  title text NOT NULL DEFAULT '',
  sort_order integer NOT NULL,
  created_by text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS room_id uuid;
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS image_key text;
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS sort_order integer;
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.session_room_board_images
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS session_room_board_images_room_sort_idx
  ON public.session_room_board_images (room_id, sort_order, created_at);

-- ---------------------------------------------------------------------------
-- スポット表示は session_rooms の列。シーン切替と同じく部屋行の変更として配る。
-- CREATE TABLE IF NOT EXISTS では既存の session_rooms に列が増えない。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS spotlight_id text;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS spotlight_image_key text;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS spotlight_title text;

ALTER TABLE public.session_rooms
  ADD COLUMN IF NOT EXISTS spotlight_board_image_id uuid;

-- ---------------------------------------------------------------------------
-- RLS。参加者の SELECT は既存の is_session_room_participant に集約する。
-- 書込ポリシーは作らない（Service Role の Worker だけが書く）。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_room_board_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_session_room_board_images_select_participant
  ON public.session_room_board_images;
CREATE POLICY fctzs_session_room_board_images_select_participant
  ON public.session_room_board_images
  FOR SELECT TO authenticated
  USING (public.is_session_room_participant(room_id));

GRANT SELECT ON public.session_room_board_images TO authenticated;
GRANT ALL ON public.session_room_board_images TO service_role;

-- Realtime。スポット列は既掲載の session_rooms に乗る。掲示の追加・変更・削除用に表を足す。
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_board_images;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
```

## 確認

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_rooms'
  AND column_name LIKE 'spotlight_%'
ORDER BY column_name;
-- 4 列あること

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_room_board_images'
ORDER BY ordinal_position;

SELECT polname, polcmd
FROM pg_policy
WHERE polrelid = 'public.session_room_board_images'::regclass;
-- SELECT が 1 件。INSERT / UPDATE / DELETE のポリシーは無いこと

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename = 'session_room_board_images';
```
