# セッションルームのパネル（Issue #69）

ステージ上に置く画像オブジェクト用の表を足す。  
Supabase Dashboard の SQL Editor で実行してください（エージェントは DB を直接操作しません）。

**この SQL は 2026-12-09 に、ユーザーが Supabase Dashboard で適用しました。**  
未適用のままでも、既存の部屋機能（チャット・シーン・ダイス・掲示・スポットなど）は動き続けます。パネルの新しいエンドポイントだけが失敗します。

対象は [`session-room-2026-12.sql.md`](./session-room-2026-12.sql.md) 適用済みのデータベースです。部屋データは捨てません。掲示の権限と表は変えません。

## 変更

| 対象 | 内容 |
|------|------|
| `session_room_panels` | パネル。1部屋30枚は Worker が拒否する。書込ポリシーは作らない |
| `image_key` | `panels/<room_id>/<uuid>.<ext>`。Worker が組み立てる |
| `x_pct` / `y_pct` / `width_pct` | ステージに対する左上と幅（%）。高さは画像の縦横比 |
| `visible` | false の行は PL の SELECT に出さない。GM は全行 |

```sql
-- ---------------------------------------------------------------------------
-- パネル。CREATE TABLE だけでは、後から足した列は既存環境に増えない。
-- テーブル作成のあと、列も ADD COLUMN IF NOT EXISTS で揃える。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.session_room_panels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.session_rooms (id) ON DELETE CASCADE,
  image_key text NOT NULL,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  x_pct double precision NOT NULL DEFAULT 35,
  y_pct double precision NOT NULL DEFAULT 35,
  width_pct double precision NOT NULL DEFAULT 30,
  z_order integer NOT NULL DEFAULT 0,
  visible boolean NOT NULL DEFAULT true,
  created_by_player_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS room_id uuid;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS image_key text;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS x_pct double precision NOT NULL DEFAULT 35;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS y_pct double precision NOT NULL DEFAULT 35;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS width_pct double precision NOT NULL DEFAULT 30;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS z_order integer NOT NULL DEFAULT 0;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS visible boolean NOT NULL DEFAULT true;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS created_by_player_id text;
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.session_room_panels
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS session_room_panels_room_z_idx
  ON public.session_room_panels (room_id, z_order, created_at);

-- ---------------------------------------------------------------------------
-- RLS。GM は全行、それ以外の参加者は visible だけ。
-- 書込ポリシーは作らない（Service Role の Worker だけが書く）。
-- ---------------------------------------------------------------------------
ALTER TABLE public.session_room_panels ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fctzs_session_room_panels_select
  ON public.session_room_panels;
CREATE POLICY fctzs_session_room_panels_select
  ON public.session_room_panels
  FOR SELECT TO authenticated
  USING (
    public.is_session_room_participant(room_id)
    AND (
      visible IS TRUE
      OR public.is_session_room_gm(room_id)
    )
  );

GRANT SELECT ON public.session_room_panels TO authenticated;
GRANT ALL ON public.session_room_panels TO service_role;

-- Realtime。非表示行は PL に届かない。Worker は session_rooms の更新も合図にする。
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_room_panels;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
```

## 確認

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'session_room_panels'
ORDER BY ordinal_position;

SELECT polname, polcmd
FROM pg_policy
WHERE polrelid = 'public.session_room_panels'::regclass;
-- SELECT が 1 件。INSERT / UPDATE / DELETE のポリシーは無いこと

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename = 'session_room_panels';
```
