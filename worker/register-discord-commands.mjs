// 手元に Bot トークンがあるときだけ使う登録スクリプト。
// Secret を後から見られない場合は、Worker の /api/discord/register-session-command を使う。
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { registerSessionSlashCommand } = require("./discord-session-command.cjs");

const token = process.env.DISCORD_BOT_TOKEN || "";
const guildId = process.env.DISCORD_GUILD_ID || "";

if (!token) {
  console.error("DISCORD_BOT_TOKEN が必要です。トークンはコマンド履歴に残さないでください。");
  process.exit(1);
}

try {
  const result = await registerSessionSlashCommand(token, guildId);
  console.log(`${result.action === "updated" ? "更新しました" : "登録しました"}: /${result.name} (guild ${result.guild_id})`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
