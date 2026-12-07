"use strict";

// 卓用Discordチャンネルの名前・カテゴリ一致・権限上書きを、API呼び出しと切り離して判定する。
const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const READ_MESSAGE_HISTORY = 1n << 16n;
function clipDiscordName(raw, fallback) {
  const text = String(raw || "").trim().replace(/\s+/g, " ");
  if (!text) return fallback;
  return [...text].slice(0, 100).join("");
}

function samePlayerIdSet(left, right) {
  const normalize = (ids) => [...new Set((ids || []).map(id => String(id).trim()).filter(Boolean))].sort();
  const a = normalize(left);
  const b = normalize(right);
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

function discordCategoryKey(raw) {
  return String(raw || "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function findScenarioCategory(channels, scenarioTitle) {
  const name = discordCategoryKey(clipDiscordName(scenarioTitle, ""));
  if (!name) return null;
  const rows = (Array.isArray(channels) ? channels : [])
    .filter(channel => channel && Number(channel.type) === 4 && discordCategoryKey(channel.name) === name);
  if (rows.length === 0) return null;
  rows.sort((a, b) => Number(a.position || 0) - Number(b.position || 0));
  return rows[0];
}

function buildMemberOverwrites({ guildId, botUserId, memberDiscordIds, readonly }) {
  const talk = readonly ? 0n : SEND_MESSAGES;
  const memberAllow = VIEW_CHANNEL | READ_MESSAGE_HISTORY | talk;
  const memberDeny = readonly ? SEND_MESSAGES : 0n;
  // チャンネル上書きに管理権限を載せると、Botが持つ権限でも Missing Permissions になる。
  const botAllow = VIEW_CHANNEL | SEND_MESSAGES | READ_MESSAGE_HISTORY;
  const overwrites = [
    { id: String(guildId), type: 0, allow: "0", deny: VIEW_CHANNEL.toString() }
  ];
  const seen = new Set([String(guildId)]);
  if (botUserId) {
    const botId = String(botUserId);
    seen.add(botId);
    overwrites.push({ id: botId, type: 1, allow: botAllow.toString(), deny: "0" });
  }
  for (const rawId of memberDiscordIds || []) {
    const memberId = String(rawId || "").trim();
    if (!/^\d{5,30}$/.test(memberId) || seen.has(memberId)) continue;
    seen.add(memberId);
    overwrites.push({
      id: memberId,
      type: 1,
      allow: memberAllow.toString(),
      deny: memberDeny.toString()
    });
  }
  return overwrites;
}

module.exports = {
  clipDiscordName,
  samePlayerIdSet,
  findScenarioCategory,
  buildMemberOverwrites
};
