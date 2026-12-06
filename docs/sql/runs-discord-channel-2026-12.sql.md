# runs に Discord チャンネル ID を保存する

卓作成時、または卓詳細から作ったテキストチャンネルの ID を卓に残す。完結時の閲覧専用・削除と、PL 増減時の権限更新に使う。

Worker をデプロイする前に、Supabase の SQL Editor で実行する。

```sql
ALTER TABLE public.runs
  ADD COLUMN IF NOT EXISTS discord_channel_id text;
```

確認:

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'runs'
  AND column_name = 'discord_channel_id';
```
