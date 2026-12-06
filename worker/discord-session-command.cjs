"use strict";

// Discordの /session で受け取る卓・日時・配信URLを、サイトのセッション予定と同じ形へ揃える。
const SESSION_SLASH_COMMAND_NAME = "session";
const DISCORD_API_BASE_URL = "https://discord.com/api/v10";

const SESSION_SLASH_COMMAND = Object.freeze({
  name: SESSION_SLASH_COMMAND_NAME,
  name_localizations: { ja: "セッション予定" },
  description: "既存の卓にセッション予定を1件追加する",
  options: [
    {
      type: 3,
      name: "run",
      name_localizations: { ja: "卓" },
      description: "卓名。入力すると候補が出ます",
      required: true,
      autocomplete: true
    },
    {
      type: 3,
      name: "start",
      name_localizations: { ja: "開始" },
      description: "日本時間。例: 12/10 20:00。入力すると候補が出ます",
      required: true,
      autocomplete: true
    },
    {
      type: 3,
      name: "title",
      name_localizations: { ja: "回" },
      description: "回のタイトル。例: Part2（空でも可）",
      required: false
    },
    {
      type: 3,
      name: "stream",
      name_localizations: { ja: "配信" },
      description: "配信URL。http:// または https://（空でも可）",
      required: false
    }
  ]
});

function jstDateParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day)
  };
}

function shiftJstDate(parts, days) {
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate()
  };
}

function isRealDate(year, month, day) {
  const utc = new Date(Date.UTC(year, month - 1, day));
  return utc.getUTCFullYear() === year
    && utc.getUTCMonth() === month - 1
    && utc.getUTCDate() === day;
}

function toJstIso(year, month, day, hour, minute) {
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  const hh = String(hour).padStart(2, "0");
  const mi = String(minute).padStart(2, "0");
  return `${year}-${mm}-${dd}T${hh}:${mi}:00+09:00`;
}

function formatMonthDay(parts) {
  return `${parts.month}/${parts.day}`;
}

/**
 * 年なしは今年。その日時が現在より前なら翌年。年を書いた場合はその年のまま。
 * 返り値の iso は日本時間のオフセット付き。
 */
function parseSessionStart(raw, now = new Date()) {
  const text = String(raw || "").trim().replace("T", " ").replace(/\s+/g, " ");
  const full = text.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2}) (\d{1,2}):(\d{2})$/);
  const short = text.match(/^(\d{1,2})[/-](\d{1,2}) (\d{1,2}):(\d{2})$/);
  if (!full && !short) {
    return { ok: false, error: "日時は 12/10 20:00 の形で入れてください（日本時間）。" };
  }

  const hour = Number((full || short)[full ? 4 : 3]);
  const minute = Number((full || short)[full ? 5 : 4]);
  if (hour > 23 || minute > 59) {
    return { ok: false, error: "時刻が正しくありません。" };
  }

  let year;
  let month;
  let day;
  let rollForward = false;
  if (full) {
    year = Number(full[1]);
    month = Number(full[2]);
    day = Number(full[3]);
  } else {
    month = Number(short[1]);
    day = Number(short[2]);
    year = jstDateParts(now).year;
    rollForward = true;
  }

  if (!isRealDate(year, month, day)) {
    return { ok: false, error: "存在しない日付です。" };
  }

  let iso = toJstIso(year, month, day, hour, minute);
  if (rollForward && Date.parse(iso) < now.getTime()) {
    year += 1;
    if (!isRealDate(year, month, day)) {
      return { ok: false, error: "存在しない日付です。" };
    }
    iso = toJstIso(year, month, day, hour, minute);
  }
  if (!Number.isFinite(Date.parse(iso))) {
    return { ok: false, error: "日時を読み取れませんでした。" };
  }
  return { ok: true, iso };
}

function normalizeSessionStreamUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return { ok: true, value: null };
  if (text.length > 2000) return { ok: false, error: "配信URLが長すぎます。" };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "配信URLは http:// または https:// で始めてください。" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "配信URLは http:// または https:// で始めてください。" };
  }
  return { ok: true, value: text };
}

function suggestSessionStarts(query, now = new Date()) {
  const q = String(query || "").trim();
  const today = jstDateParts(now);
  const seeds = [];
  for (let offset = 1; offset <= 4; offset += 1) {
    seeds.push(`${formatMonthDay(shiftJstDate(today, offset))} 20:00`);
  }
  const dateOnly = q.match(/^(\d{1,2})[/-](\d{1,2})$/);
  if (dateOnly) {
    const label = `${Number(dateOnly[1])}/${Number(dateOnly[2])}`;
    seeds.unshift(`${label} 20:00`);
  }
  const seen = new Set();
  const choices = [];
  for (const seed of seeds) {
    if (seen.has(seed)) continue;
    if (q && !seed.startsWith(q) && !seed.includes(q)) continue;
    seen.add(seed);
    choices.push({ name: seed, value: seed });
    if (choices.length >= 25) break;
  }
  return choices;
}

function buildRunChoices(runs, query) {
  const q = String(query || "").trim().toLowerCase();
  const rows = (Array.isArray(runs) ? runs : [])
    .filter(run => run?.id)
    .filter(run => String(run.status || "") !== "done")
    .filter(run => {
      if (!q) return true;
      const title = String(run.title || "").toLowerCase();
      const id = String(run.id).toLowerCase();
      return title.includes(q) || id.includes(q);
    })
    .sort((a, b) => String(a.title || a.id).localeCompare(String(b.title || b.id), "ja"))
    .slice(0, 25);

  const titleCount = new Map();
  for (const run of rows) {
    const key = String(run.title || "");
    titleCount.set(key, (titleCount.get(key) || 0) + 1);
  }

  return rows.map(run => {
    const title = String(run.title || run.id);
    const duplicated = (titleCount.get(String(run.title || "")) || 0) > 1;
    const name = duplicated ? `${title}（${run.id}）` : title;
    return {
      name: name.slice(0, 100),
      value: String(run.id).slice(0, 100)
    };
  });
}

async function discordBotFetch(token, path, options = {}) {
  const response = await fetch(`${DISCORD_API_BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bot ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { message: text.slice(0, 200) };
    }
  }
  if (!response.ok) {
    const message = body?.message || `Discord API ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body;
}

/** 既存の /session があれば更新し、無ければ追加する。他のコマンドは消さない。 */
async function registerSessionSlashCommand(token, guildId) {
  if (!token) {
    throw new Error("DISCORD_BOT_TOKEN がありません");
  }
  const guild = String(guildId || "").trim();
  if (!/^\d{5,30}$/.test(guild)) {
    throw new Error("guild_id はサーバー ID（数字）です");
  }
  const app = await discordBotFetch(token, "/oauth2/applications/@me");
  const commandPath = `/applications/${app.id}/guilds/${guild}/commands`;
  const existing = await discordBotFetch(token, commandPath);
  const current = (Array.isArray(existing) ? existing : []).find(command => command.name === SESSION_SLASH_COMMAND.name);
  if (current?.id) {
    await discordBotFetch(token, `${commandPath}/${current.id}`, {
      method: "PATCH",
      body: JSON.stringify(SESSION_SLASH_COMMAND)
    });
    return { action: "updated", name: SESSION_SLASH_COMMAND.name, guild_id: guild };
  }
  await discordBotFetch(token, commandPath, {
    method: "POST",
    body: JSON.stringify(SESSION_SLASH_COMMAND)
  });
  return { action: "created", name: SESSION_SLASH_COMMAND.name, guild_id: guild };
}

function formatSessionStartJst(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso || "");
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(date);
}

module.exports = {
  SESSION_SLASH_COMMAND_NAME,
  SESSION_SLASH_COMMAND,
  parseSessionStart,
  normalizeSessionStreamUrl,
  suggestSessionStarts,
  buildRunChoices,
  formatSessionStartJst,
  registerSessionSlashCommand
};
