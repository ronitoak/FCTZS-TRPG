// フロント向けAPI、Supabase中継、Discord連携、定期通知を担うWorkerの実エントリ。
import nacl from 'tweetnacl'; // Discord Interactionを信頼する前にEd25519署名を検証する。
import {
  SESSION_SLASH_COMMAND_NAME,
  parseSessionStart,
  normalizeSessionStreamUrl,
  suggestSessionStarts,
  buildRunChoices,
  formatSessionStartJst,
  registerSessionSlashCommand
} from "./discord-session-command.cjs";
import {
  clipDiscordName,
  samePlayerIdSet,
  findScenarioCategory,
  buildMemberOverwrites
} from "./discord-run-channel.cjs";
import SessionRoom from "./session-room.cjs";
import SessionRoomApi from "./session-room-api.cjs";
import { filterRequiredRejection } from "./postgrest-filter-guard.cjs";
import Feedback from "./feedback.cjs";
import PublicScenarios from "./public-scenarios.cjs";
import Recruitment from "./recruitment.cjs";
import Vote from "./vote.cjs";
import ScenarioClassification from "./scenario-classification.cjs";

// worker/worker.js は実エントリではなく、このファイルをデプロイ対象として扱う。
// URLやテーブル名の散在は変更漏れを生むため、外部契約に関わる固定値をここへ集約する。
// Discord埋め込みリンク用。本番フロントを Pages へ切り替えたら Worker の SITE_URL 変数を更新する。
const DEFAULT_SITE_URL = "https://fctzs.daruji.workers.dev";
function resolveSiteUrl(env) {
  const raw = env?.SITE_URL || DEFAULT_SITE_URL;
  return String(raw).replace(/\/+$/, "");
}
const DISCORD_API_BASE_URL = "https://discord.com/api/v10";
const DISCORD_DEFAULT_NAME = "右坂 弦介";
// フロント（js/utils.js / site-config）と同じ R2 公開ベース。env 未設定時のフォールバック。
const DEFAULT_R2_PUBLIC_URL = "https://pub-b7f067c04745438680b7ed7adebbba6b.r2.dev";
const DISCORD_COLORS = Object.freeze({
  sessionNotice: 15158332,
  recruitment: 3447003,
  recruitmentFulfilled: 3066993
});

function resolveR2PublicUrl(env) {
  const raw = env?.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_URL;
  return String(raw).replace(/\/+$/, "");
}

function discordCharacterDefaultAvatarUrl(env) {
  return `${resolveR2PublicUrl(env)}/_default/character_default.png`;
}

function discordScenarioDefaultImageUrl(env) {
  return `${resolveR2PublicUrl(env)}/_default/scenario_default.webp`;
}

function isHttpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

const SUPABASE_TABLES = Object.freeze({
  comments: "comments",
  impressions: "impressions",
  characters: "characters",
  characterScenarios: "character_scenarios",
  characterAttributes: "character_attributes",
  characterStatusParams: "character_status_params",
  characterSkills: "character_skills",
  characterLastSession: "character_last_session",
  characterSkillList: "character_skill_list",
  players: "players",
  playerProfiles: "player_profiles",
  playerAvailability: "player_availability",
  playerDetailSummary: "player_detail_summary",
  scenarios: "scenarios",
  scenarioSummary: "scenario_summary",
  scenarioInterests: "scenario_interests",
  runs: "runs",
  runPlayers: "run_players",
  runCharacters: "run_characters",
  sessions: "sessions",
  recruitments: "recruitments",
  recruitmentList: "recruitment_list",
  recruitmentApplicants: "recruitment_applicants",
  recentCommentsWithNames: "recent_comments_with_names",
  posts: "posts",
  systemAttributes: "system_attributes",
  systemSkillBases: "system_skill_bases",
  voteBallots: "vote_ballots",
  voteQuotes: "vote_quotes",
  voteQuoteBallots: "vote_quote_ballots",
  sessionRooms: "session_rooms",
  sessionScenes: "session_scenes",
  sessionMessages: "session_messages",
  sessionMessageSecrets: "session_message_secrets",
  sessionMessageDocuments: "session_message_documents",
  sessionRoomStatuses: "session_room_statuses",
  sessionRoomBoardImages: "session_room_board_images",
  sessionRoomPanels: "session_room_panels",
  sessionRoomAudioTracks: "session_room_audio_tracks",
  feedbackReports: "feedback_reports"
});

const R2_ALLOWED_TYPES = Object.freeze(["character", "scenario", "run", "general"]);
const R2_ALLOWED_EXTENSIONS = Object.freeze([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const R2_ALLOWED_MIME_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
]);
const R2_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PUBLIC_EXTERNAL_PASSED_PATH = "/api/player_profiles/external_passed";

/**
 * 自バケットの公開URLだけを R2 オブジェクトキーへ変換する。
 * `_default/` や外部URLは削除対象外。
 */
function r2ObjectKeyFromPublicUrl(publicUrl, baseUrlRaw) {
  const text = publicUrl != null ? String(publicUrl).trim() : "";
  const baseRaw = baseUrlRaw != null ? String(baseUrlRaw).trim() : "";
  if (!text || !baseRaw) return null;
  const base = baseRaw.endsWith("/") ? baseRaw : `${baseRaw}/`;
  if (!text.startsWith(base)) return null;
  let key = text.slice(base.length).split("?")[0].split("#")[0];
  try {
    key = decodeURIComponent(key);
  } catch (_) {
    // 壊れた percent-encoding はそのまま扱う
  }
  if (!key || key.includes("..") || key.startsWith("_default/")) return null;
  const prefix = key.split("/")[0];
  if (!R2_ALLOWED_TYPES.includes(prefix)) return null;
  return key;
}

/**
 * 差し替えアップロード時に旧オブジェクトを消す。失敗してもアップロード自体は成功扱い。
 */
async function deleteReplacedR2Object(env, replaceUrl) {
  const key = r2ObjectKeyFromPublicUrl(replaceUrl, env.R2_PUBLIC_URL);
  if (!key || !env.R2_BUCKET) {
    return { deleted: false, key: null };
  }
  try {
    await env.R2_BUCKET.delete(key);
    return { deleted: true, key };
  } catch (err) {
    console.error("R2 replace delete failed:", key, err);
    return { deleted: false, key };
  }
}

const PATCH_ALLOWED_RESOURCES = Object.freeze([
  SUPABASE_TABLES.sessions,
  SUPABASE_TABLES.characters,
  SUPABASE_TABLES.scenarios,
  SUPABASE_TABLES.recruitments,
  SUPABASE_TABLES.playerProfiles
]);

const DELETE_ALLOWED_RESOURCES = Object.freeze([
  SUPABASE_TABLES.characterAttributes,
  SUPABASE_TABLES.characterStatusParams,
  SUPABASE_TABLES.characterSkills,
  SUPABASE_TABLES.recruitments,
  SUPABASE_TABLES.recruitmentApplicants
]);

const UPSERT_ENDPOINTS = Object.freeze({
  "/api/character_skills": `/rest/v1/${SUPABASE_TABLES.characterSkills}`,
  "/api/character_attributes": `/rest/v1/${SUPABASE_TABLES.characterAttributes}`,
  "/api/character_status_params": `/rest/v1/${SUPABASE_TABLES.characterStatusParams}`,
  "/api/player_availability": `/rest/v1/${SUPABASE_TABLES.playerAvailability}`
});

const SIMPLE_INSERT_ENDPOINTS = Object.freeze({
  "/api/sessions": `/rest/v1/${SUPABASE_TABLES.sessions}`,
  "/api/player_profiles": `/rest/v1/${SUPABASE_TABLES.playerProfiles}`,
  "/api/posts": `/rest/v1/${SUPABASE_TABLES.posts}`
});

// 一覧APIは現行画面で参照する互換列だけに絞り、ID指定の詳細APIは既存の全列契約を維持する。
const CHARACTER_LIST_SELECT = "id,name,job,player_id,system,state,image_url,players(player_name)";
// runs に gm/players 列は存在しない。参加者は junction から組み立て、名称は gm_id / player_ids から Worker 側で解決する。
const RUN_LIST_SELECT = "id,title,scenario_id,gm_id,status,image_url,updated_at,discord_channel_id";
const SESSION_LIST_SELECT = "id,run_id,start,status,title";
const PLAYER_LIST_SELECT = "player_id,player_name,user_id,discord_id";
const SCENARIO_LIST_SELECT = "id,title,system,author,image_url,updated_at,trend_story_chaos,trend_avatar_clear,trend_harmony_active,min_players,max_players,play_time_minutes,genre_tags";
const SCENARIO_DETAIL_SELECT = `${SCENARIO_LIST_SELECT},description,notes,official_url,lost_rate`;
const RECRUITMENT_LIST_SELECT = "id,owner_player_id,owner_player_name,scenario_id,scenario_title,scenario_image_url,owner_role,target_count,min_count,deadline,selection_mode,lottery_drawn_at,memo,status,created_at,applicant_count";
const SCENARIO_SUMMARY_SELECT = `${SCENARIO_LIST_SELECT},run_count`;
const PLAYER_DETAIL_SUMMARY_SELECT = "player_id,player_name,memo,icon_url,profile_text,tier_list_first,tier_list_second,tier_list_third,desire_avatar,desire_story,desire_clear,desire_chaos,desire_active,desire_harmony,character_count";

// 署名検証用の補助関数
function hexToUint8Array(hex) {
  return new Uint8Array(hex.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
}

/**
* Discordにメッセージを送る共通関数
* @param {string} content - メインメッセージ
* @param {object} embed - 綺麗な枠（タイトルや説明など）
* @param {object} env - 環境変数（URLが入っている）
* @param {string} webhookUrl - 通知先のWebhook URL
* @param {string} customUsername - カスタムユーザー名
* @param {string} customAvatarUrl - カスタムアバターURL
*/
/** 本番誤送信を防ぐため、テスト用Webhookが有効ならそちらを優先する。 */
function resolveDiscordWebhookUrl(env, webhookUrl = null) {
  if (webhookUrl) return webhookUrl;
  const useTest = env.DISCORD_USE_TEST_WEBHOOK === "true" || env.DISCORD_USE_TEST_WEBHOOK === "1";
  if (useTest && env.DISCORD_TEST_WEBHOOK_URL) {
    return env.DISCORD_TEST_WEBHOOK_URL;
  }
  return env.DISCORD_WEBHOOK_URL || null;
}

/**
 * sessions.notes の「[観戦希望]」以降から Discord メンション `<@数字>` を抽出する。
 * フロント（session_detail.js）が追記する形式と揃える。
 */
function extractViewerMentions(notes) {
  if (!notes || typeof notes !== "string") return [];
  const markerIndex = notes.indexOf("[観戦希望]");
  if (markerIndex < 0) return [];
  const viewerSection = notes.slice(markerIndex);
  const matches = viewerSection.match(/<@\d+>/g);
  return matches ? [...new Set(matches)] : [];
}

/** PostgREST の array contains (cs) 用に値をクォートする。 */
function formatPostgrestCsValue(value) {
  const raw = String(value ?? "");
  return `"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Discord Bot 経由でユーザーへ DM を送る。
 * Webhook と違い、受信者本人にしか見えない。
 */
async function sendDiscordDirectMessage(discordUserId, content, env) {
  const token = env.DISCORD_BOT_TOKEN;
  if (!token || !discordUserId) return { ok: false, reason: "missing_token_or_user" };

  const channelRes = await fetch(`${DISCORD_API_BASE_URL}/users/@me/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ recipient_id: String(discordUserId) })
  });
  if (!channelRes.ok) {
    const detail = await channelRes.text().catch(() => "");
    console.warn("Discord DMチャンネル作成に失敗:", channelRes.status, detail);
    return { ok: false, reason: "channel", status: channelRes.status };
  }
  const channel = await channelRes.json();
  const messageRes = await fetch(`${DISCORD_API_BASE_URL}/channels/${channel.id}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ content })
  });
  if (!messageRes.ok) {
    const detail = await messageRes.text().catch(() => "");
    console.warn("Discord DM送信に失敗:", messageRes.status, detail);
    return { ok: false, reason: "message", status: messageRes.status };
  }
  return { ok: true };
}

/** players 1件の簡潔な参照（通知用）。Service Role。 */
async function fetchPlayerBrief(env, playerId) {
  if (!playerId) return null;
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,discord_id&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
  );
  if (!res.ok) {
    console.warn("プレイヤー参照に失敗:", text);
    return null;
  }
  const rows = JSON.parse(text);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/**
 * 主要リソースの新規作成を管理者（既定: p-001）へ通知する。
 * DISCORD_USE_TEST_WEBHOOK 有効時はテスト用 Webhook のみ（本番 DM しない）。
 */
async function notifyAdminOfCreate(env, {
  kindLabel,
  title,
  actorPlayerId = null,
  actorName = null,
  extraLine = null,
  detailUrl = null
} = {}) {
  const adminPlayerId = String(env.CREATE_NOTIFY_PLAYER_ID || "p-001").trim();
  if (env.CREATE_NOTIFY_ENABLED === "false" || env.CREATE_NOTIFY_ENABLED === "0") {
    return;
  }

  const actorLabel = actorName || actorPlayerId || "不明";
  const nameText = String(title || "").trim() || "（名称なし）";
  const lines = [
    `【新規作成】${kindLabel}`,
    `名前: ${nameText}`,
    `追加者: ${actorLabel}${actorPlayerId ? `（${actorPlayerId}）` : ""}`
  ];
  if (extraLine) lines.push(String(extraLine));
  if (detailUrl) lines.push(String(detailUrl));
  const content = lines.join("\n");

  const useTest = env.DISCORD_USE_TEST_WEBHOOK === "true" || env.DISCORD_USE_TEST_WEBHOOK === "1";
  if (useTest) {
    await sendDiscordNotification(
      `[TEST] 作成通知（実DMは送信しません）\n宛先プレイヤー: ${adminPlayerId}\n\n${content}`,
      {
        title: `作成通知（テスト）: ${kindLabel}`,
        description: content,
        color: DISCORD_COLORS.sessionNotice
      },
      env,
      env.DISCORD_TEST_WEBHOOK_URL || null
    );
    return;
  }

  const admin = await fetchPlayerBrief(env, adminPlayerId);
  if (!admin?.discord_id) {
    console.warn("作成通知先の Discord ID がありません:", adminPlayerId);
    return;
  }
  await sendDiscordDirectMessage(admin.discord_id, content, env);
}

function scheduleCreateNotify(ctx, env, payload) {
  const task = notifyAdminOfCreate(env, payload).catch(err => {
    console.warn("作成通知に失敗:", err);
  });
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(task);
  }
}

async function resolveActorForNotify(env, callerPlayerId) {
  if (!callerPlayerId) return { actorPlayerId: null, actorName: "不明" };
  const player = await fetchPlayerBrief(env, callerPlayerId);
  return {
    actorPlayerId: String(callerPlayerId),
    actorName: player?.player_name || String(callerPlayerId)
  };
}

async function countScenarioInterests(env, scenarioId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.scenarioInterests}?select=player_id&scenario_id=eq.${encodeURIComponent(scenarioId)}`
  );
  if (!res.ok) {
    console.warn("気になる件数の取得に失敗:", text);
    return 0;
  }
  const rows = JSON.parse(text);
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * run_players / run_characters から player_ids・characters を組み立て直す。
 * 公開 SELECT の RLS で junction が空に見えることがあるため Service Role で読む。
 */
async function hydrateRunsMembershipFromJunctions(env, request, runs) {
  if (!Array.isArray(runs) || runs.length === 0) return runs;

  const runIds = [...new Set(runs.map(run => run?.id).filter(Boolean).map(String))];
  if (runIds.length === 0) return runs;

  const encodedIds = runIds.map(encodeURIComponent).join(",");
  const playersByRun = new Map();
  const charactersByRun = new Map();
  let playersHydrated = false;
  let charactersHydrated = false;

  try {
    const [{ res: rpRes, text: rpText }, { res: rcRes, text: rcText }] = await Promise.all([
      sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.runPlayers}?select=run_id,player_id,sort_order&run_id=in.(${encodedIds})&order=sort_order.asc`
      ),
      sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.runCharacters}?select=run_id,character_id,sort_order&run_id=in.(${encodedIds})&order=sort_order.asc`
      )
    ]);

    if (rpRes.ok) {
      playersHydrated = true;
      for (const row of JSON.parse(rpText) || []) {
        const runId = String(row.run_id);
        if (!playersByRun.has(runId)) playersByRun.set(runId, []);
        if (row.player_id) playersByRun.get(runId).push(String(row.player_id));
      }
    } else {
      console.warn("run_players hydrate failed:", rpText);
    }
    if (rcRes.ok) {
      charactersHydrated = true;
      for (const row of JSON.parse(rcText) || []) {
        const runId = String(row.run_id);
        if (!charactersByRun.has(runId)) charactersByRun.set(runId, []);
        if (row.character_id) charactersByRun.get(runId).push(String(row.character_id));
      }
    } else {
      console.warn("run_characters hydrate failed:", rcText);
    }
  } catch (err) {
    console.error("junction membership hydrate failed:", err);
  }

  for (const run of runs) {
    const runId = String(run.id);
    run.player_ids = playersHydrated ? (playersByRun.get(runId) || []) : [];
    run.characters = charactersHydrated ? (charactersByRun.get(runId) || []) : [];
  }

  return runs;
}

/**
 * 配列の ID を順序維持で正規化（空文字除去・重複排除）。
 * 配列でない入力は null（「キー未指定」扱い用）。
 */
function normalizeIdList(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const id = String(raw ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * junction テーブルを洗替する（書込みの正）。親IDに紐づく既存行を削除し、渡された子ID配列で並び順を再構築する。
 * Service Role 必須（RLS 回避）。
 */
async function replaceJunctionRows(env, table, parentCol, parentId, childCol, childIds, userId) {
  const { res: delRes, text: delText } = await sbServiceFetch(
    env,
    `/rest/v1/${table}?${parentCol}=eq.${encodeURIComponent(parentId)}`,
    { method: "DELETE", headers: { Prefer: "return=minimal" } }
  );
  if (!delRes.ok) {
    throw new Error(`${table} delete failed: ${delText}`);
  }
  if (!Array.isArray(childIds) || childIds.length === 0) return;
  const rows = childIds.map((childId, index) => ({
    [parentCol]: parentId,
    [childCol]: childId,
    sort_order: index + 1,
    user_id: userId || null
  }));
  const { res, text } = await sbServiceFetch(env, `/rest/v1/${table}`, {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: rows
  });
  if (!res.ok) {
    throw new Error(`${table} insert failed: ${text}`);
  }
}

async function replaceRunPlayers(env, runId, playerIds, userId) {
  return replaceJunctionRows(env, SUPABASE_TABLES.runPlayers, "run_id", runId, "player_id", playerIds, userId);
}

async function replaceRunCharacters(env, runId, characterIds, userId) {
  return replaceJunctionRows(env, SUPABASE_TABLES.runCharacters, "run_id", runId, "character_id", characterIds, userId);
}

/**
 * runs 行の payload から membership キーを除く（配列列へは書かない）。
 * 参加者の正は junction 洗替のみ。
 */
function stripMembershipFromRunPayload(payload) {
  if (!payload || typeof payload !== "object") return;
  delete payload.player_ids;
  delete payload.characters;
  delete payload.players;
  delete payload.create_discord_channel;
  delete payload.discord_channel_id;
  delete payload.discord_channel_error;
}

/**
 * junction を body の内容で洗替する（書込みの正）。
 */
async function replaceMembershipFromBody(env, runId, body, userId) {
  if (Object.prototype.hasOwnProperty.call(body, "player_ids")) {
    await replaceRunPlayers(env, runId, normalizeIdList(body.player_ids) || [], userId);
  }
  if (Object.prototype.hasOwnProperty.call(body, "characters")) {
    await replaceRunCharacters(env, runId, normalizeIdList(body.characters) || [], userId);
  }
}

/** junction から run_id を引く共通処理。 */
async function fetchRunIdsFromJunction(env, table, column, value) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${table}?select=run_id&${column}=eq.${encodeURIComponent(value)}`
  );
  if (!res.ok) return [];
  const rows = JSON.parse(text);
  return Array.isArray(rows) ? [...new Set(rows.map(row => String(row.run_id)).filter(Boolean))] : [];
}

async function fetchRunIdsByPlayer(env, request, playerId) {
  return fetchRunIdsFromJunction(env, SUPABASE_TABLES.runPlayers, "player_id", playerId);
}

async function fetchRunIdsByCharacter(env, request, characterId) {
  return fetchRunIdsFromJunction(env, SUPABASE_TABLES.runCharacters, "character_id", characterId);
}

/**
 * 複数卓の参加プレイヤーを junction から取得（sort_order 順）。
 * Service Role で読む（Cron / 権限判定でも同じ経路）。
 */
async function fetchPlayerIdsByRunIds(env, runIds) {
  const map = new Map();
  const ids = [...new Set((runIds || []).map(id => String(id)).filter(Boolean))];
  if (ids.length === 0) return map;
  const encoded = ids.map(encodeURIComponent).join(",");
  try {
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.runPlayers}?select=run_id,player_id,sort_order&run_id=in.(${encoded})&order=sort_order.asc`
    );
    if (!res.ok) {
      console.warn("run_players lookup failed:", text);
      return map;
    }
    for (const row of JSON.parse(text) || []) {
      const runId = String(row.run_id);
      if (!map.has(runId)) map.set(runId, []);
      if (row.player_id) map.get(runId).push(String(row.player_id));
    }
  } catch (err) {
    console.error("fetchPlayerIdsByRunIds failed:", err);
  }
  return map;
}

/** junction のみ（配列フォールバックなし）。 */
function resolveRunPlayerIds(run, playersByRun) {
  if (!run) return [];
  const runId = String(run.id || "");
  const fromJunction = playersByRun?.get(runId);
  return Array.isArray(fromJunction) ? fromJunction : [];
}

/**
 * 卓の参加者か（GM または run_players）。
 */
async function isRunParticipant(env, playerId, run) {
  if (!playerId || !run?.id) return false;
  const pid = String(playerId);
  if (run.gm_id != null && String(run.gm_id) === pid) return true;
  const playersByRun = await fetchPlayerIdsByRunIds(env, [run.id]);
  return resolveRunPlayerIds(run, playersByRun).some(id => String(id) === pid);
}

/** セッションルーム API が参照するテーブル名セット。 */
function sessionRoomTables() {
  return SUPABASE_TABLES;
}

function sessionRoomError(error) {
  if (!error) return jsonErr("Session room error", 500);
  const status = Number(error.status) || 500;
  const message = error.message || "Session room error";
  const extra = {};
  if (error.detail != null) extra.detail = error.detail;
  if (error.reason != null) extra.reason = error.reason;
  return jsonErr(message, status, Object.keys(extra).length ? extra : null);
}

async function requireLinkedPlayer(request, env) {
  const user = await getAuthenticatedUser(request, env);
  if (!user?.id) return { response: jsonErr("Unauthorized", 401) };
  const playerId = await resolveCallerPlayerId(request, env);
  if (!playerId) {
    return {
      response: jsonErr("Player mapping required", 403, {
        detail: "players.user_id（Auth UUID）または players.discord_id（Discord snowflake）とログイン情報が紐づいていません"
      })
    };
  }
  return { user, playerId };
}

async function fetchScenarioBrief(env, scenarioId) {
  if (!scenarioId) return null;
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.scenarios}?select=id,title&id=eq.${encodeURIComponent(scenarioId)}&limit=1`
  );
  if (!res.ok) return null;
  const rows = JSON.parse(text);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function fetchRunBrief(env, runId) {
  if (!runId) return null;
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id,scenario_id,status&id=eq.${encodeURIComponent(runId)}&limit=1`
  );
  if (!res.ok) return null;
  const rows = JSON.parse(text);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function fetchScenarioExists(env, scenarioId) {
  if (!scenarioId) return false;
  const brief = await fetchScenarioBrief(env, scenarioId);
  return Boolean(brief);
}

async function fetchPlayerDisplayName(env, playerId) {
  if (!playerId) return null;
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_name&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
  );
  if (!res.ok) return null;
  const rows = JSON.parse(text);
  return Array.isArray(rows) && rows[0]?.player_name ? String(rows[0].player_name) : null;
}

const DEFAULT_VOTE_START = "2026-12-01T12:00:00+09:00";
const DEFAULT_VOTE_END = "2026-12-31T12:00:00+09:00";
const DEFAULT_VOTE_YEAR = 2026;
const VOTE_ID_COUNT = 3;
const VOTE_QUOTE_MAX_LENGTH = 2000;
const VOTE_NPC_MAX_LENGTH = 200;

function parseOptionalVoteText(value, label, max = VOTE_NPC_MAX_LENGTH) {
  const text = String(value ?? "").trim();
  if (text.length > max) {
    return { error: `${label} must be at most ${max} characters` };
  }
  return { value: text };
}

function resolveVoteWindow(env, nowMs = Date.now()) {
  const startsAt = env?.VOTE_START || DEFAULT_VOTE_START;
  const endsAt = env?.VOTE_END || DEFAULT_VOTE_END;
  const startMs = Date.parse(startsAt);
  const endMs = Date.parse(endsAt);
  const year = Number.parseInt(env?.VOTE_YEAR || String(DEFAULT_VOTE_YEAR), 10) || DEFAULT_VOTE_YEAR;
  const forceOpen = env?.VOTE_FORCE_OPEN === "true" || env?.VOTE_FORCE_OPEN === "1";
  const enforceWindow = env?.VOTE_ENFORCE_WINDOW === "true" || env?.VOTE_ENFORCE_WINDOW === "1";
  const inWindow = Number.isFinite(startMs)
    && Number.isFinite(endMs)
    && nowMs >= startMs
    && nowMs <= endMs;
  // ナビ非公開のあいだは期間外でも受け付ける。公開時に VOTE_ENFORCE_WINDOW=true。
  const open = forceOpen || !enforceWindow || inWindow;
  return { year, startsAt, endsAt, open, forceOpen, enforceWindow };
}

function parseVoteIdList(value, label) {
  const ids = (Array.isArray(value) ? value : [])
    .map(item => String(item || "").trim())
    .filter(Boolean);
  const unique = [...new Set(ids)];
  if (ids.length !== unique.length) {
    return { error: `${label} must not contain duplicates` };
  }
  if (unique.length > VOTE_ID_COUNT) {
    return { error: `${label} must contain at most ${VOTE_ID_COUNT} distinct ids` };
  }
  return { ids: unique };
}

async function assertVoteIdsExist(env, table, ids) {
  if (!ids.length) return { ok: true };
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${table}?select=id&id=in.(${encoded})`
  );
  if (!res.ok) return { ok: false, status: res.status, detail: text };
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    return { ok: false, status: 502, detail: "failed to parse id lookup" };
  }
  const found = new Set((Array.isArray(rows) ? rows : []).map(row => String(row.id)));
  const missing = ids.filter(id => !found.has(id));
  if (missing.length > 0) {
    return { ok: false, status: 400, detail: `unknown ids: ${missing.join(",")}` };
  }
  return { ok: true };
}

function buildQuoteCandidateItem(env, quoteRow, characterRow) {
  const characterId = quoteRow?.character_id != null ? String(quoteRow.character_id) : null;
  const characterName = characterRow?.name != null ? String(characterRow.name) : null;
  return {
    id: quoteRow.id,
    body: quoteRow.body,
    character_id: characterId,
    character_name: characterName,
    character_image_url: Vote.resolveCharacterImageUrl({
      characterId,
      imageUrlFromDb: characterRow?.image_url ?? null,
      defaultImageUrl: discordCharacterDefaultAvatarUrl(env),
      siteUrl: resolveSiteUrl(env)
    })
  };
}

async function fetchCharactersByIds(env, ids) {
  if (!ids.length) return new Map();
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.characters}?select=id,name,image_url&id=in.(${encoded})`
  );
  if (!res.ok) return new Map();
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    return new Map();
  }
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    map.set(String(row.id), row);
  }
  return map;
}

async function fetchScenariosByIds(env, ids) {
  if (!ids.length) return new Map();
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.scenarios}?select=id,title,image_url&id=in.(${encoded})`
  );
  if (!res.ok) return new Map();
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    return new Map();
  }
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    map.set(String(row.id), row);
  }
  return map;
}

async function fetchApprovedVoteQuotes(env, year) {
  const path = `/rest/v1/${SUPABASE_TABLES.voteQuotes}?select=id,body,character_id&year=eq.${year}&approved=eq.true&order=created_at.asc`;
  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) return { ok: false, status: res.status, detail: text, quotes: [] };
  let quotes;
  try {
    quotes = JSON.parse(text);
  } catch {
    return { ok: false, status: 502, detail: "failed to parse vote quotes", quotes: [] };
  }
  return { ok: true, quotes: Array.isArray(quotes) ? quotes : [] };
}

async function buildQuoteMetaMap(env, quotes) {
  const characterIds = [...new Set(
    quotes.map(row => row?.character_id).filter(Boolean).map(id => String(id))
  )];
  const charactersById = await fetchCharactersByIds(env, characterIds);
  const metaById = new Map();
  for (const quote of quotes) {
    const id = String(quote.id);
    const characterId = quote?.character_id != null ? String(quote.character_id) : null;
    const characterRow = characterId ? charactersById.get(characterId) : null;
    const item = buildQuoteCandidateItem(env, quote, characterRow);
    metaById.set(id, item);
  }
  return metaById;
}

async function assertApprovedQuoteExists(env, year, quoteId) {
  const path = `/rest/v1/${SUPABASE_TABLES.voteQuotes}?select=id&year=eq.${year}&id=eq.${encodeURIComponent(quoteId)}&approved=eq.true&limit=1`;
  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) return { ok: false, status: res.status, detail: text };
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    return { ok: false, status: 502, detail: "failed to parse quote lookup" };
  }
  if (!Array.isArray(rows) || !rows[0]) {
    return { ok: false, status: 400, detail: "invalid quote_id" };
  }
  return { ok: true };
}

/**
 * 気になる初回ON時: GM可能登録者へ DM（テスト時は Webhook プレビューのみ）。
 */
async function notifyGmablePlayersOfInterest(env, {
  scenarioId,
  interestedPlayerId,
  interestedPlayerName,
  scenarioTitle
}) {
  const siteUrl = resolveSiteUrl(env);
  const detailUrl = `${siteUrl}/scenarios/detail.html?id=${encodeURIComponent(scenarioId)}`;
  const content = `${interestedPlayerName || "誰か"}さんが「${scenarioTitle || scenarioId}」を気になるに登録しました\n${detailUrl}`;

  const cs = formatPostgrestCsValue(scenarioId);
  const { res: profileRes, text: profileText } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.playerProfiles}?select=player_id&gmable_scenario_ids=cs.{${cs}}`
  );
  if (!profileRes.ok) {
    console.warn("GM可能プレイヤーの取得に失敗:", profileText);
    return;
  }
  const profiles = JSON.parse(profileText);
  const targetIds = (Array.isArray(profiles) ? profiles : [])
    .map(row => String(row.player_id))
    .filter(id => id && id !== String(interestedPlayerId));

  if (targetIds.length === 0) return;

  const encodedIds = targetIds.map(encodeURIComponent).join(",");
  const { res: playersRes, text: playersText } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,discord_id&player_id=in.(${encodedIds})`
  );
  if (!playersRes.ok) {
    console.warn("通知先プレイヤーの取得に失敗:", playersText);
    return;
  }
  const playerRows = JSON.parse(playersText);
  const players = (Array.isArray(playerRows) ? playerRows : []).filter(p => p?.discord_id);

  const useTest = env.DISCORD_USE_TEST_WEBHOOK === "true" || env.DISCORD_USE_TEST_WEBHOOK === "1";
  if (useTest) {
    const previewTargets = players
      .map(p => `${p.player_name || p.player_id} (<@${p.discord_id}>)`)
      .join(", ");
    await sendDiscordNotification(
      `[TEST] 気になる通知プレビュー（実DMは送信しません）\n宛先: ${previewTargets || "なし"}\n\n${content}`,
      {
        title: "気になる通知（テスト）",
        description: content,
        color: DISCORD_COLORS.recruitment
      },
      env,
      env.DISCORD_TEST_WEBHOOK_URL || null
    );
    return;
  }

  for (const player of players) {
    await sendDiscordDirectMessage(player.discord_id, content, env);
  }
}

async function sendDiscordNotification(content, embed, env, webhookUrl, customUsername = null, customAvatarUrl = null) {
  console.log("Discord通知を開始します..."); // 外部通知の開始点をWorkerログで追跡できるようにする。
  const url = resolveDiscordWebhookUrl(env, webhookUrl);
  if (!url) {
    console.log("URLが見つかりません"); // 通知先未設定は定期処理全体を失敗させず、通知だけを省略する。
    return;
  }

  const payload = {
    content: content,
    embeds: [embed]
  };

  if (customUsername) payload.username = customUsername;
  if (customAvatarUrl) payload.avatar_url = customAvatarUrl;

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

/**
 * GET /api/characters の scenario_id 絞り込み。
 * character_scenarios の character_id だけを Service Role で先行取得する。
 * 応答が成功でなければ null（絞り込み条件を足さない）。0件は空配列。
 */
async function prefetchCharacterIdsByScenario(env, scenarioId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.characterScenarios}?select=character_id&scenario_id=eq.${encodeURIComponent(scenarioId)}`
  );
  if (!res.ok) return null;
  const csData = JSON.parse(text);
  return csData.map(d => d.character_id);
}

// Discord通知の表示名候補だけに用途を絞り、キャラクターのID・名前・画像URLを Service Role で軽量取得する。
async function getCharacterList(env) {
  try {
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.characters}?select=id,name,image_url`
    );
    if (res.ok) {
      const characters = JSON.parse(text);
      return characters && characters.length > 0 ? characters : [];
    }
  } catch (err) {
    console.error("キャラクター取得エラー:", err);
  }
  return [];
}

/** Discord avatar_url 用に、公開画像URLが到達可能かを確認する。 */
async function isReachableImageUrl(url) {
  try {
    const head = await fetch(url, { method: "HEAD" });
    if (head.ok) return true;
    // 一部オリジンは HEAD 非対応のため、先頭1バイトだけ GET で再確認する。
    if (head.status === 405 || head.status === 501) {
      const get = await fetch(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" }
      });
      return get.ok || get.status === 206;
    }
    return false;
  } catch (err) {
    console.error("画像チェックエラー:", err);
    return false;
  }
}

/** DBの image_url を優先し、無ければ R2 の convention パスを候補にする。 */
function characterImageCandidates(character, env) {
  const urls = [];
  if (isHttpUrl(character?.image_url)) {
    urls.push(String(character.image_url).trim());
  }
  if (character?.id) {
    urls.push(`${resolveR2PublicUrl(env)}/character/${character.id}.png`);
  }
  return [...new Set(urls)];
}

/**
 * 通知ごとにランダム選択し、画像が存在する場合だけキャラ名・画像へ差し替える。
 * 画像未到達のキャラを引いた場合は数回まで別キャラを試す。
 */
async function resolveDiscordCharacterIdentity(characters, defaultAvatarUrl, env) {
  const customName = DISCORD_DEFAULT_NAME;
  const customAvatar = defaultAvatarUrl;

  if (!Array.isArray(characters) || characters.length === 0) {
    return { customName, customAvatar };
  }

  const maxAttempts = Math.min(5, characters.length);
  const tried = new Set();

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let index = Math.floor(Math.random() * characters.length);
    let guard = 0;
    while (tried.has(index) && guard < characters.length) {
      index = Math.floor(Math.random() * characters.length);
      guard += 1;
    }
    tried.add(index);

    const randomChar = characters[index];
    if (!randomChar) continue;

    for (const targetUrl of characterImageCandidates(randomChar, env)) {
      if (await isReachableImageUrl(targetUrl)) {
        return {
          customName: randomChar.name || DISCORD_DEFAULT_NAME,
          customAvatar: targetUrl
        };
      }
    }
  }

  return { customName, customAvatar };
}

export default {
  async fetch(request, env, ctx) {
    return handleFetch(request, env, ctx);
  },

  async scheduled(event, env, ctx) {
    // Cronの完了をCloudflareへ伝えるため、従来どおりwaitUntilへ単一Promiseを渡す。
    ctx.waitUntil(runScheduledTasks(env));
  }
};

async function runScheduledTasks(env) {
  await notifyScheduledSessions(env);
  await closeExpiredRecruitments(env);
  await deleteOldPlayerAvailability(env);
}

/** Asia/Tokyo の暦日を YYYY-MM-DD と年・月・日に分解する。 */
function tokyoCalendarParts(now = new Date()) {
  const ymd = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const [year, month, day] = ymd.split("-").map(Number);
  return { ymd, year, month, day };
}

/**
 * 空き予定の削除上限日。実行月の2か月前の月末（その日以前を消す）。
 * 例: 11月1日 → 9月30日、1月1日 → 前年11月30日。
 */
function playerAvailabilityRetentionCutoffYmd(now = new Date()) {
  const { year, month } = tokyoCalendarParts(now);
  const cutoff = new Date(Date.UTC(year, month - 2, 0));
  const y = cutoff.getUTCFullYear();
  const m = String(cutoff.getUTCMonth() + 1).padStart(2, "0");
  const d = String(cutoff.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function deleteOldPlayerAvailability(env) {
  // 月次: 日本時間の1日だけ実行する。カットオフは2か月前の月末なので、同月の再実行も同じ範囲になる。
  try {
    const { day } = tokyoCalendarParts();
    if (day !== 1) return;

    const cutoff = playerAvailabilityRetentionCutoffYmd();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) {
      console.warn("空き予定の削除上限日が不正です:", cutoff);
      return;
    }

    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.playerAvailability}?target_date=lte.${cutoff}`,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" }
      }
    );
    if (!res.ok) {
      console.warn("過去の空き予定の削除に失敗:", cutoff, text);
      return;
    }
    console.log(`target_date<=${cutoff} の空き予定を削除しました。`);
  } catch (err) {
    console.error("過去の空き予定の削除エラー:", err);
  }
}

async function notifyScheduledSessions(env) {
      // ==========================================
      // ---- 1. 本日のセッション通知処理 ----
      // ==========================================
      try {
        const now = new Date();
        const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);

        const startDate = encodeURIComponent(now.toISOString());
        const endDate = encodeURIComponent(tomorrow.toISOString());

        const { res: sessionRes, text: sessionText } = await sbFetch(env, null, `/rest/v1/${SUPABASE_TABLES.sessions}?select=id,start,run_id,title,stream_url,notes&status=eq.scheduled&start=gte.${startDate}&start=lt.${endDate}`);

        if (!sessionRes.ok) {
          console.error("Supabase APIエラー(Sessions):", sessionText);
        } else {
          const upcomingSessions = JSON.parse(sessionText);

          if (!Array.isArray(upcomingSessions) || upcomingSessions.length === 0) {
            console.log("本日の予定セッションはありません。");
            // 通知対象がなくても、別責務である期限切れ募集のクローズは継続させる。
          } else {
            // --- セッション情報から卓情報を取得 ---
            const runIds = [...new Set(upcomingSessions.map(s => s.run_id).filter(Boolean))];
            let runsMap = new Map();

            if (runIds.length > 0) {
              const runIdsParam = encodeURIComponent(`(${runIds.join(',')})`);
              const { res: runsRes, text: runsText } = await sbFetch(env, null, `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id&id=in.${runIdsParam}`);

              if (runsRes.ok) {
                const runsData = JSON.parse(runsText);
                runsMap = new Map(runsData.map(r => [String(r.id), r]));
              } else {
                console.error("Supabase APIエラー(Runs):", runsText);
              }
            }

            const playersByRun = await fetchPlayerIdsByRunIds(env, [...runsMap.keys()]);

            // --- 卓内で参照されるプレイヤーだけを一括取得 ---
            const requiredPlayerIds = [...new Set(
              [...runsMap.values()].flatMap(run => [
                run.gm_id,
                ...resolveRunPlayerIds(run, playersByRun)
              ]).filter(Boolean).map(String)
            )];
            let allPlayers = [];
            if (requiredPlayerIds.length > 0) {
              const playerIdsParam = encodeURIComponent(`(${requiredPlayerIds.join(',')})`);
              const { res: mapRes, text: mapText } = await sbFetch(env, null, `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,discord_id&player_id=in.${playerIdsParam}`);
              allPlayers = mapRes.ok ? JSON.parse(mapText) : [];
            }

            const playerMapById = new Map(allPlayers.map(p => [String(p.player_id), p]));

            // キャラクター一覧を取得
            const availableCharacters = await getCharacterList(env);

            // --- 通知の作成と送信 ---
            for (const session of upcomingSessions) {
              const run = runsMap.get(String(session.run_id)) || {};
              const runTitle = run.title || "名称未設定の卓";
              const sessionTitle = session.title || session.name || "名称未設定のセッション";
              const streamURL = session.stream_url || "";

              const sessionStart = new Date(session.start);
              const timeString = sessionStart.toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });

              const gmObj = run.gm_id ? playerMapById.get(String(run.gm_id)) : null;
              const gmName = gmObj ? gmObj.player_name : 'GM未定';
              const gmDiscordId = gmObj ? gmObj.discord_id : null;

              const displayPlayers = [];
              const playerDiscordIds = [];
              const targetPlayers = resolveRunPlayerIds(run, playersByRun);

              targetPlayers.forEach(identifier => {
                const pObj = playerMapById.get(String(identifier));
                if (pObj) {
                  displayPlayers.push(`- ${pObj.player_name}`);
                  if (pObj.discord_id) playerDiscordIds.push(pObj.discord_id);
                } else {
                  displayPlayers.push(`- ${identifier}`);
                }
              });

              const displayPlayerList = displayPlayers.length > 0 ? displayPlayers.join("\n") : "- 参加者情報なし";

              const viewerMentions = extractViewerMentions(session.notes);
              const viewerSection = viewerMentions.length > 0
                ? `\n\n**【観戦】**\n${viewerMentions.map(m => `- ${m}`).join("\n")}`
                : "";

              const mentions = [];
              if (gmDiscordId) mentions.push(`<@${gmDiscordId}>`);
              playerDiscordIds.forEach(dId => mentions.push(`<@${dId}>`));
              viewerMentions.forEach(m => mentions.push(m));

              const notificationLine = mentions.length > 0 ? [...new Set(mentions)].join(" ") : "";

              const { customName, customAvatar } = await resolveDiscordCharacterIdentity(
                availableCharacters,
                discordCharacterDefaultAvatarUrl(env),
                env
              );

              // --- Discordへ送信 ---
              await sendDiscordNotification(
                `${notificationLine}\n🔔 **セッション通知**`,
                {
                  title: `卓名：${runTitle} （${sessionTitle}）`,
                  description: `**開始予定：${timeString}**\n\n**【GM】**\n- ${gmName}\n\n**【PL】**\n${displayPlayerList}${viewerSection}\n\n**【配信URL（ネタバレ注意）】**\n${streamURL}\n\nFCTZS TRPG部に集合！`,
                  color: DISCORD_COLORS.sessionNotice,
                  url: `${resolveSiteUrl(env)}/sessions/detail.html?id=${session.run_id}`
                },
                env,
                env.DISCORD_WEBHOOK_URL,
                customName,
                customAvatar
              );
            }
          }
        }
      } catch (err) {
        console.error("定期実行エラー(Session):", err);
      }
}

async function closeExpiredRecruitments(env) {
  // 募集期限を過ぎた open を closed にする（自動削除は行わない）。
  try {
    const nowIso = encodeURIComponent(new Date().toISOString());
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.recruitments}?status=eq.open&deadline=lt.${nowIso}&select=id`
    );
    if (!res.ok) {
      console.warn("期限切れ募集の取得に失敗:", text);
      return;
    }
    const rows = JSON.parse(text) || [];
    if (rows.length === 0) return;

    const ids = rows.map(r => r.id).filter(Boolean);
    const idsQuery = `(${ids.map(id => encodeURIComponent(id)).join(",")})`;
    const { res: patchRes, text: patchText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.recruitments}?id=in.${idsQuery}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: { status: "closed" }
      }
    );
    if (!patchRes.ok) {
      console.warn("期限切れ募集のクローズに失敗:", patchText);
      return;
    }
    console.log(`${ids.length}件の募集を期限切れで締め切りました。`);
  } catch (err) {
    console.error("募集期限クローズエラー:", err);
  }
}

function normalizeRecruitSelectionMode(value) {
  return String(value || "").trim() === "lottery" ? "lottery" : "first_come";
}

function formatRecruitCapacityText(minCount, targetCount) {
  const max = Math.max(1, Number(targetCount) || 1);
  const minRaw = Number(minCount);
  const min = Number.isFinite(minRaw) && minRaw >= 1 ? Math.min(minRaw, max) : max;
  if (min === max) return `${max}人`;
  return `${min}-${max}人`;
}

function shuffleInPlace(array) {
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = array[i];
    array[i] = array[j];
    array[j] = tmp;
  }
  return array;
}

async function fetchRecruitmentForApply(env, recruitmentId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.recruitments}?id=eq.${encodeURIComponent(recruitmentId)}&select=id,owner_player_id,owner_role,recruit_role,scenario_id,target_count,min_count,deadline,selection_mode,lottery_drawn_at,status&limit=1`
  );
  if (!res.ok) return { error: text, status: res.status, recruit: null };
  const rows = JSON.parse(text) || [];
  return { recruit: rows[0] || null };
}

function assertRecruitmentAcceptingApplicants(recruit) {
  if (!recruit) return { ok: false, status: 404, message: "Recruitment not found" };
  if (recruit.status !== "open") {
    return { ok: false, status: 409, message: "Recruitment is not open" };
  }
  if (recruit.deadline) {
    const deadline = new Date(recruit.deadline);
    if (!Number.isNaN(deadline.getTime()) && deadline.getTime() <= Date.now()) {
      return { ok: false, status: 409, message: "Recruitment deadline has passed" };
    }
  }
  return { ok: true };
}

// 共通のヘッダー設定
const jsonHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*"
};

/** Supabaseレスポンスをそのまま中継する（status・bodyは変更しない）。 */
function proxyJson(res, text) {
  return new Response(text, { status: res.status, headers: jsonHeaders });
}
/** 成功系JSONレスポンスの共通生成。 */
function jsonOk(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}
/** エラー系JSONレスポンスの共通生成。detail等の追加フィールドはextraで渡す。 */
function jsonErr(message, status, extra = null) {
  const body = extra && typeof extra === "object"
    ? { error: message, ...extra }
    : { error: message };
  return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

/** シーン切替応答。PL は rooms の image_key と再生列を再取得せずに使う。 */
function sessionSwitchRoomPayload(room) {
  if (!room || typeof room !== "object") return null;
  return {
    id: room.id,
    run_id: room.run_id,
    current_scene_id: room.current_scene_id ?? null,
    current_scene_image_key: room.current_scene_image_key ?? null,
    status: room.status,
    bgm_track_id: room.bgm_track_id ?? null,
    bgm_playing: room.bgm_playing ?? false,
    bgm_started_at: room.bgm_started_at ?? null,
    bgm_base_position_sec: room.bgm_base_position_sec ?? 0,
    se_event_id: room.se_event_id ?? null,
    se_track_id: room.se_track_id ?? null,
    se_event_at: room.se_event_at ?? null
  };
}

// path・query・返却形式が完全に同じGETだけを宣言表へ寄せる。
const FIXED_GET_PROXY_ROUTES = Object.freeze({
  "/api/sessions": `/rest/v1/${SUPABASE_TABLES.sessions}?select=${SESSION_LIST_SELECT}`
});

// url.search をそのまま中継するだけの完全パススルーGET（デフォルト値・独自selectの補完なし）。
const SEARCH_PASSTHROUGH_GET_ROUTES = Object.freeze({
  "/api/player_availability": `/rest/v1/${SUPABASE_TABLES.playerAvailability}`
});

/** クライアント参照を外したレガシーGET。410で明示退役。 */
const RETIRED_GET_ROUTES = Object.freeze({
  "/api/scenario_list": "Use GET /api/scenario_summary",
  "/api/session_list": "Use GET /api/sessions",
  "/api/character_details": "Use GET /api/characters + /api/character_attributes + /api/character_skill_list + /api/character_scenarios"
});

/**
 * HTTP入口の優先順位を固定する。
 * Interactionは通常POSTと本文の読み方が異なるため、汎用ルーターより先に分離する。
 */
async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);

  const publicScenariosResponse = await PublicScenarios.handlePublicScenariosRequest(request, env, url, {
    sbServiceFetch,
    scenariosTable: SUPABASE_TABLES.scenarios
  });
  if (publicScenariosResponse != null) {
    return publicScenariosResponse;
  }

  if (request.method === "OPTIONS") {
    return handleOptions();
  }

  if (request.method === "POST" && url.pathname === "/api/discord/register-session-command") {
    return await handleRegisterSessionCommand(request, env);
  }

  if (url.pathname === "/api/feedback/admin") {
    if (request.method === "GET") {
      return await handleFeedbackAdminGet(request, env, url);
    }
    if (request.method === "PATCH") {
      return await handleFeedbackAdminPatch(request, env);
    }
    return new Response("Method not allowed", { status: 405 });
  }

  if (request.method === "POST" && url.pathname === "/api/interactions") {
    const interactionResponse = await handleInteraction(request, env, ctx);
    if (interactionResponse !== undefined) {
      return interactionResponse;
    }
    // 未対応Interactionは従来どおり通常POSTへ流し、本文再読込時の既存エラー挙動を保つ。
  }

  try {
    return await routeApiRequest(request, env, ctx, url);
  } catch (e) {
    return jsonErr(e.message, 500);
  }
}

/**
 * method判定を一か所に保ち、各ハンドラーには従来と同じ引数を渡す。
 * 未知GET等は既存ハンドラーのundefinedをそのまま返し、404へ補正しない。
 */
async function routeApiRequest(request, env, ctx, url) {
  if (request.method === "GET")    return await handleGet(request, env, url);

  // 通常書込みはAuth APIでJWTを実検証する。Discord Interactionは署名検証済み経路で先に分離済み。
  if (
    ["POST", "PATCH", "DELETE"].includes(request.method)
    && url.pathname !== "/api/interactions"
    && !(request.method === "PATCH" && url.pathname === PUBLIC_EXTERNAL_PASSED_PATH)
    && !(request.method === "POST" && url.pathname === "/api/feedback")
  ) {
    if (!await validateUserBearer(request, env)) {
      return jsonErr("Unauthorized", 401);
    }
  }

  if (request.method === "POST")   return await handlePost(request, env, ctx, url);
  if (request.method === "PATCH")  return await handlePatch(request, env, ctx, url);
  if (request.method === "DELETE") return await handleDelete(request, env, url);

  return new Response("Method not allowed", { status: 405 });
}

function registerKeyMatches(request, env) {
  const expected = String(env.DISCORD_REGISTER_KEY || "");
  const got = request.headers.get("X-Fctzs-Register") || "";
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  }
  return diff === 0;
}

async function countRecentFeedbackByPlayer(env, playerId) {
  const since = new Date(Date.now() - Feedback.RATE_LIMIT_WINDOW_MS).toISOString();
  const path = `/rest/v1/${SUPABASE_TABLES.feedbackReports}?player_id=eq.${encodeURIComponent(playerId)}&created_at=gte.${encodeURIComponent(since)}&select=id`;
  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) {
    return { ok: false, status: res.status, text };
  }
  const rows = JSON.parse(text);
  const count = Array.isArray(rows) ? rows.length : 0;
  return { ok: true, count };
}

async function handleFeedbackAdminGet(request, env, url) {
  const auth = Feedback.assertFeedbackAdminAuth(request, env);
  if (!auth.ok) {
    return jsonErr(auth.error, auth.status);
  }
  const parsedQuery = Feedback.parseAdminListQuery(url.searchParams);
  if (!parsedQuery.ok) {
    return jsonErr(parsedQuery.error, 400);
  }
  const { status, limit } = parsedQuery.value;
  const listPath = `/rest/v1/${SUPABASE_TABLES.feedbackReports}?status=eq.${encodeURIComponent(status)}&select=id,kind,title,body,player_id,contact,status,created_at,updated_at&order=created_at.desc&limit=${limit}`;
  const { res, text } = await sbServiceFetch(env, listPath);
  if (!res.ok) {
    if (Feedback.isFeedbackTableMissing(res.status, text)) {
      return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
    }
    return jsonErr("Feedback list failed", res.status, { detail: text });
  }
  let reports = JSON.parse(text);
  if (!Array.isArray(reports)) reports = [];
  const playerIds = [...new Set(reports.map(row => String(row.player_id || "")).filter(Boolean))];
  const nameById = new Map();
  if (playerIds.length > 0) {
    const encodedIds = playerIds.map(id => encodeURIComponent(id)).join(",");
    const { res: playerRes, text: playerText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name&player_id=in.(${encodedIds})`
    );
    if (playerRes.ok) {
      const players = JSON.parse(playerText);
      if (Array.isArray(players)) {
        players.forEach(row => {
          if (row?.player_id) nameById.set(String(row.player_id), row.player_name || null);
        });
      }
    }
  }
  const enriched = reports.map(row => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    player_id: row.player_id,
    player_name: nameById.get(String(row.player_id)) || null,
    contact: row.contact || null,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  }));
  return jsonOk({ ok: true, reports: enriched });
}

async function handleFeedbackAdminPatch(request, env) {
  const auth = Feedback.assertFeedbackAdminAuth(request, env);
  if (!auth.ok) {
    return jsonErr(auth.error, auth.status);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonErr("Invalid JSON", 400);
  }
  const parsed = Feedback.validateAdminPatchBody(body);
  if (!parsed.ok) {
    return jsonErr(parsed.error, 400);
  }
  const { id, status } = parsed.value;
  const now = new Date().toISOString();
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.feedbackReports}?id=eq.${id}&select=id,status`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: { status, updated_at: now }
    }
  );
  if (!res.ok) {
    if (Feedback.isFeedbackTableMissing(res.status, text)) {
      return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
    }
    return jsonErr("Feedback update failed", res.status, { detail: text });
  }
  const rows = JSON.parse(text);
  const updated = Array.isArray(rows) ? rows[0] : rows;
  if (!updated?.id) {
    return jsonErr("Not found", 404);
  }
  return jsonOk({ ok: true, id: updated.id, status: updated.status });
}

async function hashSubmitterIp(request) {
  const forwarded = request.headers.get("X-Forwarded-For") || "";
  const ip = request.headers.get("CF-Connecting-IP") || forwarded.split(",")[0].trim();
  if (!ip) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function countRecentFeedbackByIpHash(env, ipHash) {
  const since = new Date(Date.now() - Feedback.RATE_LIMIT_WINDOW_MS).toISOString();
  const path = `/rest/v1/${SUPABASE_TABLES.feedbackReports}?submitter_ip_hash=eq.${encodeURIComponent(ipHash)}&created_at=gte.${encodeURIComponent(since)}&select=id`;
  const { res, text } = await sbServiceFetch(env, path);
  if (!res.ok) {
    return { ok: false, status: res.status, text };
  }
  const rows = JSON.parse(text);
  return { ok: true, count: Array.isArray(rows) ? rows.length : 0 };
}

async function handleFeedbackPost(request, env, ctx, callerPlayerId, body) {
  const validated = Feedback.validateFeedbackPayload(body);
  if (!validated.ok) {
    return jsonErr(validated.error, 400);
  }
  const ipHash = callerPlayerId ? null : await hashSubmitterIp(request);
  const recent = callerPlayerId
    ? await countRecentFeedbackByPlayer(env, callerPlayerId)
    : ipHash
      ? await countRecentFeedbackByIpHash(env, ipHash)
      : { ok: true, count: 0 };
  if (!recent.ok) {
    if (Feedback.isFeedbackTableMissing(recent.status, recent.text)) {
      return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
    }
    return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
  }
  if (Feedback.isFeedbackRateLimited(recent.count)) {
    return jsonErr("Too many feedback submissions. Please wait before posting again.", 429);
  }
  const { kind, title, body: reportBody, contact } = validated.value;
  const now = new Date().toISOString();
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.feedbackReports}`,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: [{
        kind,
        title,
        body: reportBody,
        player_id: callerPlayerId || null,
        contact,
        submitter_ip_hash: ipHash,
        status: "open",
        created_at: now,
        updated_at: now
      }]
    }
  );
  if (!res.ok) {
    if (Feedback.isFeedbackTableMissing(res.status, text)) {
      return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
    }
    return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
  }
  const createdRows = JSON.parse(text);
  const created = Array.isArray(createdRows) ? createdRows[0] : createdRows;
  const reportId = created?.id;
  if (reportId == null) {
    return jsonErr(Feedback.FEEDBACK_UNAVAILABLE_MESSAGE, 503);
  }

  // Discord へは通知しない。検知は管理エンドポイントの定期確認で行う。

  return jsonOk({ ok: true, id: reportId }, 201);
}

async function handleRegisterSessionCommand(request, env) {
  if (!env.DISCORD_REGISTER_KEY) {
    return jsonErr("Not found", 404);
  }
  if (!registerKeyMatches(request, env)) {
    return jsonErr("Unauthorized", 401);
  }
  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonErr("guild_id required", 400);
  }
  try {
    const result = await registerSessionSlashCommand(env.DISCORD_BOT_TOKEN, body?.guild_id);
    return jsonOk(result);
  } catch (err) {
    console.error("session command register failed:", err.message);
    return jsonErr(err.message || "register failed", err.status || 500);
  }
}

function discordInteractionUser(interaction) {
  return interaction?.member?.user || interaction?.user || null;
}

function discordOption(interaction, name) {
  const options = Array.isArray(interaction?.data?.options) ? interaction.data.options : [];
  return options.find(option => option?.name === name) || null;
}

function discordInteractionResponse(body) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" }
  });
}

function ephemeralDiscordMessage(content) {
  return discordInteractionResponse({
    type: 4,
    data: { content: String(content || ""), flags: 64 }
  });
}

async function findPlayerByDiscordId(env, discordId) {
  const id = String(discordId || "").trim();
  if (!id) return null;
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,discord_id&discord_id=eq.${encodeURIComponent(id)}&limit=1`
  );
  if (!res.ok) return null;
  const rows = JSON.parse(text);
  return Array.isArray(rows) ? (rows[0] || null) : null;
}

function isOpenRunForSessionCommand(run) {
  return String(run?.status || "") !== "done";
}

async function listRunsForSessionCommand(env, playerId) {
  const gmPath = `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id,status&gm_id=eq.${encodeURIComponent(playerId)}&order=title.asc&limit=200`;
  const [gmResult, memberRunIds] = await Promise.all([
    sbServiceFetch(env, gmPath),
    fetchRunIdsByPlayer(env, null, playerId)
  ]);
  const runs = new Map();
  if (gmResult.res.ok) {
    for (const run of JSON.parse(gmResult.text) || []) {
      if (run?.id && isOpenRunForSessionCommand(run)) runs.set(String(run.id), run);
    }
  }
  const missingIds = memberRunIds.filter(id => !runs.has(String(id)));
  if (missingIds.length > 0) {
    const encoded = missingIds.map(id => encodeURIComponent(id)).join(",");
    const { res, text } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id,status&id=in.(${encoded})&limit=200`
    );
    if (res.ok) {
      for (const run of JSON.parse(text) || []) {
        if (run?.id && isOpenRunForSessionCommand(run)) runs.set(String(run.id), run);
      }
    }
  }
  return [...runs.values()];
}

const SESSION_BLOCK_RAW_TEXT = "System: Session Booked (Full Day)";

function sessionBlockDateYmd(sessionDate) {
  const targetDate = new Date(sessionDate);
  if (Number.isNaN(targetDate.getTime())) return null;
  return targetDate.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

function sessionBlockPlayerIds(gmId, memberIds) {
  return [...new Set([gmId, ...(memberIds || [])].filter(Boolean).map(String))];
}

async function upsertSessionDayNg(env, playerIds, ymd) {
  const ids = [...new Set((playerIds || []).map(id => String(id)).filter(Boolean))];
  if (!ymd || ids.length === 0) return { ok: true, count: 0 };
  const updates = [];
  for (const playerId of ids) {
    for (const slot of ["afternoon", "night"]) {
      updates.push({
        player_id: playerId,
        target_date: ymd,
        time_slot: slot,
        status: "ng",
        raw_text: SESSION_BLOCK_RAW_TEXT
      });
    }
  }
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.playerAvailability}`,
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: updates
    }
  );
  return { ok: res.ok, count: updates.length, status: res.status, text };
}

async function editDeferredInteraction(interaction, content) {
  const applicationId = interaction?.application_id;
  const token = interaction?.token;
  if (!applicationId || !token) return;
  const response = await fetch(
    `${DISCORD_API_BASE_URL}/webhooks/${applicationId}/${token}/messages/@original`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: String(content || "").slice(0, 2000) })
    }
  );
  if (!response.ok) {
    console.error("Discord followup failed:", response.status);
  }
}

async function autocompleteSessionSlash(interaction, env) {
  const focused = (interaction.data?.options || []).find(option => option?.focused);
  if (focused?.name === "start") {
    return discordInteractionResponse({
      type: 8,
      data: { choices: suggestSessionStarts(focused.value) }
    });
  }
  const discordUser = discordInteractionUser(interaction);
  const player = discordUser?.id ? await findPlayerByDiscordId(env, discordUser.id) : null;
  if (!player?.player_id) {
    return discordInteractionResponse({ type: 8, data: { choices: [] } });
  }
  const runs = await listRunsForSessionCommand(env, player.player_id);
  return discordInteractionResponse({
    type: 8,
    data: { choices: buildRunChoices(runs, focused?.name === "run" ? focused.value : "") }
  });
}

async function runSessionSlashCommand(interaction, env, ctx) {
  const discordUser = discordInteractionUser(interaction);
  const player = discordUser?.id ? await findPlayerByDiscordId(env, discordUser.id) : null;
  if (!player?.player_id) {
    return "特設サイトの名簿に、このDiscordが連携されていません。";
  }

  const runValue = String(discordOption(interaction, "run")?.value || "").trim();
  const startRaw = discordOption(interaction, "start")?.value;
  const titleRaw = String(discordOption(interaction, "title")?.value || "").trim();
  const streamResult = normalizeSessionStreamUrl(discordOption(interaction, "stream")?.value);
  if (!streamResult.ok) return streamResult.error;

  const startResult = parseSessionStart(startRaw);
  if (!startResult.ok) return startResult.error;
  if (titleRaw.length > 200) return "回のタイトルは200文字までです。";

  const runs = await listRunsForSessionCommand(env, player.player_id);
  const runById = runs.find(row => String(row.id) === runValue) || null;
  const runsByTitle = runs.filter(row => String(row.title || "") === runValue);
  const run = runById || (runsByTitle.length === 1 ? runsByTitle[0] : null);
  if (!run?.id) {
    return "卓は候補から選んでください。";
  }

  const memberIds = await fetchPlayerIdsByRunIds(env, [run.id]);
  const members = memberIds.get(String(run.id)) || [];
  const isGm = String(run.gm_id || "") === String(player.player_id);
  const isMember = members.includes(String(player.player_id));
  if (!isGm && !isMember) {
    return "この卓のGMか参加プレイヤーだけが追加できます。";
  }

  const startIso = new Date(startResult.iso).toISOString();
  const duplicatePath = `/rest/v1/${SUPABASE_TABLES.sessions}?select=id&run_id=eq.${encodeURIComponent(run.id)}&start=eq.${encodeURIComponent(startIso)}&limit=1`;
  const duplicate = await sbServiceFetch(env, duplicatePath);
  if (!duplicate.res.ok) {
    return "既存予定の確認に失敗しました。";
  }
  const duplicateRows = JSON.parse(duplicate.text);
  if (Array.isArray(duplicateRows) && duplicateRows.length > 0) {
    return "同じ卓の同じ開始日時の予定が既にあります。";
  }

  const payload = {
    run_id: run.id,
    title: titleRaw || null,
    start: startIso,
    stream_url: streamResult.value,
    status: "scheduled"
  };
  const inserted = await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.sessions}`, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: [payload]
  });
  if (!inserted.res.ok) {
    console.error("Discord session create failed:", inserted.text);
    return "セッション予定の追加に失敗しました。";
  }

  const siteUrl = resolveSiteUrl(env);
  const detailUrl = `${siteUrl}/sessions/detail.html?id=${encodeURIComponent(run.id)}`;
  const when = formatSessionStartJst(startIso);
  const titleLine = titleRaw ? `\n${titleRaw}` : "";
  const syncIds = sessionBlockPlayerIds(run.gm_id, members);
  const ymd = sessionBlockDateYmd(startIso);
  if (syncIds.length > 0 && ymd) {
    const synced = await upsertSessionDayNg(env, syncIds, ymd);
    if (!synced.ok) {
      console.error("Discord session availability sync failed:", synced.text);
    }
  }
  scheduleCreateNotify(ctx, env, {
    kindLabel: "セッション",
    title: titleRaw || when,
    actorPlayerId: player.player_id,
    actorName: player.player_name || player.player_id,
    extraLine: `卓: ${run.title || run.id}`,
    detailUrl
  });
  return `セッション予定を追加しました。\n${run.title || run.id}${titleLine}\n${when}\n${detailUrl}`;
}

async function handleInteraction(request, env, ctx) {
  const signature = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  const body = await request.text();

  if (!signature || !timestamp || !env.DISCORD_PUBLIC_KEY) {
    return new Response('Invalid request signature', { status: 401 });
  }

  let isVerified = false;
  try {
    // Discord Developer Portalの登録要件なので、本文解釈より先に署名を検証する。
    isVerified = nacl.sign.detached.verify(
      new TextEncoder().encode(timestamp + body),
      hexToUint8Array(signature),
      hexToUint8Array(env.DISCORD_PUBLIC_KEY)
    );
  } catch {
    return new Response('Invalid request signature', { status: 401 });
  }

  if (!isVerified) {
    return new Response('Invalid request signature', { status: 401 });
  }

  const interaction = JSON.parse(body);

  if (interaction.type === 1) {
    return new Response(JSON.stringify({ type: 1 }), {
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (interaction.data?.name === SESSION_SLASH_COMMAND_NAME && interaction.type === 4) {
    try {
      return await autocompleteSessionSlash(interaction, env);
    } catch (err) {
      console.error("Discord session autocomplete failed:", err);
      return discordInteractionResponse({ type: 8, data: { choices: [] } });
    }
  }

  if (interaction.data?.name === SESSION_SLASH_COMMAND_NAME && interaction.type === 2) {
    // 3秒を超えると Discord が「応答しませんでした」と出す。先に受付だけ返し、結果はチャンネル全員に見せる。
    ctx.waitUntil((async () => {
      try {
        const content = await runSessionSlashCommand(interaction, env, ctx);
        await editDeferredInteraction(interaction, content);
      } catch (err) {
        console.error("Discord session command failed:", err);
        await editDeferredInteraction(interaction, "セッション予定の追加に失敗しました。");
      }
    })());
    return discordInteractionResponse({ type: 5 });
  }

  if (interaction.type === 2 || interaction.type === 4) {
    if (interaction.type === 4) {
      return discordInteractionResponse({ type: 8, data: { choices: [] } });
    }
    return ephemeralDiscordMessage("このコマンドにはまだ対応していません。Worker を再デプロイしてください。");
  }

  if (interaction.type === 3) {
    const customId = interaction.data.custom_id;
    if (customId.startsWith("join_")) {
      const recruitmentId = customId.replace("join_", "");
      ctx.waitUntil(registerParticipant(recruitmentId, interaction.member.user, env));

      return new Response(JSON.stringify({
        type: 4,
        data: { content: "参加希望を受け付けました！", flags: 64 }
      }), { headers: { 'Content-Type': 'application/json' } });
    }
  }
}

function handleOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS, PATCH, DELETE",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Discord-Provider-Token, X-Feedback-Admin-Token",
    }
  });
}

/**
 * SupabaseへのAPI通信を共通化・正規化する内部関数。
 * options.serviceRole=true でService Role鍵、falseで利用者Bearer（未指定時は匿名鍵）を使う。
 */
async function supabaseRest(env, pathAndQuery, options = {}) {
  const { request = null, serviceRole = false, method, headers = {}, body } = options;

  if (serviceRole && !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("内部処理エラー: SUPABASE_SERVICE_ROLE_KEY が設定されていません");
    throw new Error("Service Role is not configured");
  }

  const apiKey = serviceRole ? env.SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_ANON_KEY;
  // 利用者認証を引き継ぐ経路だけBearerを採用し、内部処理は匿名キーへ明示的にフォールバックする。
  const authHeader = request?.headers?.get("Authorization");

  const fetchOptions = {
    method: method || "GET",
    headers: {
      "apikey": apiKey,
      "Authorization": serviceRole ? `Bearer ${apiKey}` : (authHeader || `Bearer ${apiKey}`),
      "Content-Type": "application/json",
      ...headers
    }
  };
  if (body) {
    fetchOptions.body = typeof body === "string" ? body : JSON.stringify(body);
  }

  const res = await fetch(`${env.SUPABASE_URL}${pathAndQuery}`, fetchOptions);
  const text = await res.text();
  return { res, text };
}

/** 利用者認証を引き継ぐ通常経路。 */
async function sbFetch(env, request, pathAndQuery, options = {}) {
  return supabaseRest(env, pathAndQuery, { ...options, request });
}

/**
 * Auth APIで利用者JWTを検証し、成功時のみuser JSONを返す。
 * JWT本文はログ・レスポンスへ含めない。
 */
async function getAuthenticatedUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(authorization)) return null;

  try {
    const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: authorization
      }
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    console.warn("利用者認証APIへの接続に失敗しました");
    return null;
  }
}

async function validateUserBearer(request, env) {
  return !!(await getAuthenticatedUser(request, env));
}

function decodeBearerJwtPayload(request) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  try {
    const payloadPart = match[1].split(".")[1];
    if (!payloadPart) return null;
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

/** Auth user / JWT / Admin API から Discord snowflake を取り出す。 */
function extractDiscordIdFromAuthUser(user) {
  if (!user) return null;
  const meta = user.user_metadata || {};
  const appMeta = user.app_metadata || {};
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const candidates = [
    meta.provider_id,
    meta.sub,
    meta.discord_id,
    meta.custom_claims?.provider_id,
    meta.custom_claims?.sub,
    appMeta.provider_id,
    appMeta.sub,
    ...identities.flatMap(identity => {
      const provider = String(identity?.provider || "").toLowerCase();
      if (provider && provider !== "discord") return [];
      const data = identity.identity_data || {};
      return [data.provider_id, data.sub, data.id, data.user_id, identity.id];
    })
  ];
  for (const candidate of candidates) {
    const raw = String(candidate || "").trim();
    if (!raw) continue;
    // UUID は除外し、Discord snowflake（おおむね17〜20桁）だけを採用する
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw)) {
      continue;
    }
    const matched = raw.match(/(\d{17,20})/);
    if (matched) return matched[1];
  }
  return null;
}

/** Service Role の Admin API で identities 付きユーザーを取り、Discord ID を補完する。 */
async function fetchAuthAdminUser(env, userId) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !userId) return null;
  try {
    const response = await fetch(
      `${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(8000),
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
        }
      }
    );
    if (!response.ok) {
      console.warn("Auth Admin ユーザー取得に失敗:", response.status);
      return null;
    }
    return await response.json();
  } catch (err) {
    console.warn("Auth Admin ユーザー取得エラー:", err);
    return null;
  }
}

async function resolveDiscordIdForRequest(request, env, user, providerToken = null) {
  let discordId = extractDiscordIdFromAuthUser(user);
  if (discordId) return discordId;

  const jwtPayload = decodeBearerJwtPayload(request);
  if (jwtPayload) {
    discordId = extractDiscordIdFromAuthUser({
      id: jwtPayload.sub,
      user_metadata: jwtPayload.user_metadata || jwtPayload,
      app_metadata: jwtPayload.app_metadata || {},
      identities: jwtPayload.identities || []
    });
    if (discordId) return discordId;
  }

  const adminUser = await fetchAuthAdminUser(env, user?.id || jwtPayload?.sub);
  if (adminUser) {
    discordId = extractDiscordIdFromAuthUser(adminUser);
    if (discordId) return discordId;
  }

  // Auth メタデータに無い場合、Discord OAuth の provider_token で @me を叩く
  const tokenFromHeader = request.headers.get("X-Discord-Provider-Token");
  const token = String(providerToken || tokenFromHeader || "").trim();
  if (token) {
    discordId = await fetchDiscordIdWithProviderToken(token);
    if (discordId) return discordId;
  }
  return null;
}

async function fetchDiscordIdWithProviderToken(providerToken) {
  if (!providerToken) return null;
  try {
    const response = await fetch("https://discord.com/api/users/@me", {
      method: "GET",
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${providerToken}` }
    });
    if (!response.ok) {
      console.warn("Discord @me 取得に失敗:", response.status);
      return null;
    }
    const data = await response.json();
    const id = String(data?.id || "").trim();
    return /^\d{17,20}$/.test(id) ? id : null;
  } catch (err) {
    console.warn("Discord @me 取得エラー:", err);
    return null;
  }
}

async function listClaimablePlayers(env, discordId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,user_id,discord_id&order=player_name.asc`
  );
  if (!res.ok) {
    console.warn("claimable players 取得失敗:", text);
    return [];
  }
  const rows = JSON.parse(text);
  const list = Array.isArray(rows) ? rows : [];
  // 選択UI用: user_id 未設定をすべて出す（紐づけ可否は POST /api/me/link 側で判定）
  // 自分の Discord ID と一致する行は先頭に寄せる
  const unlinked = list
    .filter(p => !p.user_id)
    .map(p => ({
      player_id: p.player_id,
      player_name: p.player_name,
      discord_id: p.discord_id ? String(p.discord_id).trim() : "",
      user_id: p.user_id || null
    }));
  if (!discordId) {
    return unlinked.sort((a, b) =>
      String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja")
    );
  }
  const matched = [];
  const others = [];
  for (const p of unlinked) {
    if (p.discord_id && p.discord_id === String(discordId)) matched.push(p);
    else others.push(p);
  }
  others.sort((a, b) =>
    String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja")
  );
  return [...matched, ...others];
}

/**
 * JWT の本人を players.player_id へ解決する。
 * 1) players.user_id = auth.users.id（Auth UUID）
 * 2) 未連携時は players.discord_id = Discord snowflake で検索し、user_id を自動連携
 * Auth UUID と Discord snowflake を直接比較しない。
 * 名簿照合は Service Role（公開 SELECT でも JWT 経路と揃える）。
 */
async function resolveCallerPlayerId(request, env) {
  const user = await getAuthenticatedUser(request, env);
  if (!user?.id) return null;
  const authUserId = String(user.id);

  const { res: byUserRes, text: byUserText } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,user_id,discord_id&user_id=eq.${encodeURIComponent(authUserId)}&limit=1`
  );
  if (byUserRes.ok) {
    const byUserRows = JSON.parse(byUserText);
    if (Array.isArray(byUserRows) && byUserRows[0]?.player_id) {
      return String(byUserRows[0].player_id);
    }
  }

  const discordId = await resolveDiscordIdForRequest(request, env, user);
  if (!discordId) return null;

  let matchedRow = null;
  const { res: byDiscordRes, text: byDiscordText } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,user_id,discord_id&discord_id=eq.${encodeURIComponent(discordId)}&limit=1`
  );
  if (byDiscordRes.ok) {
    const byDiscordRows = JSON.parse(byDiscordText);
    if (Array.isArray(byDiscordRows) && byDiscordRows[0]?.player_id) {
      matchedRow = byDiscordRows[0];
    }
  }

  // eq 照合で漏れないよう、全件を trim 比較でも拾う（空白・型ゆれ対策）
  if (!matchedRow) {
    const { res: allRes, text: allText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,user_id,discord_id`
    );
    if (allRes.ok) {
      const allRows = JSON.parse(allText);
      matchedRow = (Array.isArray(allRows) ? allRows : []).find(
        p => String(p?.discord_id || "").trim() === String(discordId)
      ) || null;
    }
  }
  if (!matchedRow?.player_id) return null;

  const playerId = String(matchedRow.player_id);
  const linkedUserId = matchedRow.user_id ? String(matchedRow.user_id) : "";

  // RLS は players.user_id = auth.uid() を見るため、Discord 解決後に Auth UUID を書き戻す。
  if (linkedUserId !== authUserId) {
    try {
      const { res: conflictRes, text: conflictText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_id&user_id=eq.${encodeURIComponent(authUserId)}&limit=1`
      );
      const conflictRows = conflictRes.ok ? JSON.parse(conflictText) : [];
      const conflictPlayerId = Array.isArray(conflictRows) && conflictRows[0]?.player_id
        ? String(conflictRows[0].player_id)
        : null;
      if (!conflictPlayerId || conflictPlayerId === playerId) {
        await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.players}?player_id=eq.${encodeURIComponent(playerId)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: { user_id: authUserId }
          }
        );
      } else {
        console.error("players.user_id 自動連携をスキップ: 別プレイヤーに同一 Auth UUID が既にある", {
          playerId,
          conflictPlayerId
        });
      }
    } catch (err) {
      console.error("players.user_id 自動連携に失敗:", err);
    }
  }

  return playerId;
}

/**
 * Service Roleは署名検証済みInteraction・Cron・認証後の内部同期だけから呼ぶ。
 * 通常HTTPルーターへrequestを受け取る形では公開せず、Secretをログやレスポンスへ含めない。
 */
async function sbServiceFetch(env, pathAndQuery, options = {}) {
  return supabaseRest(env, pathAndQuery, { ...options, serviceRole: true });
}

function appendSafeViewQuery(url, allowedFilters, allowedOrderColumns, defaultOrder, selectColumns) {
  const params = new URLSearchParams({ select: selectColumns });

  for (const filter of allowedFilters) {
    const value = url.searchParams.get(filter);
    if (value && /^(?:eq|neq|in)\.[A-Za-z0-9_.,()%-]+$/.test(value)) {
      params.set(filter, value);
    }
  }

  const order = url.searchParams.get("order");
  if (order) {
    const clauses = order.split(",");
    const valid = clauses.every(clause => {
      const [column, direction, nulls] = clause.split(".");
      return allowedOrderColumns.includes(column)
        && (!direction || direction === "asc" || direction === "desc")
        && (!nulls || nulls === "nullsfirst" || nulls === "nullslast");
    });
    if (valid) params.set("order", order);
  } else if (defaultOrder) {
    params.set("order", defaultOrder);
  }

  for (const name of ["limit", "offset"]) {
    const raw = url.searchParams.get(name);
    if (raw && /^\d+$/.test(raw)) {
      params.set(name, String(Math.min(Number(raw), name === "limit" ? 100 : 10000)));
    }
  }

  return params.toString();
}

async function handleGet(request, env, url) {
    const retiredHint = RETIRED_GET_ROUTES[url.pathname];
    if (retiredHint) {
      return new Response(JSON.stringify({ error: "Gone", detail: retiredHint }), { status: 410, headers: jsonHeaders });
    }

    const fixedProxyPath = FIXED_GET_PROXY_ROUTES[url.pathname];
    if (fixedProxyPath) {
      const { res, text } = await sbFetch(env, request, fixedProxyPath);
      return proxyJson(res, text);
    }

    const searchProxyBase = SEARCH_PASSTHROUGH_GET_ROUTES[url.pathname];
    if (searchProxyBase) {
      const { res, text } = await sbFetch(env, request, `${searchProxyBase}${url.search}`);
      return proxyJson(res, text);
    }

    // ビューは security_invoker のため、anon RLS だと空になる。Service Role で読む。
    if (request.method === "GET" && url.pathname === "/api/character_last_session") {
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.characterLastSession}?select=character_id,last_session_start`
      );
      return proxyJson(res, text);
    }

    // ログイン本人のプレイヤー解決（Discord 自動連携込み）。ホーム等のクライアント照合の正本。
    if (request.method === "GET" && url.pathname === "/api/me") {
      const user = await getAuthenticatedUser(request, env);
      if (!user?.id) {
        return jsonErr("Unauthorized", 401);
      }
      const discordId = await resolveDiscordIdForRequest(request, env, user);
      const claimablePlayers = await listClaimablePlayers(env, discordId);
      const playerId = await resolveCallerPlayerId(request, env);
      if (!playerId) {
        return new Response(JSON.stringify({
          linked: false,
          player: null,
          discord_id: discordId,
          auth_user_id: String(user.id),
          claimable_players: claimablePlayers
        }), { status: 200, headers: jsonHeaders });
      }
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,user_id,discord_id&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
      );
      if (!res.ok) {
        return proxyJson(res, text);
      }
      const rows = JSON.parse(text);
      const player = Array.isArray(rows) && rows[0] ? rows[0] : null;
      return new Response(JSON.stringify({
        linked: Boolean(player),
        player,
        discord_id: discordId || player?.discord_id || null,
        auth_user_id: String(user.id),
        claimable_players: []
      }), { status: 200, headers: jsonHeaders });
    }

    // ---- Comments (既存保持) ----
    if (request.method === "GET" && url.pathname === "/api/comments") {
      const target_type = url.searchParams.get("target_type");
      const target_id = url.searchParams.get("target_id");
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.comments}?select=*&target_type=eq.${target_type}&target_id=eq.${target_id}&order=created_at.asc`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/comments/recent") {
      const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.comments}?select=id,created_at,target_type,target_id,author,body&order=created_at.desc&limit=${limit}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    if (
      request.method === "GET"
      && ["/api/comments/recent/with_names", "/api/comments/recent_with_names"].includes(url.pathname)
    ) {
      const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.recentCommentsWithNames}?select=id,created_at,target_type,target_id,author,body,target_name&order=created_at.desc&limit=${limit}`;
      const { res, text } = await sbFetch(env, request, apiUrl);
      return proxyJson(res, text);
    }

    // ---- Impressions（閲覧は公開。ネタバレは画面側でワンクッション） ----
    if (request.method === "GET" && url.pathname === "/api/impressions") {
      const callerPlayerId = await resolveCallerPlayerId(request, env);

      const runId = url.searchParams.get("run_id");
      const scenarioId = url.searchParams.get("scenario_id");
      if (!runId && !scenarioId) {
        return jsonErr("run_id or scenario_id required", 400);
      }
      if (runId && scenarioId) {
        return jsonErr("Specify only one of run_id or scenario_id", 400);
      }

      if (runId) {
        const run = await fetchRunBrief(env, runId);
        if (!run) return jsonErr("Run not found", 404);

        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.impressions}?select=*&run_id=eq.${encodeURIComponent(runId)}&order=created_at.asc`
        );
        if (!res.ok) return jsonErr("Impressions lookup failed", res.status, { detail: text });
        const rows = JSON.parse(text) || [];
        return jsonOk({
          items: Array.isArray(rows) ? rows : [],
          can_view_all: true,
          can_post: Boolean(callerPlayerId),
          run: { id: run.id, title: run.title, scenario_id: run.scenario_id, status: run.status }
        });
      }

      const scenario = await fetchScenarioBrief(env, scenarioId);
      if (!scenario) return jsonErr("Scenario not found", 404);

      const { res: runRes, text: runText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id,scenario_id,status&scenario_id=eq.${encodeURIComponent(scenarioId)}`
      );
      if (!runRes.ok) return jsonErr("Runs lookup failed", runRes.status, { detail: runText });
      const runs = JSON.parse(runText) || [];
      const runMap = new Map(runs.map(r => [String(r.id), r]));

      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.impressions}?select=*&scenario_id=eq.${encodeURIComponent(scenarioId)}&order=created_at.desc`
      );
      if (!res.ok) return jsonErr("Impressions lookup failed", res.status, { detail: text });
      const rows = JSON.parse(text) || [];

      const participantRunIds = [];
      if (callerPlayerId) {
        for (const run of runs) {
          if (await isRunParticipant(env, callerPlayerId, run)) {
            participantRunIds.push(String(run.id));
          }
        }
      }
      const participantSet = new Set(participantRunIds);

      const items = (Array.isArray(rows) ? rows : []).map(row => {
        const rowRunId = row.run_id != null && String(row.run_id).trim() !== ""
          ? String(row.run_id)
          : null;
        if (!rowRunId) {
          return { ...row, run_title: null, scope: "scenario" };
        }
        const run = runMap.get(rowRunId);
        return {
          ...row,
          run_title: run?.title || rowRunId,
          scope: "run"
        };
      });

      return jsonOk({
        items,
        participant_run_ids: participantRunIds,
        runs: runs.map(r => ({
          id: r.id,
          title: r.title,
          status: r.status,
          is_participant: participantSet.has(String(r.id))
        })),
        can_post: Boolean(callerPlayerId),
        can_view_all: true
      });
    }

    // 感想フィード（一覧ページ用）。閲覧は公開。
    if (request.method === "GET" && url.pathname === "/api/impressions/feed") {
      const callerPlayerId = await resolveCallerPlayerId(request, env);

      const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1), 100);
      const filterScenarioId = url.searchParams.get("scenario_id");
      const filterAuthorId = url.searchParams.get("author_player_id");

      const queryParts = [
        "select=*",
        "order=created_at.desc",
        `limit=${limit}`
      ];
      if (filterScenarioId) {
        queryParts.push(`scenario_id=eq.${encodeURIComponent(filterScenarioId)}`);
      }
      if (filterAuthorId) {
        queryParts.push(`author_player_id=eq.${encodeURIComponent(filterAuthorId)}`);
      }

      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.impressions}?${queryParts.join("&")}`
      );
      if (!res.ok) return jsonErr("Impressions lookup failed", res.status, { detail: text });
      const rows = JSON.parse(text) || [];

      const runIds = [...new Set(rows.map(r => r.run_id).filter(Boolean).map(String))];
      const scenarioIds = [...new Set(rows.map(r => r.scenario_id).filter(Boolean).map(String))];

      const runMap = new Map();
      if (runIds.length > 0) {
        const encoded = runIds.map(encodeURIComponent).join(",");
        const { res: runRes, text: runText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,gm_id,scenario_id,status&id=in.(${encoded})`
        );
        if (runRes.ok) {
          for (const run of JSON.parse(runText) || []) {
            runMap.set(String(run.id), run);
          }
        }
      }

      const scenarioTitleMap = new Map();
      if (scenarioIds.length > 0) {
        const encoded = scenarioIds.map(encodeURIComponent).join(",");
        const { res: scRes, text: scText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.scenarios}?select=id,title&id=in.(${encoded})`
        );
        if (scRes.ok) {
          for (const sc of JSON.parse(scText) || []) {
            scenarioTitleMap.set(String(sc.id), sc.title || sc.id);
          }
        }
      }

      const items = (Array.isArray(rows) ? rows : []).map(row => {
        const rowRunId = row.run_id != null && String(row.run_id).trim() !== ""
          ? String(row.run_id)
          : null;
        const scenarioId = String(row.scenario_id || "");
        if (rowRunId) {
          const run = runMap.get(rowRunId);
          return {
            ...row,
            scenario_title: scenarioTitleMap.get(scenarioId) || scenarioId || null,
            run_title: run?.title || rowRunId,
            scope: "run"
          };
        }
        return {
          ...row,
          scenario_title: scenarioTitleMap.get(scenarioId) || scenarioId || null,
          run_title: null,
          scope: "scenario"
        };
      });

      return jsonOk({
        items,
        can_post: Boolean(callerPlayerId),
        can_view_all: true,
        limit,
        filters: {
          scenario_id: filterScenarioId || null,
          author_player_id: filterAuthorId || null
        }
      });
    }

    // トップ向け新着感想（ゲスト可）。ネタバレ本文は返さない。
    if (request.method === "GET" && url.pathname === "/api/impressions/recent") {
      const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "5", 10) || 5, 1), 20);
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.impressions}?select=id,created_at,author,author_player_id,scenario_id,run_id,is_spoiler,body&order=created_at.desc&limit=${limit}`
      );
      if (!res.ok) return jsonErr("Impressions lookup failed", res.status, { detail: text });

      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return jsonErr("failed to parse impressions/recent payload", 502);
      }
      if (!Array.isArray(rows)) {
        return jsonErr("unexpected impressions/recent payload", 502);
      }

      const scenarioIds = [...new Set(rows.map(row => row.scenario_id).filter(Boolean).map(String))];
      const runIds = [...new Set(rows.map(row => row.run_id).filter(Boolean).map(String))];
      const scenarioTitleMap = new Map();
      const runTitleMap = new Map();

      if (scenarioIds.length > 0) {
        const encoded = scenarioIds.map(encodeURIComponent).join(",");
        const { res: scRes, text: scText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.scenarios}?select=id,title&id=in.(${encoded})`
        );
        if (scRes.ok) {
          try {
            for (const scenario of JSON.parse(scText) || []) {
              scenarioTitleMap.set(String(scenario.id), scenario.title || scenario.id);
            }
          } catch {
            return jsonErr("failed to parse impressions/recent scenarios", 502);
          }
        }
      }

      if (runIds.length > 0) {
        const encoded = runIds.map(encodeURIComponent).join(",");
        const { res: runRes, text: runText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title&id=in.(${encoded})`
        );
        if (runRes.ok) {
          try {
            for (const run of JSON.parse(runText) || []) {
              runTitleMap.set(String(run.id), run.title || run.id);
            }
          } catch {
            return jsonErr("failed to parse impressions/recent runs", 502);
          }
        }
      }

      const items = rows.map(row => {
        const isSpoiler = row?.is_spoiler !== false && row?.is_spoiler !== "false";
        const scenarioId = row?.scenario_id ? String(row.scenario_id) : null;
        const runId = row?.run_id != null && String(row.run_id).trim() !== ""
          ? String(row.run_id)
          : null;
        return {
          id: row?.id || null,
          created_at: row?.created_at || null,
          author: row?.author || "",
          author_player_id: row?.author_player_id || null,
          scenario_id: scenarioId,
          scenario_title: (scenarioId && scenarioTitleMap.get(scenarioId)) || scenarioId,
          run_id: runId,
          run_title: (runId && runTitleMap.get(runId)) || runId,
          is_spoiler: isSpoiler,
          body: isSpoiler ? null : (row?.body ?? null)
        };
      });

      return jsonOk({ items, limit });
    }

    // 年末投票の受付状態（ゲスト可）
    if (request.method === "GET" && url.pathname === "/api/vote") {
      const window = resolveVoteWindow(env);
      return jsonOk({
        year: window.year,
        starts_at: window.startsAt,
        ends_at: window.endsAt,
        open: window.open,
        force_open: window.forceOpen,
        enforce_window: window.enforceWindow,
        character_votes: VOTE_ID_COUNT,
        scenario_votes: VOTE_ID_COUNT
      });
    }

    // 自分の投票とセリフ投稿
    if (request.method === "GET" && url.pathname === "/api/vote/me") {
      const callerPlayerId = await resolveCallerPlayerId(request, env);
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const window = resolveVoteWindow(env);
      const ballotPath = `/rest/v1/${SUPABASE_TABLES.voteBallots}?select=year,player_id,character_ids,scenario_ids,npc_scenario,npc_name,updated_at&year=eq.${window.year}&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`;
      const quotesPath = `/rest/v1/${SUPABASE_TABLES.voteQuotes}?select=id,body,created_at&year=eq.${window.year}&player_id=eq.${encodeURIComponent(callerPlayerId)}&order=created_at.desc&limit=100`;
      const [ballotRes, quotesRes] = await Promise.all([
        sbServiceFetch(env, ballotPath),
        sbServiceFetch(env, quotesPath)
      ]);
      if (!ballotRes.res.ok) return jsonErr("Vote ballot lookup failed", ballotRes.res.status, { detail: ballotRes.text });
      if (!quotesRes.res.ok) return jsonErr("Vote quotes lookup failed", quotesRes.res.status, { detail: quotesRes.text });

      let ballots;
      let quotes;
      try {
        ballots = JSON.parse(ballotRes.text);
        quotes = JSON.parse(quotesRes.text);
      } catch {
        return jsonErr("failed to parse vote/me payload", 502);
      }

      return jsonOk({
        year: window.year,
        open: window.open,
        starts_at: window.startsAt,
        ends_at: window.endsAt,
        ballot: Array.isArray(ballots) && ballots[0] ? ballots[0] : null,
        quotes: Array.isArray(quotes) ? quotes : []
      });
    }

    if (request.method === "GET" && url.pathname === "/api/vote/quotes/candidates") {
      const gate = Vote.resolveQuoteCandidatesGate(env);
      if (!gate.open) {
        return jsonErr("quote candidates not published yet", 403, { starts_at: gate.startsAt });
      }
      const fetched = await fetchApprovedVoteQuotes(env, gate.year);
      if (!fetched.ok) {
        return jsonErr("Vote quote candidates lookup failed", fetched.status, { detail: fetched.detail });
      }
      const characterIds = [...new Set(
        fetched.quotes.map(row => row?.character_id).filter(Boolean).map(id => String(id))
      )];
      const charactersById = await fetchCharactersByIds(env, characterIds);
      const items = fetched.quotes.map(row => {
        const characterId = row?.character_id != null ? String(row.character_id) : null;
        return buildQuoteCandidateItem(env, row, characterId ? charactersById.get(characterId) : null);
      });
      return jsonOk({ year: gate.year, items });
    }

    if (request.method === "GET" && url.pathname === "/api/vote/quotes/ballot/me") {
      const callerPlayerId = await resolveCallerPlayerId(request, env);
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const gate = Vote.resolveQuoteCandidatesGate(env);
      if (!gate.open) {
        return jsonErr("quote candidates not published yet", 403, { starts_at: gate.startsAt });
      }
      const ballotPath = `/rest/v1/${SUPABASE_TABLES.voteQuoteBallots}?select=year,quote_id,created_at&year=eq.${gate.year}&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`;
      const { res, text } = await sbServiceFetch(env, ballotPath);
      if (!res.ok) return jsonErr("Vote quote ballot lookup failed", res.status, { detail: text });
      let rows;
      try {
        rows = JSON.parse(text);
      } catch {
        return jsonErr("failed to parse vote quote ballot payload", 502);
      }
      const ballot = Array.isArray(rows) && rows[0] ? rows[0] : null;
      return jsonOk({
        year: gate.year,
        quote_id: ballot?.quote_id ?? null
      });
    }

    if (request.method === "GET" && url.pathname === "/api/vote/results") {
      const gate = Vote.resolveVoteResultsGate(env);
      if (!gate.open) {
        return jsonErr("vote results not published yet", 403, { starts_at: gate.startsAt });
      }
      const year = gate.year;
      const [ballotRes, quoteBallotRes, quotesFetched] = await Promise.all([
        sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.voteBallots}?select=character_ids,scenario_ids,npc_scenario,npc_name&year=eq.${year}`
        ),
        sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.voteQuoteBallots}?select=quote_id&year=eq.${year}`
        ),
        fetchApprovedVoteQuotes(env, year)
      ]);
      if (!ballotRes.res.ok) {
        return jsonErr("Vote ballots lookup failed", ballotRes.res.status, { detail: ballotRes.text });
      }
      if (!quoteBallotRes.res.ok) {
        return jsonErr("Vote quote ballots lookup failed", quoteBallotRes.res.status, { detail: quoteBallotRes.text });
      }
      if (!quotesFetched.ok) {
        return jsonErr("Vote quote candidates lookup failed", quotesFetched.status, { detail: quotesFetched.detail });
      }
      let ballots;
      let quoteBallots;
      try {
        ballots = JSON.parse(ballotRes.text);
        quoteBallots = JSON.parse(quoteBallotRes.text);
      } catch {
        return jsonErr("failed to parse vote results payload", 502);
      }
      const quoteMetaById = await buildQuoteMetaMap(env, quotesFetched.quotes);
      const charIds = new Set();
      const scenarioIds = new Set();
      for (const ballot of Array.isArray(ballots) ? ballots : []) {
        (ballot?.character_ids || []).forEach(id => {
          if (id) charIds.add(String(id));
        });
        (ballot?.scenario_ids || []).forEach(id => {
          if (id) scenarioIds.add(String(id));
        });
      }
      const [charactersById, scenariosById] = await Promise.all([
        fetchCharactersByIds(env, [...charIds]),
        fetchScenariosByIds(env, [...scenarioIds])
      ]);
      const rankings = Vote.buildVoteResultsPayload({
        ballots: Array.isArray(ballots) ? ballots : [],
        quoteBallots: Array.isArray(quoteBallots) ? quoteBallots : [],
        charactersById,
        scenariosById,
        quoteMetaById
      });
      return jsonOk({ year, ...rankings });
    }

        // ---- Characters ----
    if (request.method === "GET" && url.pathname === "/api/characters") {
      let queryParams = [];

      const id = url.searchParams.get("id");
      const ids = url.searchParams.get("ids");
      const system = url.searchParams.get("system");
      const player = url.searchParams.get("player_id");
      const state = url.searchParams.get("state");
      const keyword = url.searchParams.get("keyword");
      const scenarioId = url.searchParams.get("scenario_id");

      if (id) queryParams.push(`id=eq.${encodeURIComponent(id)}`);
      if (!id && ids) {
        const encodedIds = ids.split(",").map(value => value.trim()).filter(Boolean).map(encodeURIComponent);
        if (encodedIds.length > 0) queryParams.push(`id=in.(${encodedIds.join(",")})`);
      }

      if (scenarioId) {
        const charIds = await prefetchCharacterIdsByScenario(env, scenarioId);

        if (Array.isArray(charIds)) {
          // 該当するキャラクターが一人もいない場合は、空っぽの配列を返して終了
          if (charIds.length === 0) {
             return new Response(JSON.stringify([]), { status: 200, headers: jsonHeaders });
          }
          // IN句を使って、見つかったキャラクターIDに絞り込む
          queryParams.push(`id=in.(${charIds.map(encodeURIComponent).join(',')})`);
        }
      }

      if (system) queryParams.push(`system=eq.${encodeURIComponent(system)}`);
      if (player) queryParams.push(`player_id=eq.${encodeURIComponent(player)}`);
      if (state) queryParams.push(`state=eq.${encodeURIComponent(state)}`);

      if (keyword) {
        const kw = encodeURIComponent(`*${keyword}*`);
        queryParams.push(`or=(name.ilike.${kw},job.ilike.${kw})`); // キーワードからはplayerを外す(選択式になったため)
      }

      queryParams.push(id ? "select=*,players(player_name)" : `select=${CHARACTER_LIST_SELECT}`);
      queryParams.push("order=id.desc");

      const apiUrl = `/rest/v1/${SUPABASE_TABLES.characters}?${queryParams.join("&")}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    // ---- Schedule & Players ----
    // プロフィールはプレイヤー本体と別管理のため、画面側が結合できる取得経路を公開する。
    if (request.method === "GET" && url.pathname === "/api/player_profiles") {
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.playerProfiles}${url.search || "?select=*"}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    // プレイヤー一覧の取得
    if (request.method === "GET" && url.pathname === "/api/players") {
      // 明示selectがない一覧呼び出しは名簿表示に必要な列だけ返す。
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.players}${url.search || `?select=${PLAYER_LIST_SELECT}`}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/player_detail_summary") {
      const playerId = url.searchParams.get("player_id");
      if (!playerId) {
        return jsonErr("player_id required", 400);
      }
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.playerDetailSummary}?select=${PLAYER_DETAIL_SUMMARY_SELECT}&player_id=eq.${encodeURIComponent(playerId)}`;
      const { res, text } = await sbFetch(env, request, apiUrl);
      return proxyJson(res, text);
    }

    // プレイヤーの予定を取得（?select=...&player_id=... はSEARCH_PASSTHROUGH_GET_ROUTESでそのまま中継）

    // 複数プレイヤーの予定を照合 (AND計算)
    if (request.method === "GET" && url.pathname === "/api/schedule_match") {
      const playerIdsStr = url.searchParams.get("player_ids");
      const startDate = url.searchParams.get("start_date");
      const endDate = url.searchParams.get("end_date");

      if (!playerIdsStr) return jsonErr("player_ids required", 400);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(startDate || "")
        || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || "")
      ) {
        return jsonErr("valid start_date and end_date required", 400);
      }

      const playerIds = playerIdsStr.split(",").map(value => value.trim()).filter(Boolean);
      if (playerIds.length === 0 || playerIds.length > 100) {
        return jsonErr("player_ids must contain 1 to 100 values", 400);
      }
      const encodedIds = playerIds.map(id => encodeURIComponent(id)).join(",");

      const { res, text } = await sbFetch(env, request,`/rest/v1/${SUPABASE_TABLES.playerAvailability}?select=*,players(player_name)&player_id=in.(${encodedIds})&target_date=gte.${startDate}&target_date=lte.${endDate}`);

      if (!res.ok) return proxyJson(res, text);

      const raw = JSON.parse(text);
      const grouped = {};

      raw.forEach(r => {
        const key = `${r.target_date}_${r.time_slot}`;
        if (!grouped[key]) grouped[key] = {};
        grouped[key][r.player_id] = {
          status: r.status,
          name: r.players?.player_name || r.player_id
        };
      });

      const results = {};
      const start = new Date(`${startDate}T00:00:00Z`);
      const end = new Date(`${endDate}T00:00:00Z`);
      for (let date = start; date <= end; date = new Date(date.getTime() + 86400000)) {
        const dateString = date.toISOString().slice(0, 10);
        for (const slot of ["afternoon", "night"]) {
          const key = `${dateString}_${slot}`;
          const pList = Object.values(grouped[key] || {});
          const statuses = pList.map(p => p.status);
          const entered = statuses.filter(status => status === "ok" || status === "maybe" || status === "ng");
          const unsetCount = playerIds.length - entered.length;

          if (entered.includes("ng")) {
            results[key] = { color: "red", symbol: "×", label: "不可あり" };
          } else if (unsetCount > 0) {
            results[key] = { color: "yellow", symbol: "△", label: `未入力: ${unsetCount}人` };
          } else if (entered.includes("maybe")) {
            const maybeNames = pList.filter(p => p.status === "maybe").map(p => p.name);
            results[key] = { color: "yellow", symbol: "△", label: `△: ${maybeNames.join(", ")}`, maybe_players: maybeNames };
          } else if (entered.length === playerIds.length && entered.every(status => status === "ok")) {
            results[key] = { color: "green", symbol: "○", label: "全員空き" };
          } else {
            results[key] = { color: "red", symbol: "×", label: "不可" };
          }
        }
      }

      return new Response(JSON.stringify(results), { status: 200, headers: jsonHeaders });
    }

    // 特定日に空いている人（名簿全員 × 昼/夜）
    if (request.method === "GET" && url.pathname === "/api/schedule_free") {
      const date = url.searchParams.get("date");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) {
        return jsonErr("valid date required", 400);
      }

      const playersPath = `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name&order=player_name.asc&limit=1000`;
      const availabilityPath = `/rest/v1/${SUPABASE_TABLES.playerAvailability}?select=player_id,time_slot,status,players(player_name)&target_date=eq.${encodeURIComponent(date)}&limit=2000`;
      const [playersRes, availabilityRes] = await Promise.all([
        sbFetch(env, request, playersPath),
        sbFetch(env, request, availabilityPath)
      ]);
      if (!playersRes.res.ok) return proxyJson(playersRes.res, playersRes.text);
      if (!availabilityRes.res.ok) return proxyJson(availabilityRes.res, availabilityRes.text);

      let players;
      let rows;
      try {
        players = JSON.parse(playersRes.text);
        rows = JSON.parse(availabilityRes.text);
      } catch {
        return jsonErr("failed to parse schedule_free payload", 502);
      }
      if (!Array.isArray(players) || !Array.isArray(rows)) {
        return jsonErr("unexpected schedule_free payload", 502);
      }

      const byPlayerSlot = {};
      for (const row of rows) {
        const playerId = String(row?.player_id || "");
        const slot = row?.time_slot;
        if (!playerId || (slot !== "afternoon" && slot !== "night")) continue;
        if (!byPlayerSlot[playerId]) byPlayerSlot[playerId] = {};
        byPlayerSlot[playerId][slot] = row.status;
      }

      const sortByName = (a, b) => String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja");
      const classify = (status) => {
        if (status === "ok") return "ok";
        if (status === "maybe") return "maybe";
        if (status === "ng") return "ng";
        return "unset";
      };
      const roster = players
        .filter(player => player?.player_id)
        .map(player => ({
          player_id: String(player.player_id),
          player_name: player.player_name || String(player.player_id)
        }));

      const buildSlot = (slot) => {
        const groups = { ok: [], maybe: [], ng: [], unset: [] };
        for (const player of roster) {
          groups[classify(byPlayerSlot[player.player_id]?.[slot])].push(player);
        }
        groups.ok.sort(sortByName);
        groups.maybe.sort(sortByName);
        groups.ng.sort(sortByName);
        groups.unset.sort(sortByName);
        return groups;
      };

      const afternoon = buildSlot("afternoon");
      const night = buildSlot("night");
      const nightOkIds = new Set(night.ok.map(player => player.player_id));
      return jsonOk({
        date,
        afternoon,
        night,
        both_ok: afternoon.ok.filter(player => nightOkIds.has(player.player_id))
      });
    }

    // 表示月の入力状況（未入力／入力済／入力完了）
    if (request.method === "GET" && url.pathname === "/api/schedule_input_status") {
      const startDate = url.searchParams.get("start_date");
      const endDate = url.searchParams.get("end_date");
      const playerIdsStr = url.searchParams.get("player_ids");
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(startDate || "")
        || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || "")
      ) {
        return jsonErr("valid start_date and end_date required", 400);
      }
      if (startDate > endDate) {
        return jsonErr("start_date must be on or before end_date", 400);
      }

      let filterIds = null;
      if (playerIdsStr != null && String(playerIdsStr).trim() !== "") {
        filterIds = playerIdsStr.split(",").map(value => value.trim()).filter(Boolean);
        if (filterIds.length === 0 || filterIds.length > 100) {
          return jsonErr("player_ids must contain 1 to 100 values", 400);
        }
      }

      const startParts = startDate.split("-").map(Number);
      const endParts = endDate.split("-").map(Number);
      if (startParts[0] !== endParts[0] || startParts[1] !== endParts[1]) {
        return jsonErr("start_date and end_date must be in the same month", 400);
      }

      const year = startParts[0];
      const monthIndex = startParts[1] - 1;
      const lastDay = new Date(year, monthIndex + 1, 0).getDate();
      if (startParts[2] !== 1 || endParts[2] !== lastDay) {
        return jsonErr("start_date and end_date must cover the whole month", 400);
      }

      const dates = [];
      for (let day = 1; day <= lastDay; day++) {
        dates.push(`${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
      }

      const playersPath = `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name&order=player_name.asc&limit=1000`;
      const availabilityPath = `/rest/v1/${SUPABASE_TABLES.playerAvailability}?select=player_id,target_date,time_slot,status&target_date=gte.${encodeURIComponent(startDate)}&target_date=lte.${encodeURIComponent(endDate)}&limit=5000`;
      const [playersRes, availabilityRes] = await Promise.all([
        sbFetch(env, request, playersPath),
        sbFetch(env, request, availabilityPath)
      ]);
      if (!playersRes.res.ok) return proxyJson(playersRes.res, playersRes.text);
      if (!availabilityRes.res.ok) return proxyJson(availabilityRes.res, availabilityRes.text);

      let players;
      let rows;
      try {
        players = JSON.parse(playersRes.text);
        rows = JSON.parse(availabilityRes.text);
      } catch {
        return jsonErr("failed to parse schedule_input_status payload", 502);
      }
      if (!Array.isArray(players) || !Array.isArray(rows)) {
        return jsonErr("unexpected schedule_input_status payload", 502);
      }

      const filterSet = filterIds ? new Set(filterIds.map(String)) : null;
      const roster = players
        .filter(player => player?.player_id)
        .map(player => ({
          player_id: String(player.player_id),
          player_name: player.player_name || String(player.player_id)
        }))
        .filter(player => !filterSet || filterSet.has(player.player_id));

      const entered = (status) => status === "ok" || status === "maybe" || status === "ng";
      const byPlayerDate = {};
      for (const row of rows) {
        const playerId = String(row?.player_id || "");
        const date = String(row?.target_date || "");
        const slot = row?.time_slot;
        if (!playerId || !date || (slot !== "afternoon" && slot !== "night")) continue;
        if (filterSet && !filterSet.has(playerId)) continue;
        if (!byPlayerDate[playerId]) byPlayerDate[playerId] = {};
        if (!byPlayerDate[playerId][date]) byPlayerDate[playerId][date] = {};
        byPlayerDate[playerId][date][slot] = row.status;
      }

      const rank = { unset: 0, partial: 1, complete: 2 };
      const classified = roster.map(player => {
        let anyEntered = false;
        let hasEmptyDay = false;
        const days = byPlayerDate[player.player_id] || {};
        for (const date of dates) {
          const slots = days[date] || {};
          const dayEntered = entered(slots.afternoon) || entered(slots.night);
          if (dayEntered) anyEntered = true;
          else hasEmptyDay = true;
        }
        let status = "unset";
        if (anyEntered && hasEmptyDay) status = "partial";
        else if (anyEntered) status = "complete";
        return { ...player, status };
      });
      classified.sort((a, b) => {
        const byStatus = rank[a.status] - rank[b.status];
        if (byStatus) return byStatus;
        return String(a.player_name || "").localeCompare(String(b.player_name || ""), "ja");
      });
      const counts = { unset: 0, partial: 0, complete: 0 };
      classified.forEach(player => {
        counts[player.status] += 1;
      });

      return jsonOk({
        start_date: startDate,
        end_date: endDate,
        day_count: dates.length,
        players: classified,
        counts
      });
    }

        // ---- Scenarios  ----
    // シナリオ一覧の取得
    // 気になる: 件数（公開）とログイン中本人の状態
    if (request.method === "GET" && url.pathname === "/api/scenario_interests") {
      const scenarioId = url.searchParams.get("scenario_id");
      if (!scenarioId) {
        return jsonErr("scenario_id required", 400);
      }
      const count = await countScenarioInterests(env, scenarioId);
      let interested = false;
      const callerPlayerId = await resolveCallerPlayerId(request, env);
      if (callerPlayerId) {
        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.scenarioInterests}?select=player_id&scenario_id=eq.${encodeURIComponent(scenarioId)}&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`
        );
        if (res.ok) {
          const rows = JSON.parse(text);
          interested = Array.isArray(rows) && rows.length > 0;
        }
      }
      return jsonOk({ scenario_id: scenarioId, interested, count });
    }

    if (request.method === "GET" && url.pathname === "/api/scenarios") {
      let queryParams = [];

      const id = url.searchParams.get("id");
      const ids = url.searchParams.get("ids");
      const system = url.searchParams.get("system");
      const author = url.searchParams.get("author");
      const keyword = url.searchParams.get("keyword");

      if (id) queryParams.push(`id=eq.${encodeURIComponent(id)}`);
      if (!id && ids) {
        const encodedIds = ids.split(",").map(value => value.trim()).filter(Boolean).map(encodeURIComponent);
        if (encodedIds.length > 0) queryParams.push(`id=in.(${encodedIds.join(",")})`);
      }
      if (system) queryParams.push(`system=eq.${encodeURIComponent(system)}`);
      if (author) queryParams.push(`author=eq.${encodeURIComponent(author)}`);

      if (keyword) {
        const kw = encodeURIComponent(`*${keyword}*`);
        queryParams.push(`or=(title.ilike.${kw},author.ilike.${kw})`);
      }

      queryParams.push(id ? `select=${SCENARIO_DETAIL_SELECT}` : `select=${SCENARIO_LIST_SELECT}`);
      queryParams.push("order=updated_at.desc");

      const apiUrl = `/rest/v1/${SUPABASE_TABLES.scenarios}?${queryParams.join("&")}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      if (!res.ok) return proxyJson(res, text);
      try {
        const parsed = JSON.parse(text);
        const sanitized = ScenarioClassification.sanitizeScenarioClassificationResponse(parsed);
        return new Response(JSON.stringify(sanitized), { status: res.status, headers: jsonHeaders });
      } catch {
        return proxyJson(res, text);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/scenario_summary") {
      const query = appendSafeViewQuery(
        url,
        ["id", "system", "author"],
        ["updated_at", "title", "run_count"],
        "updated_at.desc",
        SCENARIO_SUMMARY_SELECT
      );
      const { res, text } = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.scenarioSummary}?${query}`);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/character_scenarios") {
      const scenarioId = url.searchParams.get("scenario_id");
      const charId = url.searchParams.get("character_id");

      // キャラクター詳細でもシナリオ詳細でも使えるように select=* にする
      let apiUrl = `/rest/v1/${SUPABASE_TABLES.characterScenarios}?select=*`;

      if (scenarioId) {
        apiUrl += `&scenario_id=eq.${encodeURIComponent(scenarioId)}`;
      }

      if (charId) {
        // character_id=eq.xxx の形式に対応
        const cleanCharId = charId.replace("eq.", "");
        apiUrl += `&character_id=eq.${encodeURIComponent(cleanCharId)}`;
      }

      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    // ---- Runs & Sessions (既存保持) ----
    if (request.method === "GET" && url.pathname === "/api/runs") {
      let queryParams = [];

      const id = url.searchParams.get("id");
      // 表示名の変更に左右されない新形式gm_idで検索し、保存契約と揃える。
      const gmId = url.searchParams.get("gm_id");
      const scenarioId = url.searchParams.get("scenario_id");
      const status = url.searchParams.get("status");
      const keyword = url.searchParams.get("keyword");
      const participantId = url.searchParams.get("participant_id");
      const characterId = url.searchParams.get("character_id");

      if (id) queryParams.push(`id=eq.${encodeURIComponent(id)}`);
      if (gmId) queryParams.push(`gm_id=eq.${encodeURIComponent(gmId)}`);
      if (scenarioId) queryParams.push(`scenario_id=eq.${encodeURIComponent(scenarioId)}`);
      if (status) queryParams.push(`status=eq.${encodeURIComponent(status)}`);

      // 参加者・参加キャラは junction から run_id を引く（配列 contains は使わない）。
      if (participantId) {
        const value = encodeURIComponent(participantId);
        const memberRunIds = await fetchRunIdsByPlayer(env, request, participantId);
        if (memberRunIds.length > 0) {
          const encodedMemberIds = memberRunIds.map(encodeURIComponent).join(",");
          queryParams.push(`or=(gm_id.eq.${value},id.in.(${encodedMemberIds}))`);
        } else {
          // junction に無い場合は GM のみ（配列フォールバックなし）
          queryParams.push(`gm_id.eq.${value}`);
        }
      }
      if (characterId) {
        const characterRunIds = await fetchRunIdsByCharacter(env, request, characterId);
        if (characterRunIds.length === 0) {
          return new Response(JSON.stringify([]), { status: 200, headers: jsonHeaders });
        }
        queryParams.push(`id=in.(${characterRunIds.map(encodeURIComponent).join(",")})`);
      }

      if (keyword) {
        const kw = encodeURIComponent(`*${keyword}*`);
        queryParams.push(`title.ilike.${kw}`);
      }

      queryParams.push(id ? `select=${RUN_LIST_SELECT},user_id` : `select=${RUN_LIST_SELECT}`);
      queryParams.push("order=updated_at.desc");

      const apiUrl = `/rest/v1/${SUPABASE_TABLES.runs}?${queryParams.join("&")}`;

      const { res, text } = await sbFetch(env, request, apiUrl);

      if (!res.ok) return proxyJson(res, text);

      let runs = JSON.parse(text);
      runs = await hydrateRunsMembershipFromJunctions(env, request, runs);

      if (Array.isArray(runs) && runs.length > 0) {
        try {
          const requiredPlayerIds = [...new Set(runs.flatMap(run => [
            run.gm_id,
            ...(Array.isArray(run.player_ids) ? run.player_ids : [])
          ]).filter(Boolean).map(String))];
          let players = [];
          if (requiredPlayerIds.length > 0) {
            const ids = encodeURIComponent(`(${requiredPlayerIds.join(",")})`);
            const { res: playersRes, text: playersText } = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name&player_id=in.${ids}`);
            if (playersRes.ok) {
              players = JSON.parse(playersText);
            } else {
              const fallback = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name`);
              players = fallback.res.ok ? JSON.parse(fallback.text) : [];
            }
          }

          if (Array.isArray(players)) {
            const playerMap = new Map(players.map(p => [p.player_id, p.player_name]));

            runs.forEach(run => {
              run.gm_name = playerMap.get(run.gm_id) || "未設定";
              run.player_names = Array.isArray(run.player_ids)
                ? run.player_ids.map(pid => playerMap.get(pid) || pid)
                : [];
            });
          }
        } catch (err) {
          console.error("プレイヤー名結合エラー:", err);
        }
      }

      return new Response(JSON.stringify(runs), { status: 200, headers: jsonHeaders });
    }

    // ---- Recruit ----
    // 募集一覧の取得
    if (request.method === "GET" && url.pathname === "/api/recruitments") {
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.recruitments}${url.search || "?select=*"}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/recruitment_list") {
      const query = appendSafeViewQuery(
        url,
        ["id", "status", "owner_player_id", "scenario_id", "owner_role"],
        ["created_at", "status", "applicant_count"],
        "created_at.desc",
        RECRUITMENT_LIST_SELECT
      );
      const { res, text } = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.recruitmentList}?${query}`);
      return proxyJson(res, text);
    }

        // 応募者一覧の取得
    if (request.method === "GET" && url.pathname === "/api/recruitment_applicants") {
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}${url.search || "?select=*"}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/sessions/detail") {
      const id = url.searchParams.get("id");
      const runId = url.searchParams.get("run_id");
      const runIds = url.searchParams.get("run_ids");
      // 詳細画面はnotes・配信URL等を含む既存の全列契約を維持する。
      const filters = ["select=*"];
      if (id) filters.push(`id=eq.${encodeURIComponent(id)}`);
      if (runId) filters.push(`run_id=eq.${encodeURIComponent(runId)}`);
      if (!runId && runIds) {
        const encodedIds = runIds.split(",").map(value => value.trim()).filter(Boolean).map(encodeURIComponent);
        if (encodedIds.length > 0) filters.push(`run_id=in.(${encodedIds.join(",")})`);
      }
      if (!id && !runId && !runIds) {
        return jsonErr("id, run_id or run_ids required", 400);
      }
      const { res, text } = await sbFetch(env, request,`/rest/v1/${SUPABASE_TABLES.sessions}?${filters.join("&")}`);
      return proxyJson(res, text);
    }

        // ---- Master Data & Helpers (既存保持) ----
    if (request.method === "GET" && url.pathname === "/api/system_attributes") {
      const system = url.searchParams.get("system");
      const query = system ? `?system=eq.${encodeURIComponent(system)}&order=sort_order.asc` : "?order=sort_order.asc";
      const { res, text } = await sbFetch(env, request,`/rest/v1/${SUPABASE_TABLES.systemAttributes}${query}`);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/system_skill_bases") {
      const system = url.searchParams.get("system");
      const query = system ? `?system=eq.${encodeURIComponent(system)}&order=sort_order.asc` : "?order=sort_order.asc";
      const { res, text } = await sbFetch(env, request,`/rest/v1/${SUPABASE_TABLES.systemSkillBases}${query}`);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/character_skill_list") {
      const charId = url.searchParams.get("character_id");
      const { res, text } = await sbFetch(env, request,`/rest/v1/${SUPABASE_TABLES.characterSkillList}?character_id=eq.${charId}`);
      return proxyJson(res, text);
    }

    if (request.method === "GET" && url.pathname === "/api/character_attributes") {
      const charId = url.searchParams.get("character_id");
      if (!charId) {
        return jsonErr("character_id required", 400);
      }
      const { res, text } = await sbFetch(
        env,
        request,
        `/rest/v1/${SUPABASE_TABLES.characterAttributes}?character_id=eq.${encodeURIComponent(charId)}`
      );
      return proxyJson(res, text);
    }

    // 汎用ステータス／パラメータ（Issue #6）。kind+sort_order 順で返す。
    if (request.method === "GET" && url.pathname === "/api/character_status_params") {
      const charId = url.searchParams.get("character_id");
      if (!charId) {
        return jsonErr("character_id required", 400);
      }
      const { res, text } = await sbFetch(
        env,
        request,
        `/rest/v1/${SUPABASE_TABLES.characterStatusParams}?character_id=eq.${encodeURIComponent(charId)}&order=kind.asc,sort_order.asc`
      );
      return proxyJson(res, text);
    }

    // ---- Posts (なりきりチャット) ----
    if (request.method === "GET" && url.pathname === "/api/posts") {
      // 最新の50件を取得
      const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1), 100);
      const apiUrl = `/rest/v1/${SUPABASE_TABLES.posts}?select=*&order=created_at.desc&limit=${limit}`;
      const { res, text } = await sbFetch(env, request,apiUrl);
      return proxyJson(res, text);
    }

    // ---- セッションルーム（Issue #7 / #19）読取 ----
    // 資料タブ用。チャットのページングとは別で、本文は含めない（Issue #56）。
    if (request.method === "GET" && url.pathname === "/api/session-rooms/documents") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      const roomId = url.searchParams.get("room_id");
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const listed = await SessionRoomApi.listRoomDocuments(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId
      });
      if (listed.error) return sessionRoomError(listed.error);
      return jsonOk(Array.isArray(listed.documents) ? listed.documents : []);
    }

    if (request.method === "GET" && url.pathname === "/api/session-rooms") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      const runId = url.searchParams.get("run_id");
      const roomId = url.searchParams.get("id") || url.searchParams.get("room_id");
      const messageLimit = Number(url.searchParams.get("limit") || 200);
      if (!runId && !roomId) return jsonErr("run_id or id required", 400);

      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        runId,
        roomId,
        capability: "read_room"
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!gate.room) {
        return jsonErr("Room not found", 404, {
          detail: "POST /api/session-rooms/ensure で作成してください"
        });
      }

      const snap = await SessionRoomApi.buildRoomSnapshot(sbServiceFetch, env, tables, {
        room: gate.room,
        run: gate.run,
        playerId: linked.playerId,
        memberIds: gate.memberIds,
        includeMessages: true,
        messageLimit,
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (snap.error) return sessionRoomError(snap.error);
      return jsonOk(snap.snapshot);
    }

    if (request.method === "GET" && url.pathname === "/api/session-scenes") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      const roomId = url.searchParams.get("room_id");
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "read_room"
      });
      if (gate.error) return sessionRoomError(gate.error);
      const scenesResult = await SessionRoomApi.fetchScenes(sbServiceFetch, env, tables, gate.room.id);
      if (scenesResult.error) return sessionRoomError(scenesResult.error);
      return jsonOk({
        room_id: gate.room.id,
        role: gate.role,
        is_gm: gate.isGm,
        current_scene_id: gate.room.current_scene_id,
        scenes: SessionRoom.presentScenesWithImageUrl(
          SessionRoom.filterScenesForViewer(
            scenesResult.scenes,
            gate.room.current_scene_id,
            gate.isGm
          ),
          resolveR2PublicUrl(env)
        )
      });
    }

    if (request.method === "GET" && url.pathname === "/api/session-messages") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      const roomId = url.searchParams.get("room_id");
      if (!roomId) return jsonErr("room_id required", 400);
      const messageId = String(url.searchParams.get("message_id") || "").trim();
      const afterSeq = Number(url.searchParams.get("after_seq") || 0);
      const beforeSeqParam = url.searchParams.get("before_seq");
      const beforeSeq = beforeSeqParam != null && beforeSeqParam !== ""
        ? Number(beforeSeqParam)
        : null;
      const latestParsed = SessionRoom.parseLatestQueryParam(url.searchParams.get("latest"));
      const limit = Number(url.searchParams.get("limit") || 200);
      const includeSystemFlag = ["1", "true", "yes"].includes(
        String(url.searchParams.get("include_system") || "").toLowerCase()
      );
      const kindsParsed = SessionRoom.parseMessageKindsFilter(url.searchParams.get("kinds"));
      if (kindsParsed.error) return jsonErr(kindsParsed.error, 400);
      if (afterSeq > 0 && beforeSeq != null && Number.isFinite(beforeSeq) && beforeSeq > 0) {
        return jsonErr("after_seq and before_seq are mutually exclusive", 400);
      }
      if (afterSeq > 0 && latestParsed === true) {
        return jsonErr("after_seq and latest are mutually exclusive", 400);
      }
      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "read_room"
      });
      if (gate.error) return sessionRoomError(gate.error);
      const includeSystem = SessionRoom.shouldIncludeSystemMessages(gate.room, includeSystemFlag);
      if (includeSystemFlag && !includeSystem) {
        return jsonErr("include_system only allowed when room is closed", 400);
      }
      const kinds = kindsParsed.kinds;
      if (kinds && kinds.includes("system") && !includeSystem) {
        return jsonErr("kinds includes system but include_system is not allowed", 400);
      }
      // 初期表示・遡及は latest / before_seq。前方追従は after_seq（Issue #9 §6.5）
      // latest=0 は先頭から昇順（Issue #11 ログ閲覧）
      const hasBefore = beforeSeq != null && Number.isFinite(beforeSeq) && beforeSeq > 0;
      const latest = messageId
        ? false
        : (latestParsed === false
          ? false
          : (latestParsed === true || (afterSeq <= 0 && !hasBefore)));
      const messagesResult = await SessionRoomApi.fetchMessages(sbServiceFetch, env, tables, gate.room.id, {
        afterSeq: messageId ? 0 : afterSeq,
        beforeSeq: messageId ? null : beforeSeq,
        latest,
        limit: messageId ? 1 : limit,
        includeSystem,
        kinds,
        messageId: messageId || null
      });
      if (messagesResult.error) return sessionRoomError(messagesResult.error);
      // 秘匿は GM 限定ではなく、GM・振った本人・開示先にマージする。Realtime は secrets を配信しない。
      // secret_chat の本文列は、その行があるときだけ読む。無い部屋は secret_dice と同じ select。
      const loadedSecrets = await SessionRoomApi.loadSecretsForMessages(
        sbServiceFetch,
        env,
        tables,
        messagesResult.messages
      );
      if (loadedSecrets.error) return sessionRoomError(loadedSecrets.error);
      const secrets = loadedSecrets.secrets;
      const documentIds = messagesResult.messages
        .filter((row) => String(row.kind) === "document")
        .map((row) => row.id);
      const titles = await SessionRoomApi.fetchDocumentTitles(
        sbServiceFetch,
        env,
        tables,
        documentIds
      );
      const viewer = { isGm: gate.isGm, playerId: linked.playerId };
      const messages = SessionRoom.presentMessagesForViewer(
        messagesResult.messages,
        secrets,
        viewer,
        titles
      );
      const leaks = SessionRoom.findSecretLeaksForViewer(messages, secrets, viewer);
      if (leaks.length) return jsonErr("Secret leak prevented", 500, { detail: leaks.join(",") });
      return jsonOk({
        room_id: gate.room.id,
        role: gate.role,
        is_gm: gate.isGm,
        include_system: includeSystem,
        kinds: kinds || null,
        messages
      });
    }

    if (request.method === "GET" && url.pathname === "/api/session-message-documents") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      const messageId = url.searchParams.get("message_id");
      if (!messageId) return jsonErr("message_id required", 400);
      const tables = sessionRoomTables();
      const docResult = await SessionRoomApi.fetchDocumentByMessageId(
        sbServiceFetch,
        env,
        tables,
        messageId
      );
      if (docResult.error) return sessionRoomError(docResult.error);
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId: docResult.document.room_id,
        capability: "read_document"
      });
      if (gate.error) return sessionRoomError(gate.error);
      return jsonOk({
        message_id: docResult.document.message_id,
        room_id: docResult.document.room_id,
        title: docResult.document.title,
        body: docResult.document.body
      });
    }

}

async function discordBotJson(token, path, options = {}) {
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

function discordGuildConfigError(env) {
  if (!env?.DISCORD_BOT_TOKEN) return "Discord Bot の設定が未完了です";
  if (!/^\d{5,30}$/.test(String(env.DISCORD_GUILD_ID || "").trim())) {
    return "DiscordのサーバーIDが未設定です";
  }
  return "";
}

async function fetchPlayerDiscordIds(env, playerIds) {
  const ids = [...new Set((playerIds || []).map(id => String(id).trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const encoded = ids.map(encodeURIComponent).join(",");
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,discord_id&player_id=in.(${encoded})`
  );
  if (!res.ok) return [];
  const rows = JSON.parse(text);
  return (Array.isArray(rows) ? rows : [])
    .map(row => String(row?.discord_id || "").trim())
    .filter(id => /^\d{5,30}$/.test(id));
}

async function fetchScenarioTitle(env, scenarioId) {
  const id = String(scenarioId || "").trim();
  if (!id) return "";
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.scenarios}?select=title&id=eq.${encodeURIComponent(id)}&limit=1`
  );
  if (!res.ok) return "";
  const rows = JSON.parse(text);
  return Array.isArray(rows) ? String(rows[0]?.title || "").trim() : "";
}

async function loadDiscordChannelActors(env, memberPlayerIds) {
  const configError = discordGuildConfigError(env);
  if (configError) return { ok: false, error: configError };
  const token = env.DISCORD_BOT_TOKEN;
  const guildId = String(env.DISCORD_GUILD_ID).trim();
  const bot = await discordBotJson(token, "/users/@me");
  const discordIds = await fetchPlayerDiscordIds(env, memberPlayerIds);
  return { ok: true, token, guildId, botUserId: bot?.id, discordIds };
}

async function saveRunDiscordChannelId(env, runId, channelId) {
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.runs}?id=eq.${encodeURIComponent(runId)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: { discord_channel_id: channelId }
    }
  );
  if (!res.ok) {
    console.error("discord_channel_id save failed:", text);
    return false;
  }
  return true;
}

async function provisionRunDiscordChannel(env, run, memberPlayerIds) {
  const scenarioTitle = await fetchScenarioTitle(env, run?.scenario_id);
  const categoryName = clipDiscordName(scenarioTitle, "");
  if (!categoryName) {
    return { ok: false, error: "シナリオが無いためチャンネルを作りません" };
  }
  let createdChannelId = "";
  try {
    const actors = await loadDiscordChannelActors(env, memberPlayerIds);
    if (!actors.ok) return actors;
    const channels = await discordBotJson(actors.token, `/guilds/${actors.guildId}/channels`);
    let category = findScenarioCategory(channels, categoryName);
    if (!category?.id) {
      category = await discordBotJson(actors.token, `/guilds/${actors.guildId}/channels`, {
        method: "POST",
        body: JSON.stringify({ name: categoryName, type: 4 })
      });
    }
    const channel = await discordBotJson(actors.token, `/guilds/${actors.guildId}/channels`, {
      method: "POST",
      body: JSON.stringify({
        name: clipDiscordName(run?.title, "卓"),
        type: 0,
        parent_id: category.id,
        permission_overwrites: buildMemberOverwrites({
          guildId: actors.guildId,
          botUserId: actors.botUserId,
          memberDiscordIds: actors.discordIds,
          readonly: false
        })
      })
    });
    createdChannelId = channel?.id ? String(channel.id) : "";
    if (!createdChannelId) return { ok: false, error: "Discordチャンネルの作成に失敗しました" };
    const saved = await saveRunDiscordChannelId(env, run.id, createdChannelId);
    if (!saved) {
      await discordBotJson(actors.token, `/channels/${createdChannelId}`, { method: "DELETE" }).catch(() => {});
      return { ok: false, error: "チャンネルは作りましたが、卓への保存に失敗しました" };
    }
    return { ok: true, discord_channel_id: createdChannelId };
  } catch (err) {
    console.error("Discord channel create failed:", err);
    return { ok: false, error: err.message || "Discordチャンネルの作成に失敗しました" };
  }
}

async function syncRunDiscordChannelMembers(env, channelId, memberPlayerIds) {
  try {
    const actors = await loadDiscordChannelActors(env, memberPlayerIds);
    if (!actors.ok) return actors;
    await discordBotJson(actors.token, `/channels/${encodeURIComponent(channelId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        permission_overwrites: buildMemberOverwrites({
          guildId: actors.guildId,
          botUserId: actors.botUserId,
          memberDiscordIds: actors.discordIds,
          readonly: false
        })
      })
    });
    return { ok: true };
  } catch (err) {
    console.error("Discord channel member sync failed:", err);
    return { ok: false, error: err.message || "参加者のチャンネル権限を更新できませんでした" };
  }
}

async function applyRunDiscordChannelAction(env, channelId, memberPlayerIds, action) {
  try {
    const actors = await loadDiscordChannelActors(env, memberPlayerIds);
    if (!actors.ok) return actors;
    if (action === "delete") {
      const response = await fetch(`${DISCORD_API_BASE_URL}/channels/${encodeURIComponent(channelId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bot ${actors.token}` }
      });
      if (!response.ok && response.status !== 404) {
        const text = await response.text();
        return { ok: false, error: text.slice(0, 200) || "チャンネルを削除できませんでした" };
      }
      return { ok: true, discord_channel_id: null };
    }
    await discordBotJson(actors.token, `/channels/${encodeURIComponent(channelId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        permission_overwrites: buildMemberOverwrites({
          guildId: actors.guildId,
          botUserId: actors.botUserId,
          memberDiscordIds: actors.discordIds,
          readonly: true
        })
      })
    });
    return { ok: true, discord_channel_id: channelId };
  } catch (err) {
    console.error("Discord channel action failed:", err);
    return { ok: false, error: err.message || "チャンネルを更新できませんでした" };
  }
}

async function requireEditableRun(request, env, runId) {
  const id = String(runId || "").trim();
  if (!id) return { response: jsonErr("run_id required", 400) };
  const user = await getAuthenticatedUser(request, env);
  if (!user?.id) return { response: jsonErr("Unauthorized", 401) };
  const callerPlayerId = await resolveCallerPlayerId(request, env);
  const { res, text } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.runs}?select=id,title,scenario_id,gm_id,user_id,discord_channel_id&id=eq.${encodeURIComponent(id)}&limit=1`
  );
  if (!res.ok) return { response: jsonErr("Run lookup failed", res.status, { detail: text }) };
  const rows = JSON.parse(text);
  const run = Array.isArray(rows) ? rows[0] : null;
  if (!run?.id) return { response: jsonErr("Run not found", 404) };
  const playersByRun = await fetchPlayerIdsByRunIds(env, [run.id]);
  const memberIds = resolveRunPlayerIds(run, playersByRun);
  const canEdit = (run.user_id && String(run.user_id) === String(user.id))
    || (callerPlayerId && (
      String(run.gm_id || "") === callerPlayerId
      || memberIds.includes(callerPlayerId)
      || !run.user_id
    ));
  if (!canEdit) {
    return { response: jsonErr("Forbidden", 403, { detail: "卓の所有者・GM・参加プレイヤーのみ更新できます" }) };
  }
  return { run, memberIds, user };
}

async function handlePost(request, env, ctx, url) {
  try {
    // ログイン本人が名簿の自分の行へ Discord / Auth を自己連携する
    if (url.pathname === "/api/me/link") {
      const user = await getAuthenticatedUser(request, env);
      if (!user?.id) {
        return jsonErr("Unauthorized", 401);
      }
      const authUserId = String(user.id);

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const playerId = String(body?.player_id || "").trim();
      const providerToken = String(body?.provider_token || "").trim();
      if (!playerId) {
        return jsonErr("player_id required", 400);
      }

      const discordId = await resolveDiscordIdForRequest(request, env, user, providerToken || null);
      if (!discordId) {
        return new Response(JSON.stringify({
          error: "Discord ID を取得できません。一度ログアウトしてから Discord で再ログインしてください。"
        }), { status: 400, headers: jsonHeaders });
      }

      const alreadyLinked = await resolveCallerPlayerId(request, env);
      if (alreadyLinked && alreadyLinked !== playerId) {
        return new Response(JSON.stringify({
          error: "すでに別のプレイヤーへ連携済みです",
          player_id: alreadyLinked
        }), { status: 409, headers: jsonHeaders });
      }
      if (alreadyLinked === playerId) {
        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,user_id,discord_id&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
        );
        const rows = res.ok ? JSON.parse(text) : [];
        return new Response(JSON.stringify({
          linked: true,
          player: Array.isArray(rows) ? rows[0] || null : null
        }), { status: 200, headers: jsonHeaders });
      }

      const { res: targetRes, text: targetText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_id,player_name,user_id,discord_id&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
      );
      if (!targetRes.ok) {
        return proxyJson(targetRes, targetText);
      }
      const targetRows = JSON.parse(targetText);
      const target = Array.isArray(targetRows) ? targetRows[0] : null;
      if (!target) {
        return jsonErr("プレイヤーが見つかりません", 404);
      }

      const targetUserId = target.user_id ? String(target.user_id) : "";
      const targetDiscordId = target.discord_id ? String(target.discord_id).trim() : "";
      if (targetUserId && targetUserId !== authUserId) {
        return jsonErr("このプレイヤーは別アカウントに連携済みです", 403);
      }
      if (targetDiscordId && targetDiscordId !== discordId) {
        return jsonErr("このプレイヤーは別の Discord に紐づいています", 403);
      }

      const { res: discordConflictRes, text: discordConflictText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_id&discord_id=eq.${encodeURIComponent(discordId)}&limit=1`
      );
      const discordConflictRows = discordConflictRes.ok ? JSON.parse(discordConflictText) : [];
      const discordConflictId = Array.isArray(discordConflictRows) && discordConflictRows[0]?.player_id
        ? String(discordConflictRows[0].player_id)
        : null;
      if (discordConflictId && discordConflictId !== playerId) {
        return new Response(JSON.stringify({
          error: "この Discord は別のプレイヤーに既に登録されています",
          player_id: discordConflictId
        }), { status: 409, headers: jsonHeaders });
      }

      const { res: patchRes, text: patchText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?player_id=eq.${encodeURIComponent(playerId)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: { user_id: authUserId, discord_id: discordId }
        }
      );
      if (!patchRes.ok) {
        return new Response(patchText || JSON.stringify({ error: "連携に失敗しました" }), {
          status: patchRes.status,
          headers: jsonHeaders
        });
      }
      const patched = JSON.parse(patchText);
      const player = Array.isArray(patched) ? patched[0] : patched;
      return new Response(JSON.stringify({ linked: true, player }), { status: 200, headers: jsonHeaders });
    }

    // ---- セッションルーム（Issue #7 / #19）書込 ----
    if (url.pathname === "/api/session-rooms/ensure") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const runId = String(body?.run_id || "").trim();
      if (!runId) return jsonErr("run_id required", 400);
      const result = await SessionRoomApi.openOrGetRoom(sbServiceFetch, env, sessionRoomTables(), {
        playerId: linked.playerId,
        runId,
        messageLimit: Number(body?.limit || 200),
        userId: linked.user?.id || null,
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (result.error) return sessionRoomError(result.error);
      return jsonOk({ created: Boolean(result.created), ...result.snapshot }, result.created ? 201 : 200);
    }

    if (url.pathname === "/api/session-rooms/close") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "close_room"
      });
      if (gate.error) return sessionRoomError(gate.error);
      const closed = await SessionRoomApi.closeRoom(sbServiceFetch, env, tables, gate.room.id);
      if (closed.error) return sessionRoomError(closed.error);
      return jsonOk({
        room: {
          id: closed.room.id,
          run_id: closed.room.run_id,
          current_scene_id: closed.room.current_scene_id,
          status: closed.room.status
        },
        already_closed: Boolean(closed.alreadyClosed)
      });
    }

    if (url.pathname === "/api/session-rooms/switch-scene") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      const sceneId = String(body?.scene_id || "").trim();
      if (!roomId || !sceneId) return jsonErr("room_id and scene_id required", 400);
      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "switch_scene"
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
        return jsonErr("Room is read-only", 409, { detail: "終了後の部屋ではシーンを切り替えられません" });
      }
      const switched = await SessionRoomApi.switchSceneRpc(sbServiceFetch, env, tables, {
        roomId: gate.room.id,
        sceneId,
        actorPlayerId: linked.playerId
      });
      if (switched.error) {
        // RPC 未適用時フォールバック
        const scenesResult = await SessionRoomApi.fetchScenes(sbServiceFetch, env, tables, gate.room.id);
        if (scenesResult.error) return sessionRoomError(scenesResult.error);
        const scene = scenesResult.scenes.find((row) => String(row.id) === sceneId);
        if (!scene) return jsonErr("Scene not found", 404);
        const { res: upRes, text: upText } = await sbServiceFetch(
          env,
          `/rest/v1/${tables.sessionRooms}?id=eq.${encodeURIComponent(gate.room.id)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: {
              current_scene_id: scene.id,
              current_scene_image_key: scene.image_key ?? null,
              updated_at: new Date().toISOString()
            }
          }
        );
        if (!upRes.ok) return jsonErr("Scene switch failed", upRes.status, { detail: upText });
        const updatedRoom = JSON.parse(upText)?.[0] || {
          ...gate.room,
          current_scene_id: scene.id,
          current_scene_image_key: scene.image_key ?? null
        };
        const messageInsert = await SessionRoomApi.insertMessage(sbServiceFetch, env, tables, {
          room_id: gate.room.id,
          kind: "system",
          body: SessionRoom.buildSystemSceneSwitchBody(scene.name),
          sender_player_id: null,
          sender_character_id: null,
          speaker_label: null,
          dice_command: null,
          dice_result: null,
          system_scene_id: scene.id
        });
        if (messageInsert.error) return sessionRoomError(messageInsert.error);
        const audioApplied = await SessionRoomApi.applySceneAudioAfterSwitch(
          sbServiceFetch,
          env,
          tables,
          {
            room: updatedRoom,
            scene,
            eventId: crypto.randomUUID()
          }
        );
        if (audioApplied.error) return sessionRoomError(audioApplied.error);
        const roomAfterAudio = audioApplied.room || updatedRoom;
        return jsonOk({
          room: sessionSwitchRoomPayload(roomAfterAudio),
          current_scene: scene,
          message: SessionRoom.presentMessageForViewer(messageInsert.message, null, true)
        });
      }
      const result = switched.result || {};
      return jsonOk({
        room: result.room ? sessionSwitchRoomPayload(result.room) : null,
        current_scene: result.scene || null,
        message: result.message
          ? SessionRoom.presentMessageForViewer(result.message, null, true)
          : null
      });
    }

    // Issue #10: シーン画像アップロード／差し替え（汎用 /api/upload は使わない）
    if (url.pathname === "/api/session-scenes/image") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      if (!env.R2_BUCKET) {
        return jsonErr("R2_BUCKET is not bound", 500);
      }
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return jsonErr("Invalid multipart form", 400);
      }
      const roomId = String(formData.get("room_id") || "").trim();
      const sceneId = String(formData.get("scene_id") || "").trim();
      const file = formData.get("file");
      if (!roomId) return jsonErr("room_id required", 400);
      if (!sceneId) return jsonErr("scene_id required", 400);

      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "edit_scenes"
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
        return jsonErr("Room is read-only", 409);
      }

      const sceneResult = await SessionRoomApi.fetchSceneInRoom(
        sbServiceFetch,
        env,
        tables,
        gate.room.id,
        sceneId
      );
      if (sceneResult.error) return sessionRoomError(sceneResult.error);

      if (!file) {
        return jsonErr("No file uploaded", 400);
      }
      const checked = SessionRoom.validateSceneImageFile({
        name: file.name || "",
        type: file.type || "",
        size: file.size
      });
      if (!checked.ok) {
        return jsonErr(checked.error, checked.status);
      }

      const newKey = SessionRoom.buildSceneImageKey(
        gate.room.id,
        sceneResult.scene.id,
        checked.ext,
        crypto.randomUUID()
      );
      if (!newKey) return jsonErr("Failed to build image key", 500);

      const replaced = await SessionRoomApi.replaceSceneImage(sbServiceFetch, env, tables, {
        scene: sceneResult.scene,
        newKey,
        body: file.stream(),
        contentType: checked.contentType,
        r2Bucket: env.R2_BUCKET
      });
      if (replaced.error) return sessionRoomError(replaced.error);

      const imageKey = replaced.image_key;
      return jsonOk({
        scene_id: sceneResult.scene.id,
        image_key: imageKey,
        image_url: SessionRoom.sceneImageUrlFromKey(imageKey, resolveR2PublicUrl(env))
      }, 201);
    }

    // Issue #69: パネル追加（GM・open のみ。掲示画像は流用しない。汎用 /api/upload は使わない）
    if (url.pathname === "/api/session-panels") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return jsonErr("Invalid multipart form", 400);
      }
      const roomId = String(formData.get("room_id") || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const file = formData.get("file");
      const tables = sessionRoomTables();
      const created = await SessionRoomApi.createPanel(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        title: formData.get("title"),
        description: formData.get("description"),
        file: file && typeof file === "object"
          ? {
            name: file.name || "",
            type: file.type || "",
            size: file.size,
            body: typeof file.stream === "function" ? file.stream() : file
          }
          : null,
        r2Bucket: env.R2_BUCKET,
        objectId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (created.error) return sessionRoomError(created.error);
      return jsonOk({ panel: created.panel }, 201);
    }

    // Issue #54: 掲示画像の追加（GM・open のみ。汎用 /api/upload は使わない）
    if (url.pathname === "/api/session-board-images") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return jsonErr("Invalid multipart form", 400);
      }
      const roomId = String(formData.get("room_id") || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const file = formData.get("file");
      const tables = sessionRoomTables();
      const created = await SessionRoomApi.createBoardImage(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        title: formData.get("title"),
        file: file && typeof file === "object"
          ? {
            name: file.name || "",
            type: file.type || "",
            size: file.size,
            body: typeof file.stream === "function" ? file.stream() : file
          }
          : null,
        r2Bucket: env.R2_BUCKET,
        objectId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (created.error) return sessionRoomError(created.error);
      return jsonOk({ board_image: created.board_image }, 201);
    }

    // Issue #54: 掲示画像からのスポット開始、または一括終了。メッセージは作らない。
    if (url.pathname === "/api/session-rooms/spotlight") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const result = await SessionRoomApi.setSpotlight(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        boardImageId: body?.board_image_id != null ? String(body.board_image_id).trim() : null,
        clear: body?.clear === true,
        r2Bucket: env.R2_BUCKET,
        spotlightId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (result.error) return sessionRoomError(result.error);
      return jsonOk({ spotlight: result.spotlight || null });
    }

    // Issue #54: その場アップロードでスポット開始。add_to_board="1" のとき掲示にも載せる。
    if (url.pathname === "/api/session-rooms/spotlight-image") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return jsonErr("Invalid multipart form", 400);
      }
      const roomId = String(formData.get("room_id") || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const file = formData.get("file");
      const tables = sessionRoomTables();
      const result = await SessionRoomApi.startSpotlightUpload(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        title: formData.get("title"),
        addToBoard: formData.get("add_to_board"),
        file: file && typeof file === "object"
          ? {
            name: file.name || "",
            type: file.type || "",
            size: file.size,
            body: typeof file.stream === "function" ? file.stream() : file
          }
          : null,
        r2Bucket: env.R2_BUCKET,
        objectId: crypto.randomUUID(),
        spotlightId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (result.error) return sessionRoomError(result.error);
      return jsonOk({
        spotlight: result.spotlight || null,
        board_image: result.board_image || null
      }, 201);
    }

    // Issue #70: BGM / SE の追加（GM・open のみ。変換はしない）
    if (url.pathname === "/api/session-audio-tracks") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return jsonErr("Invalid multipart form", 400);
      }
      const roomId = String(formData.get("room_id") || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const file = formData.get("file");
      const tables = sessionRoomTables();
      const created = await SessionRoomApi.createAudioTrack(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        kind: formData.get("kind"),
        title: formData.get("title"),
        file: file && typeof file === "object"
          ? {
            name: file.name || "",
            type: file.type || "",
            size: file.size,
            body: typeof file.stream === "function" ? file.stream() : file
          }
          : null,
        r2Bucket: env.R2_BUCKET,
        objectId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (created.error) return sessionRoomError(created.error);
      return jsonOk({ track: created.track }, 201);
    }

    // Issue #70: BGM の再生・停止・一時停止
    if (url.pathname === "/api/session-rooms/bgm") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const result = await SessionRoomApi.setRoomBgm(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        action: body?.action,
        trackId: body?.track_id != null ? String(body.track_id).trim() : null,
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (result.error) return sessionRoomError(result.error);
      return jsonOk({ bgm: result.bgm });
    }

    // Issue #70: SE の手動発火
    if (url.pathname === "/api/session-rooms/se") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      const tables = sessionRoomTables();
      const result = await SessionRoomApi.fireRoomSe(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        trackId: body?.track_id != null ? String(body.track_id).trim() : null,
        eventId: crypto.randomUUID(),
        r2PublicUrl: resolveR2PublicUrl(env)
      });
      if (result.error) return sessionRoomError(result.error);
      return jsonOk({ se_event: result.se_event || null });
    }

    if (url.pathname === "/api/session-scenes") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      const nameCheck = SessionRoom.assertSceneName(body?.name);
      if (!roomId) return jsonErr("room_id required", 400);
      if (!nameCheck.ok) return jsonErr(nameCheck.error, 400);
      const tables = sessionRoomTables();
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "edit_scenes"
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
        return jsonErr("Room is read-only", 409);
      }
      const scenesResult = await SessionRoomApi.fetchScenes(sbServiceFetch, env, tables, gate.room.id);
      if (scenesResult.error) return sessionRoomError(scenesResult.error);
      const maxSort = scenesResult.scenes.reduce((max, row) => Math.max(max, Number(row.sort_order) || 0), -1);
      const sortOrder = body?.sort_order != null && Number.isFinite(Number(body.sort_order))
        ? Number(body.sort_order)
        : maxSort + 1;
      // image_key のアップロード口は #10（POST /api/session-scenes/image）。ここでは受け付けない。
      const now = new Date().toISOString();
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${tables.sessionScenes}`,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: [{
            room_id: gate.room.id,
            name: nameCheck.name,
            sort_order: sortOrder,
            image_key: null,
            created_by: linked.playerId,
            created_at: now,
            updated_at: now
          }]
        }
      );
      if (!res.ok) return jsonErr("Scene create failed", res.status, { detail: text });
      const scene = JSON.parse(text)?.[0] || null;
      return jsonOk({
        scene: SessionRoom.presentSceneWithImageUrl(scene, resolveR2PublicUrl(env))
      }, 201);
    }

    if (url.pathname === "/api/session-dice-rolls") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      const command = body?.command != null ? String(body.command) : "";
      if (!roomId) return jsonErr("room_id required", 400);
      if (!command) return jsonErr("command required", 400);
      const tables = sessionRoomTables();
      // secret boolean は廃止。公開範囲は visibility。PL の gm / selected も 403 にしない。
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability: "post_dice"
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
        return jsonErr("Room is read-only", 409);
      }
      const senderCharacterId = body?.sender_character_id
        ? String(body.sender_character_id)
        : null;
      const speakerLabel = body?.speaker_label != null ? String(body.speaker_label) : null;
      const posted = await SessionRoomApi.postDiceRoll(sbServiceFetch, env, tables, {
        room: gate.room,
        run: gate.run,
        role: gate.role,
        playerId: linked.playerId,
        command,
        visibility: body?.visibility,
        visibleToPlayerIds: body?.visible_to_player_ids,
        participantIds: SessionRoom.participantIdsForRun(gate.run, gate.memberIds),
        senderCharacterId,
        speakerLabel
      });
      if (posted.error) return sessionRoomError(posted.error);
      // 振った本人には公開範囲によらず結果付きで返す。他参加者は取得 API の可視ルールに従う。
      return jsonOk({ message: posted.message }, 201);
    }

    if (url.pathname === "/api/session-messages") {
      const linked = await requireLinkedPlayer(request, env);
      if (linked.response) return linked.response;
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonErr("Invalid JSON", 400);
      }
      const roomId = String(body?.room_id || "").trim();
      const kind = String(body?.kind || "chat").trim();
      if (!roomId) return jsonErr("room_id required", 400);
      if (kind !== "chat" && kind !== "document") {
        return jsonErr("Unsupported kind", 400, {
          detail: "chat / document のみ。dice は POST /api/session-dice-rolls、system は switch-scene を使ってください"
        });
      }
      const tables = sessionRoomTables();
      const capability = kind === "document" ? "post_document" : "post_chat";
      const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
        playerId: linked.playerId,
        roomId,
        capability
      });
      if (gate.error) return sessionRoomError(gate.error);
      if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
        return jsonErr("Room is read-only", 409);
      }

      // 発言者はクライアント指定を許容（M-5 取り下げ）。sender_player_id のみサーバー固定。
      const senderCharacterId = body?.sender_character_id
        ? String(body.sender_character_id)
        : null;
      const speakerLabel = body?.speaker_label != null ? String(body.speaker_label) : null;
      const nonceCheck = SessionRoom.normalizeClientNonce(body?.client_nonce);
      if (!nonceCheck.ok) return jsonErr(nonceCheck.error, 400);
      const clientNonce = nonceCheck.clientNonce;

      if (kind === "document") {
        const docCheck = SessionRoom.assertDocumentPayload(body?.title, body?.body);
        if (!docCheck.ok) return jsonErr(docCheck.error, 400);
        const posted = await SessionRoomApi.postDocumentMessage(sbServiceFetch, env, tables, {
          roomId: gate.room.id,
          senderPlayerId: linked.playerId,
          senderCharacterId,
          speakerLabel,
          title: docCheck.title,
          body: docCheck.body,
          clientNonce
        });
        if (posted.error) return sessionRoomError(posted.error);
        return jsonOk({
          message: SessionRoom.presentMessageForViewer(
            posted.message,
            null,
            gate.isGm,
            posted.document?.title
          )
        }, 201);
      }

      // 資料は公開範囲の対象外。通常文だけ visibility を見る（全員以外は secret_chat）。
      const posted = await SessionRoomApi.postChatMessage(sbServiceFetch, env, tables, {
        room: gate.room,
        run: gate.run,
        role: gate.role,
        playerId: linked.playerId,
        body: body?.body,
        visibility: body?.visibility,
        visibleToPlayerIds: body?.visible_to_player_ids,
        participantIds: SessionRoom.participantIdsForRun(gate.run, gate.memberIds),
        senderCharacterId,
        speakerLabel,
        clientNonce
      });
      if (posted.error) return sessionRoomError(posted.error);
      return jsonOk({ message: posted.message }, 201);
    }

    // Cloudflare R2 画像アップロード
    if (url.pathname === "/api/upload") {
      if (!env.R2_BUCKET) {
        return jsonErr("R2_BUCKET is not bound", 500);
      }

      const formData = await request.formData();
      const file = formData.get("file");
      const typeRaw = String(formData.get("type") || "general");
      const type = R2_ALLOWED_TYPES.includes(typeRaw) ? typeRaw : null;

      if (!file) {
        return jsonErr("No file uploaded", 400);
      }
      if (!type) {
        return jsonErr("Invalid upload type", 400);
      }

      const fileSize = Number(file.size);
      if (Number.isFinite(fileSize) && fileSize > R2_MAX_UPLOAD_BYTES) {
        return jsonErr("File too large", 413);
      }

      const originalName = file.name || "image.png";
      const extMatch = originalName.match(/\.[^.]+$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : "";
      if (!R2_ALLOWED_EXTENSIONS.includes(ext)) {
        return jsonErr("Unsupported file extension", 400);
      }

      const mimeType = String(file.type || "").toLowerCase();
      if (mimeType && !R2_ALLOWED_MIME_TYPES.includes(mimeType)) {
        return jsonErr("Unsupported content type", 400);
      }

      const key = `${type}/${crypto.randomUUID()}${ext}`;
      await env.R2_BUCKET.put(key, file.stream(), {
        httpMetadata: {
          contentType: mimeType || "image/png"
        }
      });

      const baseUrl = env.R2_PUBLIC_URL || "";
      const imageUrl = `${baseUrl.endsWith('/') ? baseUrl : baseUrl + '/'}${key}`;

      // 画面からの差し替え時: 旧URLが自バケットなら削除（デフォルト画像は触らない）
      const replaceUrlRaw = formData.get("replace_url");
      const replaceUrl = replaceUrlRaw != null ? String(replaceUrlRaw).trim() : "";
      let replaced = false;
      if (replaceUrl && replaceUrl !== imageUrl) {
        const del = await deleteReplacedR2Object(env, replaceUrl);
        replaced = del.deleted;
      }

      return new Response(JSON.stringify({ url: imageUrl, replaced }), { status: 201, headers: jsonHeaders });
    }

    // 卓GMが参加者予定を一日NGにする専用経路（他者行更新のためService Roleを使う）。
    if (url.pathname === "/api/player_availability/session_block") {
      const body = await request.json();
      const runId = body?.run_id != null ? String(body.run_id) : "";
      const sessionDate = body?.session_date || body?.target_date;
      const requestedIds = Array.isArray(body?.player_ids)
        ? body.player_ids.map(id => String(id)).filter(Boolean)
        : [];

      if (!runId || !sessionDate || requestedIds.length === 0) {
        return jsonErr("run_id, session_date, player_ids required", 400);
      }

      const callerPlayerId = await resolveCallerPlayerId(request, env);
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }

      const { res: runRes, text: runText } = await sbFetch(
        env,
        request,
        `/rest/v1/${SUPABASE_TABLES.runs}?select=id,gm_id,user_id&id=eq.${encodeURIComponent(runId)}&limit=1`
      );
      if (!runRes.ok) return jsonErr("Run lookup failed", runRes.status, { detail: runText });
      const runRows = JSON.parse(runText);
      const run = Array.isArray(runRows) ? runRows[0] : null;
      if (!run) {
        return jsonErr("Run not found", 404);
      }

      const playersByRun = await fetchPlayerIdsByRunIds(env, [runId]);
      const runPlayerIds = new Set(
        [run.gm_id, ...resolveRunPlayerIds(run, playersByRun)]
          .filter(Boolean)
          .map(String)
      );
      const isRunMember = runPlayerIds.has(callerPlayerId);
      if (!isRunMember) {
        return jsonErr("Forbidden", 403);
      }

      const invalidTargets = requestedIds.filter(id => !runPlayerIds.has(id));
      if (invalidTargets.length > 0) {
        return jsonErr("player_ids must belong to the run", 400);
      }

      const ymd = sessionBlockDateYmd(sessionDate);
      if (!ymd) {
        return jsonErr("Invalid session_date", 400);
      }
      const synced = await upsertSessionDayNg(env, requestedIds, ymd);
      if (!synced.ok) return jsonErr("Availability sync failed", synced.status, { detail: synced.text });
      return jsonOk({ ok: true, count: synced.count });
    }

    const body = await request.json();
    const callerPlayerId = await resolveCallerPlayerId(request, env);

    // ---- 気になる ON（新規INSERT時のみ GM可能者へDM） ----
    if (url.pathname === "/api/scenario_interests") {
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const scenarioId = body?.scenario_id != null ? String(body.scenario_id).trim() : "";
      if (!scenarioId) {
        return jsonErr("scenario_id required", 400);
      }

      const { res: scenarioRes, text: scenarioText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.scenarios}?select=id,title&id=eq.${encodeURIComponent(scenarioId)}&limit=1`
      );
      if (!scenarioRes.ok) return jsonErr("Scenario lookup failed", scenarioRes.status, { detail: scenarioText });
      const scenarioRows = JSON.parse(scenarioText);
      const scenario = Array.isArray(scenarioRows) ? scenarioRows[0] : null;
      if (!scenario) {
        return jsonErr("Scenario not found", 404);
      }

      const { res: existingRes, text: existingText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.scenarioInterests}?select=player_id&scenario_id=eq.${encodeURIComponent(scenarioId)}&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`
      );
      if (!existingRes.ok) return jsonErr("Interest lookup failed", existingRes.status, { detail: existingText });
      const existingRows = JSON.parse(existingText);
      if (Array.isArray(existingRows) && existingRows.length > 0) {
        const count = await countScenarioInterests(env, scenarioId);
        return jsonOk({ scenario_id: scenarioId, interested: true, count, notified: false });
      }

      const { res: insertRes, text: insertText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.scenarioInterests}`,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: [{ player_id: callerPlayerId, scenario_id: scenarioId }]
        }
      );
      if (!insertRes.ok) return jsonErr("Interest insert failed", insertRes.status, { detail: insertText });

      const { res: playerRes, text: playerText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_name&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`
      );
      const playerRows = playerRes.ok ? JSON.parse(playerText) : [];
      const interestedPlayerName = Array.isArray(playerRows) && playerRows[0]?.player_name
        ? playerRows[0].player_name
        : callerPlayerId;

      ctx.waitUntil(notifyGmablePlayersOfInterest(env, {
        scenarioId,
        interestedPlayerId: callerPlayerId,
        interestedPlayerName,
        scenarioTitle: scenario.title
      }));

      const count = await countScenarioInterests(env, scenarioId);
      return jsonOk({ scenario_id: scenarioId, interested: true, count, notified: true }, 201);
    }

    // ---- バグ報告・要望 ----
    if (url.pathname === "/api/feedback") {
      return await handleFeedbackPost(request, env, ctx, callerPlayerId, body);
    }

    // ---- Comments ----
    if (url.pathname === "/api/comments") {
      const commentBody = { ...body };
      if (callerPlayerId) {
        // 表示名のなりすましを避けるため、紐づきプレイヤー名があれば上書きする。
        const { res: playerRes, text: playerText } = await sbFetch(
          env,
          request,
          `/rest/v1/${SUPABASE_TABLES.players}?select=player_name&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`
        );
        if (playerRes.ok) {
          const players = JSON.parse(playerText);
          if (Array.isArray(players) && players[0]?.player_name) {
            commentBody.author = players[0].player_name;
          }
        }
      }
      const { res, text } = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.comments}`, { method: "POST", headers: { "Prefer": "return=representation" }, body: [commentBody] });
      return proxyJson(res, text);
    }

    // ---- 年末投票 ----
    if (url.pathname === "/api/vote") {
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser?.id || !callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const window = resolveVoteWindow(env);
      if (!window.open) {
        return jsonErr("vote is closed", 403, {
          starts_at: window.startsAt,
          ends_at: window.endsAt
        });
      }

      const characters = parseVoteIdList(body?.character_ids, "character_ids");
      if (characters.error) return jsonErr(characters.error, 400);
      const scenarios = parseVoteIdList(body?.scenario_ids, "scenario_ids");
      if (scenarios.error) return jsonErr(scenarios.error, 400);
      const npcScenario = parseOptionalVoteText(body?.npc_scenario, "npc_scenario");
      if (npcScenario.error) return jsonErr(npcScenario.error, 400);
      const npcName = parseOptionalVoteText(body?.npc_name, "npc_name");
      if (npcName.error) return jsonErr(npcName.error, 400);
      if (characters.ids.length === 0 && scenarios.ids.length === 0) {
        return jsonErr("character_ids or scenario_ids required", 400);
      }

      const [charCheck, scenarioCheck] = await Promise.all([
        assertVoteIdsExist(env, SUPABASE_TABLES.characters, characters.ids),
        assertVoteIdsExist(env, SUPABASE_TABLES.scenarios, scenarios.ids)
      ]);
      if (!charCheck.ok) {
        return jsonErr("invalid character_ids", charCheck.status || 400, { detail: charCheck.detail });
      }
      if (!scenarioCheck.ok) {
        return jsonErr("invalid scenario_ids", scenarioCheck.status || 400, { detail: scenarioCheck.detail });
      }

      const row = {
        year: window.year,
        player_id: callerPlayerId,
        user_id: authUser.id,
        character_ids: characters.ids,
        scenario_ids: scenarios.ids,
        npc_scenario: npcScenario.value,
        npc_name: npcName.value,
        updated_at: new Date().toISOString()
      };
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.voteBallots}?on_conflict=year,player_id`,
        {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: [row]
        }
      );
      if (!res.ok) return jsonErr("Vote ballot save failed", res.status, { detail: text });
      const savedRows = JSON.parse(text);
      const saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;
      return jsonOk({ ballot: saved });
    }

    if (url.pathname === "/api/vote/quotes/ballot") {
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser?.id || !callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const ballotWindow = Vote.resolveQuoteBallotWindow(env);
      if (!ballotWindow.open) {
        return jsonErr("quote ballot closed", 403, {
          starts_at: ballotWindow.startsAt,
          ends_at: ballotWindow.endsAt
        });
      }
      const parsed = Vote.parseQuoteBallotBody(body);
      if (parsed.error) return jsonErr(parsed.error, 400);
      const quoteCheck = await assertApprovedQuoteExists(env, ballotWindow.year, parsed.quoteId);
      if (!quoteCheck.ok) {
        const status = quoteCheck.status === 400 ? 400 : (quoteCheck.status || 502);
        return jsonErr(status === 400 ? "invalid quote_id" : "Vote quote lookup failed", status, {
          detail: quoteCheck.detail
        });
      }
      const row = {
        year: ballotWindow.year,
        player_id: callerPlayerId,
        quote_id: parsed.quoteId
      };
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.voteQuoteBallots}?on_conflict=year,player_id`,
        {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: [row]
        }
      );
      if (!res.ok) return jsonErr("Vote quote ballot save failed", res.status, { detail: text });
      let savedRows;
      try {
        savedRows = JSON.parse(text);
      } catch {
        return jsonErr("failed to parse vote quote ballot save response", 502);
      }
      const saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;
      return jsonOk({ year: ballotWindow.year, quote_id: saved?.quote_id ?? parsed.quoteId });
    }

    if (url.pathname === "/api/vote/quotes") {
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser?.id || !callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const window = resolveVoteWindow(env);
      if (!window.open) {
        return jsonErr("vote is closed", 403, {
          starts_at: window.startsAt,
          ends_at: window.endsAt
        });
      }
      const trimmedBody = String(body?.body || "").trim();
      if (!trimmedBody) return jsonErr("body required", 400);
      if (trimmedBody.length > VOTE_QUOTE_MAX_LENGTH) return jsonErr("body too long", 400);

      const authorName = (await fetchPlayerDisplayName(env, callerPlayerId)) || callerPlayerId;
      const row = {
        year: window.year,
        player_id: callerPlayerId,
        user_id: authUser.id,
        author: authorName,
        body: trimmedBody
      };
      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.voteQuotes}`,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: [row]
        }
      );
      if (!res.ok) return jsonErr("Vote quote save failed", res.status, { detail: text });
      const createdRows = JSON.parse(text);
      const created = Array.isArray(createdRows) ? createdRows[0] : createdRows;
      return jsonOk(created, 201);
    }

    // ---- Impressions ----
    if (url.pathname === "/api/impressions") {
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser?.id || !callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }

      const runId = body?.run_id != null ? String(body.run_id).trim() : "";
      const scenarioIdRaw = body?.scenario_id != null ? String(body.scenario_id).trim() : "";
      const rawBody = body?.body != null ? String(body.body) : "";
      const trimmedBody = rawBody.trim();
      if (!trimmedBody) return jsonErr("body required", 400);
      if (trimmedBody.length > 4000) return jsonErr("body too long", 400);
      if (!runId && !scenarioIdRaw) {
        return jsonErr("run_id or scenario_id required", 400);
      }

      let scenarioId = "";
      let resolvedRunId = null;

      if (runId) {
        const run = await fetchRunBrief(env, runId);
        if (!run) return jsonErr("Run not found", 404);
        if (!run.scenario_id) return jsonErr("Run has no scenario_id", 400);
        if (scenarioIdRaw && scenarioIdRaw !== String(run.scenario_id)) {
          return jsonErr("scenario_id does not match run", 400);
        }
        scenarioId = String(run.scenario_id);
        resolvedRunId = runId;
      } else {
        if (!(await fetchScenarioExists(env, scenarioIdRaw))) {
          return jsonErr("Scenario not found", 404);
        }
        scenarioId = scenarioIdRaw;
        resolvedRunId = null;
      }

      const authorName = (await fetchPlayerDisplayName(env, callerPlayerId)) || callerPlayerId;
      const isSpoiler = body?.is_spoiler === false || body?.is_spoiler === "false" ? false : true;

      const row = {
        run_id: resolvedRunId,
        scenario_id: scenarioId,
        user_id: authUser.id,
        author_player_id: callerPlayerId,
        author: authorName,
        body: trimmedBody,
        is_spoiler: isSpoiler
      };

      const { res, text } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.impressions}`,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: [row]
        }
      );
      if (!res.ok) return jsonErr("Impression create failed", res.status, { detail: text });
      const createdRows = JSON.parse(text);
      const created = Array.isArray(createdRows) ? createdRows[0] : createdRows;

      const actor = await resolveActorForNotify(env, callerPlayerId);
      const siteUrl = resolveSiteUrl(env);
      const scenarioBrief = await fetchScenarioBrief(env, scenarioId);
      const scenarioTitle = scenarioBrief?.title || scenarioId;
      scheduleCreateNotify(ctx, env, {
        kindLabel: "感想",
        title: scenarioTitle,
        actorPlayerId: actor.actorPlayerId,
        actorName: actor.actorName,
        extraLine: resolvedRunId
          ? `卓: ${resolvedRunId}`
          : "卓なし（シナリオ単位）",
        detailUrl: `${siteUrl}/impressions/index.html?scenario_id=${encodeURIComponent(scenarioId)}`
      });

      return jsonOk(created, 201);
    }

    // ---- Characters (一括作成) ----
    // player_id はフォームで選んだ所有者。user_id は作成者（Auth）で編集権限を持つ。
    if (url.pathname === "/api/character_full") {
      const authUser = await getAuthenticatedUser(request, env);
      if (!authUser?.id || !callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const { character, attributes, skills, status_params: statusParams } = body;
      const ownerPlayerId = character?.player_id != null ? String(character.player_id).trim() : "";
      if (!ownerPlayerId) {
        return jsonErr("player_id required", 400);
      }

      const { res: ownerRes, text: ownerText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.players}?select=player_id&player_id=eq.${encodeURIComponent(ownerPlayerId)}&limit=1`
      );
      if (!ownerRes.ok) return jsonErr("Player lookup failed", ownerRes.status, { detail: ownerText });
      const ownerRows = JSON.parse(ownerText);
      if (!Array.isArray(ownerRows) || ownerRows.length === 0) {
        return jsonErr("player_id not found", 400);
      }

      const { user_id: _ignoredUserId, ...characterFields } = character || {};
      const ownedCharacter = {
        ...characterFields,
        player_id: ownerPlayerId,
        user_id: authUser.id
      };
      const { res: charRes, text: charText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.characters}`,
        { method: "POST", headers: { Prefer: "return=representation" }, body: [ownedCharacter] }
      );
      if (!charRes.ok) return jsonErr("Character creation failed", charRes.status, { detail: charText });

      const newCharId = JSON.parse(charText)[0].id;
      // 本体は作成済み。部分失敗は 201 のまま warnings にパート名だけを載せる（Issue #85）。
      const warnings = [];

      if (attributes?.length > 0) {
        const { res: attrRes, text: attrText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.characterAttributes}`,
          {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: attributes.map(a => ({ ...a, character_id: newCharId, user_id: authUser.id }))
          }
        );
        if (!attrRes.ok) {
          console.warn("キャラクター能力値の保存に失敗:", attrText);
          warnings.push("attributes");
        }
      }
      if (skills?.length > 0) {
        const { res: skillRes, text: skillText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.characterSkills}`,
          {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: skills.map(s => ({ ...s, character_id: newCharId, user_id: authUser.id }))
          }
        );
        if (!skillRes.ok) {
          console.warn("キャラクター技能の保存に失敗:", skillText);
          warnings.push("skills");
        }
      }
      // 登録時に計算した汎用ステータス／パラメータを永続化する（Issue #6）。
      if (Array.isArray(statusParams) && statusParams.length > 0) {
        const statusRows = statusParams
          .map((row, index) => {
            const kind = row?.kind === "status" || row?.kind === "param" ? row.kind : null;
            const label = row?.label != null ? String(row.label).trim() : "";
            if (!kind || !label) return null;
            const value = Number.isFinite(Number(row?.value)) ? Math.trunc(Number(row.value)) : 0;
            const maxRaw = row?.max_value;
            const maxValue = kind === "status" && maxRaw != null && String(maxRaw).trim() !== ""
              && Number.isFinite(Number(maxRaw))
              ? Math.trunc(Number(maxRaw))
              : null;
            return {
              character_id: newCharId,
              kind,
              label,
              value,
              max_value: maxValue,
              sort_order: Number.isFinite(Number(row?.sort_order)) ? Math.trunc(Number(row.sort_order)) : index,
              user_id: authUser.id
            };
          })
          .filter(Boolean);
        if (statusRows.length > 0) {
          const { res: spRes, text: spText } = await sbServiceFetch(
            env,
            `/rest/v1/${SUPABASE_TABLES.characterStatusParams}`,
            {
              method: "POST",
              headers: { Prefer: "return=minimal" },
              body: statusRows
            }
          );
          if (!spRes.ok) {
            console.warn("キャラクター status/params の保存に失敗:", spText);
            warnings.push("status_params");
          }
        }
      }

      const actor = await resolveActorForNotify(env, callerPlayerId);
      const ownerName = ownerPlayerId === callerPlayerId
        ? null
        : ((await fetchPlayerBrief(env, ownerPlayerId))?.player_name || ownerPlayerId);
      const siteUrl = resolveSiteUrl(env);
      scheduleCreateNotify(ctx, env, {
        kindLabel: "キャラクター",
        title: ownedCharacter.name || newCharId,
        actorPlayerId: actor.actorPlayerId,
        actorName: actor.actorName,
        extraLine: ownerName ? `所有者: ${ownerName}（${ownerPlayerId}）` : null,
        detailUrl: `${siteUrl}/character/detail.html?id=${encodeURIComponent(newCharId)}`
      });

      const created = { id: newCharId };
      if (warnings.length > 0) created.warnings = warnings;
      return jsonOk(created, 201);
    }

    // 複合キーの重複を通常更新として扱う資源だけ、宣言済み経路でUpsertする。
    if (UPSERT_ENDPOINTS[url.pathname]) {
      let upsertBody = body;
      let useServiceRole = false;

      if (url.pathname === "/api/player_availability") {
        if (!callerPlayerId) {
          return jsonErr("Player mapping required", 403, {
            detail: "players.user_id（Auth UUID）または players.discord_id（Discord snowflake）とログイン情報が紐づいていません"
          });
        }

        const rows = (Array.isArray(body) ? body : [body])
          .map(row => ({
            player_id: row?.player_id != null && String(row.player_id).trim() !== ""
              ? String(row.player_id)
              : callerPlayerId,
            target_date: row?.target_date,
            time_slot: row?.time_slot,
            status: row?.status,
            raw_text: row?.raw_text ?? null
          }))
          .filter(row => row.target_date && row.time_slot && row.status);

        // 同一コマンド内の複合キー重複は PostgREST ON CONFLICT が拒否するため、後勝ちで畳む。
        const dedupedByKey = new Map();
        for (const row of rows) {
          const key = `${row.player_id}|${row.target_date}|${row.time_slot}`;
          dedupedByKey.set(key, row);
        }
        upsertBody = [...dedupedByKey.values()];

        const distinctPlayerIds = [...new Set(upsertBody.map(row => row.player_id))];
        const isSelfOnly = distinctPlayerIds.length === 1 && distinctPlayerIds[0] === callerPlayerId;

        if (isSelfOnly) {
          // 自分の予定だけなら利用者JWT + RLS で十分。player_id は呼び出し元に固定する。
          upsertBody = upsertBody.map(row => ({ ...row, player_id: callerPlayerId }));
        } else {
          // 調整さんCSVなど複数人一括は、他人行のRLSを避けるため Service Role を使う。
          useServiceRole = true;
        }
      }

      const { res, text } = useServiceRole
        ? await sbServiceFetch(env, UPSERT_ENDPOINTS[url.pathname], {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: upsertBody
          })
        : await sbFetch(env, request, UPSERT_ENDPOINTS[url.pathname], {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates" },
            body: upsertBody
          });
      if (!res.ok) return jsonErr("Upsert Failed", res.status, { detail: text });
      return new Response(text || JSON.stringify({ ok: true, count: Array.isArray(upsertBody) ? upsertBody.length : 1 }), {
        status: 201,
        headers: jsonHeaders
      });
    }

    // ---- 通常の Insert 系 ----
    if (url.pathname === "/api/scenarios") {
      const classificationValidated = ScenarioClassification.buildValidatedClassificationForInsert(body);
      if (!classificationValidated.ok) {
        const msg = classificationValidated.errors.map((e) => e.message).join("; ");
        return jsonErr(msg || "Invalid scenario classification", 400, {
          errors: classificationValidated.errors
        });
      }
      const scenarioData = {
        title: body.title,
        system: body.system,
        author: body.author,
        official_url: /^https?:\/\//.test(String(body.official_url || "").trim()) ? String(body.official_url).trim() : null,
        description: body.description,
        notes: body.notes,
        image_url: body.image_url,
        trend_story_chaos: body.trend_story_chaos || null,
        trend_avatar_clear: body.trend_avatar_clear || null,
        trend_harmony_active: body.trend_harmony_active || null,
        min_players: body.min_players !== undefined ? parseInt(body.min_players, 10) : 1,
        max_players: body.max_players !== undefined ? parseInt(body.max_players, 10) : 4,
        play_time_minutes: body.play_time_minutes !== undefined ? parseInt(body.play_time_minutes, 10) : 180,
        ...classificationValidated.value
      };
      const { res, text } = await sbFetch(env, request, `/rest/v1/${SUPABASE_TABLES.scenarios}`, { method: "POST", headers: { "Prefer": "return=representation" }, body: [scenarioData] });
      if (!res.ok) return jsonErr("Scenario Insert Failed", res.status, { detail: text });
      try {
        const inserted = JSON.parse(text);
        const row = Array.isArray(inserted) ? inserted[0] : inserted;
        if (row?.id) {
          const actor = await resolveActorForNotify(env, callerPlayerId);
          const siteUrl = resolveSiteUrl(env);
          scheduleCreateNotify(ctx, env, {
            kindLabel: "シナリオ",
            title: row.title || scenarioData.title || row.id,
            actorPlayerId: actor.actorPlayerId,
            actorName: actor.actorName,
            detailUrl: `${siteUrl}/scenarios/detail.html?id=${encodeURIComponent(row.id)}`
          });
        }
      } catch (err) {
        console.warn("シナリオ作成通知の準備に失敗:", err);
      }
      try {
        const insertedOut = ScenarioClassification.sanitizeScenarioClassificationResponse(JSON.parse(text));
        return new Response(JSON.stringify(insertedOut), { status: 201, headers: jsonHeaders });
      } catch {
        return new Response(text, { status: 201, headers: jsonHeaders });
      }
    }

    if (url.pathname === "/api/runs/discord-channel" || url.pathname === "/api/runs/discord-channel/access") {
      const runId = body?.run_id != null ? String(body.run_id).trim() : "";
      const editable = await requireEditableRun(request, env, runId);
      if (editable.response) return editable.response;
      const memberPlayerIds = [...new Set([editable.run.gm_id, ...editable.memberIds].filter(Boolean).map(String))];
      if (url.pathname === "/api/runs/discord-channel/access") {
        const action = body?.action === "delete" ? "delete" : (body?.action === "readonly" ? "readonly" : "");
        if (!action) return jsonErr("action must be readonly or delete", 400);
        if (!editable.run.discord_channel_id) return jsonErr("Discordチャンネルはありません", 404);
        const applied = await applyRunDiscordChannelAction(
          env,
          editable.run.discord_channel_id,
          memberPlayerIds,
          action
        );
        if (!applied.ok) return jsonErr(applied.error || "チャンネルを更新できませんでした", 502);
        if (action === "delete") {
          const cleared = await saveRunDiscordChannelId(env, editable.run.id, null);
          if (!cleared) return jsonErr("チャンネルは削除しましたが、卓への保存に失敗しました", 500);
        }
        return jsonOk({ ok: true, discord_channel_id: applied.discord_channel_id });
      }
      if (editable.run.discord_channel_id) return jsonErr("Discordチャンネルは既にあります", 409);
      const created = await provisionRunDiscordChannel(env, editable.run, memberPlayerIds);
      if (!created.ok) return jsonErr(created.error || "Discordチャンネルの作成に失敗しました", 502);
      return jsonOk({ ok: true, discord_channel_id: created.discord_channel_id }, 201);
    }

    if (url.pathname === "/api/runs") {
      // junction 明示洗替が正。配列列（player_ids / characters）へは書かない。
      // Service Role: junction RLS（INVOKER）を回避する。
      const user = await getAuthenticatedUser(request, env);
      if (!user?.id) {
        return jsonErr("Unauthorized", 401);
      }
      const runPayload = { ...body, user_id: user.id };
      stripMembershipFromRunPayload(runPayload);
      const { res, text } = await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.runs}`, {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: [runPayload]
      });
      if (!res.ok) return jsonErr("Run creation failed", res.status, { detail: text });
      const insertedData = JSON.parse(text);
      const created = insertedData && insertedData[0];
      if (created?.id) {
        try {
          await replaceMembershipFromBody(env, created.id, body, user.id);
        } catch (membershipError) {
          console.error("run membership write failed:", membershipError);
          return new Response(JSON.stringify({
            error: "Run membership sync failed",
            detail: String(membershipError.message || membershipError)
          }), { status: 500, headers: jsonHeaders });
        }
        const hydrated = await hydrateRunsMembershipFromJunctions(env, request, [created]);
        const out = hydrated[0] || created;
        if (body?.create_discord_channel === true) {
          const memberPlayerIds = [...new Set(
            [out.gm_id, ...(normalizeIdList(body.player_ids) || [])].filter(Boolean).map(String)
          )];
          const channel = await provisionRunDiscordChannel(env, out, memberPlayerIds);
          if (channel.ok) out.discord_channel_id = channel.discord_channel_id;
          else out.discord_channel_error = channel.error;
        }
        ctx.waitUntil(syncCharacterScenarios(out, env));
        const actor = await resolveActorForNotify(env, callerPlayerId);
        const siteUrl = resolveSiteUrl(env);
        scheduleCreateNotify(ctx, env, {
          kindLabel: "卓",
          title: out.title || out.id,
          actorPlayerId: actor.actorPlayerId,
          actorName: actor.actorName,
          detailUrl: `${siteUrl}/sessions/detail.html?id=${encodeURIComponent(out.id)}`
        });
        return new Response(JSON.stringify([out]), { status: 201, headers: jsonHeaders });
      }
      return new Response(text, { status: 201, headers: jsonHeaders });
    }

    // 募集保存の応答を先に確定し、Discord通知はwaitUntilで非同期に継続する。
    if (url.pathname === "/api/recruitments") {
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403, {
          detail: "players.user_id（Auth UUID）または players.discord_id（Discord snowflake）とログイン情報が紐づいていません"
        });
      }

      const rawRows = Array.isArray(body) ? body : [body];
      const recruitPayload = [];
      for (const row of rawRows) {
        const targetCount = Number(row?.target_count);
        const minCountRaw = row?.min_count != null ? Number(row.min_count) : targetCount;
        const minCount = Number.isFinite(minCountRaw) ? minCountRaw : targetCount;
        const selectionMode = normalizeRecruitSelectionMode(row?.selection_mode);
        const deadlineRaw = row?.deadline != null ? String(row.deadline).trim() : "";
        if (!Number.isFinite(targetCount) || targetCount < 1 || targetCount > 100) {
          return jsonErr("target_count must be 1-100", 400);
        }
        if (!Number.isFinite(minCount) || minCount < 1 || minCount > targetCount) {
          return jsonErr("min_count must be 1..target_count", 400);
        }
        if (!deadlineRaw) {
          return jsonErr("deadline required", 400);
        }
        const deadlineDate = new Date(deadlineRaw);
        if (Number.isNaN(deadlineDate.getTime())) {
          return jsonErr("Invalid deadline", 400);
        }
        if (deadlineDate.getTime() <= Date.now()) {
          return jsonErr("deadline must be in the future", 400);
        }

        const ownerRole = Recruitment.resolveOwnerRoleFromPayload(row);
        if (!ownerRole) {
          return jsonErr("owner_role must be GM or PL", 400);
        }
        const roleSync = Recruitment.syncLegacyRecruitRoleOnWrite(ownerRole);

        recruitPayload.push({
          ...row,
          owner_player_id: callerPlayerId,
          owner_role: roleSync.owner_role,
          recruit_role: roleSync.recruit_role,
          target_count: targetCount,
          min_count: minCount,
          selection_mode: selectionMode,
          deadline: deadlineDate.toISOString(),
          status: row?.status || "open"
        });
      }

      const { res, text } = await sbFetch(
        env,
        request,
        `/rest/v1/${SUPABASE_TABLES.recruitments}`,
        { method: "POST", headers: { Prefer: "return=representation" }, body: recruitPayload }
      );
      if (res.ok) {
        const insertedData = JSON.parse(text);
        const record = Array.isArray(insertedData) ? insertedData[0] : insertedData;
        const sourceRow = recruitPayload[0] || {};
        ctx.waitUntil(recruited({ ...record, ...sourceRow, owner_player_id: callerPlayerId }, env));
        const actor = await resolveActorForNotify(env, callerPlayerId);
        const siteUrl = resolveSiteUrl(env);
        scheduleCreateNotify(ctx, env, {
          kindLabel: "募集",
          title: record?.scenario_title || sourceRow?.scenario_title || record?.scenario_id || "（シナリオ未設定）",
          actorPlayerId: actor.actorPlayerId,
          actorName: actor.actorName,
          detailUrl: record?.id
            ? `${siteUrl}/recruit/detail.html?id=${encodeURIComponent(record.id)}`
            : null
        });
      }
      return proxyJson(res, text);
    }

    if (url.pathname === "/api/recruitments/draw") {
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403);
      }
      const recruitmentId = body?.recruitment_id != null
        ? String(body.recruitment_id).trim()
        : (body?.id != null ? String(body.id).trim() : "");
      if (!recruitmentId) return jsonErr("recruitment_id required", 400);

      const { recruit } = await fetchRecruitmentForApply(env, recruitmentId);
      if (!recruit) return jsonErr("Recruitment not found", 404);
      if (String(recruit.owner_player_id) !== String(callerPlayerId)) {
        return jsonErr("Forbidden", 403);
      }
      if (normalizeRecruitSelectionMode(recruit.selection_mode) !== "lottery") {
        return jsonErr("Not a lottery recruitment", 400);
      }
      if (recruit.lottery_drawn_at) {
        return jsonErr("Lottery already drawn", 409);
      }
      if (recruit.status === "open") {
        await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.recruitments}?id=eq.${encodeURIComponent(recruitmentId)}`,
          { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { status: "closed" } }
        );
      } else if (recruit.status !== "closed") {
        return jsonErr("Recruitment must be closed before lottery", 409);
      }

      const { res: appRes, text: appText } = await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&select=player_id,applicant_role,created_at`
      );
      if (!appRes.ok) return jsonErr("Applicants lookup failed", appRes.status, { detail: appText });
      const applicants = JSON.parse(appText) || [];
      const plApplicants = Recruitment.filterPlApplicantsForLottery(recruit, applicants);
      const capacity = Recruitment.lotteryPlWinnerCount(recruit);
      if (plApplicants.length <= capacity) {
        for (const a of applicants) {
          await sbServiceFetch(
            env,
            `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&player_id=eq.${encodeURIComponent(a.player_id)}`,
            { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { is_selected: true } }
          );
        }
      } else {
        const shuffled = shuffleInPlace([...plApplicants]);
        const winners = new Set(shuffled.slice(0, capacity).map(a => String(a.player_id)));
        for (const a of applicants) {
          const isPl = Recruitment.normalizeApplicantRole(a, recruit) === "PL";
          await sbServiceFetch(
            env,
            `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&player_id=eq.${encodeURIComponent(a.player_id)}`,
            {
              method: "PATCH",
              headers: { Prefer: "return=minimal" },
              body: {
                is_selected: isPl ? winners.has(String(a.player_id)) : true
              }
            }
          );
        }
      }

      const drawnAt = new Date().toISOString();
      await sbServiceFetch(
        env,
        `/rest/v1/${SUPABASE_TABLES.recruitments}?id=eq.${encodeURIComponent(recruitmentId)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: { status: "fulfilled", lottery_drawn_at: drawnAt }
        }
      );

      return jsonOk({
        ok: true,
        recruitment_id: recruitmentId,
        capacity,
        applicant_count: applicants.length,
        lottery_drawn_at: drawnAt
      });
    }

    if (url.pathname === "/api/recruitment_applicants") {
      if (!callerPlayerId) {
        return jsonErr("Player mapping required", 403, {
          detail: "players.user_id（Auth UUID）または players.discord_id（Discord snowflake）とログイン情報が紐づいていません"
        });
      }
      const applicantPayload = Array.isArray(body)
        ? body.map(row => ({ ...row, player_id: callerPlayerId }))
        : { ...body, player_id: callerPlayerId };
      const first = Array.isArray(applicantPayload) ? applicantPayload[0] : applicantPayload;
      const recruitmentId = first?.recruitment_id || first?.recruit_id;
      if (!recruitmentId) return jsonErr("recruitment_id required", 400);

      const { recruit } = await fetchRecruitmentForApply(env, recruitmentId);
      const gate = assertRecruitmentAcceptingApplicants(recruit);
      if (!gate.ok) return jsonErr(gate.message, gate.status);

      const roleResolved = Recruitment.resolveApplicantRoleForApply(recruit, first?.applicant_role);
      if (!roleResolved.ok) {
        return jsonErr(roleResolved.message, roleResolved.status || 400);
      }

      if (normalizeRecruitSelectionMode(recruit.selection_mode) === "first_come") {
        const { res: countRes, text: countText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&select=player_id,applicant_role`
        );
        if (countRes.ok) {
          const existing = JSON.parse(countText) || [];
          const accept = Recruitment.canAcceptApplicant(recruit, existing, roleResolved.role);
          if (!accept.ok) {
            return jsonErr(accept.message, accept.status || 409);
          }
        }
      }

      const bodyWithRole = Array.isArray(applicantPayload)
        ? applicantPayload.map(row => ({ ...row, applicant_role: roleResolved.role }))
        : { ...applicantPayload, applicant_role: roleResolved.role };

      const { res, text } = await sbFetch(
        env,
        request,
        `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}`,
        { method: "POST", headers: { Prefer: "return=representation" }, body: bodyWithRole }
      );
      if (res.ok) {
        ctx.waitUntil(checkAndNotifyIfFulfilled(recruitmentId, env));
      }
      return proxyJson(res, text);
    }

    // ---- シンプルなInsert系 ----
    if (SIMPLE_INSERT_ENDPOINTS[url.pathname]) {
      const targetUrl = SIMPLE_INSERT_ENDPOINTS[url.pathname];
      let requestBody = body;

      if (url.pathname === "/api/player_profiles") {
        if (!callerPlayerId) {
          return jsonErr("Player mapping required", 403);
        }
        requestBody = { ...body, player_id: callerPlayerId };
      } else if (url.pathname === "/api/posts") {
        if (!callerPlayerId) {
          return jsonErr("Player mapping required", 403);
        }
        if (body?.character_id) {
          const { res: charRes, text: charText } = await sbFetch(
            env,
            request,
            `/rest/v1/${SUPABASE_TABLES.characters}?select=id&id=eq.${encodeURIComponent(body.character_id)}&player_id=eq.${encodeURIComponent(callerPlayerId)}&limit=1`
          );
          if (!charRes.ok) return jsonErr("Character ownership check failed", charRes.status, { detail: charText });
          const owned = JSON.parse(charText);
          if (!Array.isArray(owned) || owned.length === 0) {
            return jsonErr("character_id is not owned by caller", 403);
          }
        }
        requestBody = [body];
      } else {
        requestBody = [body];
      }

      const { res, text } = await sbFetch(env, request, targetUrl, { method: "POST", headers: { "Prefer": "return=representation" }, body: requestBody });
      if (!res.ok) return jsonErr("Insert failed", res.status, { detail: text });

      if (url.pathname === "/api/sessions" || url.pathname === "/api/posts") {
        try {
          const inserted = JSON.parse(text);
          const row = Array.isArray(inserted) ? inserted[0] : inserted;
          const actor = await resolveActorForNotify(env, callerPlayerId);
          const siteUrl = resolveSiteUrl(env);
          if (url.pathname === "/api/sessions" && row) {
            const sessionTitle = row.title
              || (row.start ? String(row.start) : null)
              || row.id
              || "（無題）";
            scheduleCreateNotify(ctx, env, {
              kindLabel: "セッション",
              title: sessionTitle,
              actorPlayerId: actor.actorPlayerId,
              actorName: actor.actorName,
              extraLine: row.run_id ? `卓ID: ${row.run_id}` : null,
              detailUrl: row.run_id
                ? `${siteUrl}/sessions/detail.html?id=${encodeURIComponent(row.run_id)}`
                : null
            });
          } else if (url.pathname === "/api/posts" && row) {
            const bodyPreview = String(row.body || body?.body || "").trim().replace(/\s+/g, " ");
            const shortBody = bodyPreview.length > 80 ? `${bodyPreview.slice(0, 80)}…` : bodyPreview;
            scheduleCreateNotify(ctx, env, {
              kindLabel: "なりきりチャット",
              title: row.author || body?.author || "（キャラ名不明）",
              actorPlayerId: actor.actorPlayerId,
              actorName: actor.actorName,
              extraLine: shortBody ? `本文: ${shortBody}` : null,
              detailUrl: `${siteUrl}/bbs/index.html`
            });
          }
        } catch (err) {
          console.warn("作成通知の準備に失敗:", err);
        }
      }

      return new Response(text, { status: 201, headers: jsonHeaders });
    }

    return new Response("Not found", { status: 404, headers: jsonHeaders });

  } catch (e) {
    return jsonErr(e.message, 500);
  }
}


async function handlePatch(request, env, ctx, url) {
  if (request.method === "PATCH") {
    // Issue #70: 音源のタイトル変更（GM・open のみ）
    if (url.pathname === "/api/session-audio-tracks") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const trackId = String(body?.track_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!trackId) return jsonErr("track_id required", 400);
        if (!Object.prototype.hasOwnProperty.call(body || {}, "title")) {
          return jsonErr("title required", 400);
        }
        const tables = sessionRoomTables();
        const updated = await SessionRoomApi.updateAudioTrackTitle(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          trackId,
          title: body.title,
          r2PublicUrl: resolveR2PublicUrl(env)
        });
        if (updated.error) return sessionRoomError(updated.error);
        return jsonOk({ track: updated.track });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // Issue #69: パネルの位置・幅・重なり・表示・タイトル・説明文（GM・open のみ）
    if (url.pathname === "/api/session-panels") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const panelId = String(body?.panel_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!panelId) return jsonErr("panel_id required", 400);
        const tables = sessionRoomTables();
        const updated = await SessionRoomApi.updatePanel(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          panelId,
          patch: body,
          r2PublicUrl: resolveR2PublicUrl(env)
        });
        if (updated.error) return sessionRoomError(updated.error);
        return jsonOk({ panel: updated.panel });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // Issue #54: 掲示画像のタイトル変更（GM・open のみ）
    if (url.pathname === "/api/session-board-images") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const boardImageId = String(body?.board_image_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!boardImageId) return jsonErr("board_image_id required", 400);
        if (!Object.prototype.hasOwnProperty.call(body || {}, "title")) {
          return jsonErr("title required", 400);
        }
        const tables = sessionRoomTables();
        const updated = await SessionRoomApi.updateBoardImageTitle(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          boardImageId,
          title: body.title,
          r2PublicUrl: resolveR2PublicUrl(env)
        });
        if (updated.error) return sessionRoomError(updated.error);
        return jsonOk({ board_image: updated.board_image });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // セッションルーム: シーン編集 / 部屋内ステータス（Issue #7）
    if (url.pathname === "/api/session-scenes") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        const sceneId = url.searchParams.get("id");
        if (!sceneId) return jsonErr("id required", 400);
        const body = await request.json();
        const tables = sessionRoomTables();
        const { res: sceneRes, text: sceneText } = await sbServiceFetch(
          env,
          `/rest/v1/${tables.sessionScenes}?select=*&id=eq.${encodeURIComponent(sceneId)}&limit=1`
        );
        if (!sceneRes.ok) return jsonErr("Scene lookup failed", sceneRes.status, { detail: sceneText });
        const scene = JSON.parse(sceneText)?.[0];
        if (!scene?.id) return jsonErr("Scene not found", 404);
        const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId: scene.room_id,
          capability: "edit_scenes"
        });
        if (gate.error) return sessionRoomError(gate.error);
        if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
          return jsonErr("Room is read-only", 409);
        }
        const patch = { updated_at: new Date().toISOString() };
        if (Object.prototype.hasOwnProperty.call(body, "name")) {
          const nameCheck = SessionRoom.assertSceneName(body.name);
          if (!nameCheck.ok) return jsonErr(nameCheck.error, 400);
          patch.name = nameCheck.name;
        }
        if (Object.prototype.hasOwnProperty.call(body, "sort_order")) {
          const sortOrder = Number(body.sort_order);
          if (!Number.isFinite(sortOrder)) return jsonErr("sort_order invalid", 400);
          patch.sort_order = sortOrder;
        }
        // image_key 更新は POST/DELETE /api/session-scenes/image 専用。ここでは受け付けない。
        if (Object.prototype.hasOwnProperty.call(body, "image_key")
          || Object.prototype.hasOwnProperty.call(body, "background_r2_key")) {
          return jsonErr("image_key updates require /api/session-scenes/image", 400);
        }
        if (SessionRoom.sceneAudioFieldsPresent(body)) {
          if (!SessionRoom.roleCan(gate.role, "edit_audio")) {
            return jsonErr("Forbidden", 403);
          }
          const audioPatch = await SessionRoomApi.buildSceneAudioPatch(
            sbServiceFetch,
            env,
            tables,
            { room: gate.room, body }
          );
          if (audioPatch.error) return sessionRoomError(audioPatch.error);
          if (audioPatch.patch) Object.assign(patch, audioPatch.patch);
        }
        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${tables.sessionScenes}?id=eq.${encodeURIComponent(sceneId)}`,
          { method: "PATCH", headers: { Prefer: "return=representation" }, body: patch }
        );
        if (!res.ok) return jsonErr("Scene update failed", res.status, { detail: text });
        return jsonOk({ scene: JSON.parse(text)?.[0] || null });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    if (url.pathname === "/api/session-room-statuses") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        const body = await request.json();
        const roomId = String(body?.room_id || url.searchParams.get("room_id") || "").trim();
        const characterId = String(body?.character_id || "").trim();
        const label = body?.label;
        if (!roomId || !characterId) return jsonErr("room_id and character_id required", 400);
        if (body?.value === undefined) return jsonErr("value required", 400);
        const tables = sessionRoomTables();
        const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          capability: "update_status"
        });
        if (gate.error) return sessionRoomError(gate.error);
        if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
          return jsonErr("Room is read-only", 409);
        }
        const updated = await SessionRoomApi.updateRoomStatus(sbServiceFetch, env, tables, {
          room: gate.room,
          run: gate.run,
          role: gate.role,
          playerId: linked.playerId,
          characterId,
          label,
          value: body.value
        });
        if (updated.error) return sessionRoomError(updated.error);
        return jsonOk({
          status: SessionRoom.normalizeStatusRows([updated.status])[0] || null
        });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // 部活外通過だけはログインなしで共同編集できる。ほかのプロフィール列はこの経路で受け付けない。
    if (url.pathname === PUBLIC_EXTERNAL_PASSED_PATH) {
      try {
        const body = await request.json();
        const playerId = body?.player_id != null ? String(body.player_id).trim() : "";
        const sourceRows = body?.external_passed_scenarios;
        if (!playerId || !Array.isArray(sourceRows)) {
          return jsonErr("player_id and external_passed_scenarios are required", 400);
        }
        if (sourceRows.length > 100) {
          return jsonErr("external_passed_scenarios must contain at most 100 items", 400);
        }

        const normalizedRows = [];
        const knownIds = new Set();
        for (const row of sourceRows) {
          const id = row?.id != null ? String(row.id).trim() : "";
          const title = row?.title != null ? String(row.title).trim() : "";
          const system = row?.system != null ? String(row.system).trim() : "";
          const note = row?.note != null ? String(row.note).trim() : "";
          if (!id || !title || id.length > 100 || title.length > 200 || system.length > 100 || note.length > 200) {
            return jsonErr("Invalid external passed scenario", 400);
          }
          if (knownIds.has(id)) {
            return jsonErr("Duplicate external passed scenario id", 400);
          }
          knownIds.add(id);
          normalizedRows.push({ id, title, system, note });
        }

        const { res: playerRes, text: playerText } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.players}?select=player_id&player_id=eq.${encodeURIComponent(playerId)}&limit=1`
        );
        if (!playerRes.ok) return jsonErr("Player lookup failed", playerRes.status, { detail: playerText });
        const players = JSON.parse(playerText);
        if (!Array.isArray(players) || players.length === 0) {
          return jsonErr("Player not found", 404);
        }

        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.playerProfiles}?on_conflict=player_id`,
          {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=representation" },
            body: [{ player_id: playerId, external_passed_scenarios: normalizedRows }]
          }
        );
        if (!res.ok) return jsonErr("External passed scenarios update failed", res.status, { detail: text });
        return new Response(text, { status: 200, headers: jsonHeaders });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    const resource = url.pathname.replace("/api/", "");
    // ① ホワイトリストに合致する汎用PATCH処理
    if (PATCH_ALLOWED_RESOURCES.includes(resource)) {
      // フィルタ無しの汎用更新は全行へ届く。PostgREST へ送る前に拒否する（Issue #81）。
      const rejection = filterRequiredRejection(url.search);
      if (rejection) return jsonErr(rejection.error, rejection.status);
      try {
        const body = await request.json();
        let patchBody = body;
        if (resource === SUPABASE_TABLES.scenarios) {
          const idParam = new URLSearchParams(url.search).get("id");
          const scenarioId = idParam && idParam.startsWith("eq.") ? decodeURIComponent(idParam.slice(3)) : "";

          if (ScenarioClassification.bodyTouchesClassification(body)) {
            let systemForMmg = typeof body.system === "string" ? body.system : "";
            if (!systemForMmg && scenarioId) {
              const { res: lookupRes, text: lookupText } = await sbFetch(
                env,
                request,
                `/rest/v1/${SUPABASE_TABLES.scenarios}?select=system&id=eq.${encodeURIComponent(scenarioId)}&limit=1`
              );
              if (lookupRes.ok) {
                const rows = JSON.parse(lookupText);
                const row = Array.isArray(rows) ? rows[0] : null;
                if (row?.system) systemForMmg = String(row.system);
              }
            }
            const classificationValidated = ScenarioClassification.buildValidatedClassificationPatch(
              body,
              systemForMmg
            );
            if (!classificationValidated.ok) {
              const msg = classificationValidated.errors.map((e) => e.message).join("; ");
              return jsonErr(msg || "Invalid scenario classification", 400, {
                errors: classificationValidated.errors
              });
            }
            patchBody = ScenarioClassification.omitRemovedClassificationKeysFromPatchBody({
              ...body,
              ...classificationValidated.value
            });
          } else {
            const removedOnly = ScenarioClassification.REMOVED_CLASSIFICATION_BODY_KEYS.some((key) =>
              Object.prototype.hasOwnProperty.call(body, key)
            );
            if (removedOnly) {
              const removedCheck = ScenarioClassification.buildValidatedClassificationPatch(body);
              if (!removedCheck.ok) {
                const msg = removedCheck.errors.map((e) => e.message).join("; ");
                return jsonErr(msg || "Invalid scenario classification", 400, {
                  errors: removedCheck.errors
                });
              }
            }
            patchBody = ScenarioClassification.omitRemovedClassificationKeysFromPatchBody(body);
          }
        }
        const { res, text } = await sbFetch(env, request, `/rest/v1/${resource}${url.search}`, {
          method: "PATCH",
          headers: { "Prefer": "return=representation" },
          body: JSON.stringify(patchBody)
        });
        if (!res.ok) return jsonErr(`${resource} update failed`, res.status, { detail: text });
        if (resource === SUPABASE_TABLES.scenarios) {
          try {
            const sanitized = ScenarioClassification.sanitizeScenarioClassificationResponse(JSON.parse(text));
            return new Response(JSON.stringify(sanitized), { status: 200, headers: jsonHeaders });
          } catch {
            /* fall through */
          }
        }
        return new Response(text, { status: 200, headers: jsonHeaders });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // ② runs: membership は junction 洗替のみ。配列列には書かない。Service Role で RLS を回避。
    // 編集可: Auth所有者 / GM / 参加PL。user_id 未設定の旧卓はメンバーが更新時に所有権を取得できる。
    if (url.pathname === "/api/runs") {
      try {
        const user = await getAuthenticatedUser(request, env);
        if (!user?.id) {
          return jsonErr("Unauthorized", 401);
        }
        const callerPlayerId = await resolveCallerPlayerId(request, env);
        const body = await request.json();
        const patchBody = { ...body };
        delete patchBody.user_id;
        stripMembershipFromRunPayload(patchBody);

        const lookupPath = url.search.includes("select=")
          ? `/rest/v1/${SUPABASE_TABLES.runs}${url.search}`
          : `/rest/v1/${SUPABASE_TABLES.runs}${url.search}${url.search ? "&" : "?"}select=id,user_id,gm_id,discord_channel_id`;
        const { res: ownedRes, text: ownedText } = await sbServiceFetch(env, lookupPath, { method: "GET" });
        if (!ownedRes.ok) {
          return jsonErr("Run lookup failed", ownedRes.status, { detail: ownedText });
        }
        const ownedRows = JSON.parse(ownedText);
        if (!Array.isArray(ownedRows) || ownedRows.length === 0) {
          return jsonErr("Run not found", 404);
        }

        const playersByRun = await fetchPlayerIdsByRunIds(
          env,
          ownedRows.map(row => row?.id).filter(Boolean)
        );

        const canEditRun = (row) => {
          if (row?.user_id && String(row.user_id) === String(user.id)) return true;
          if (!callerPlayerId) return false;
          if (row?.gm_id && String(row.gm_id) === callerPlayerId) return true;
          const memberIds = resolveRunPlayerIds(row, playersByRun);
          if (memberIds.includes(callerPlayerId)) return true;
          // 旧データで所有者未設定の卓は、ログイン済みメンバーなら更新を許可する。
          if (!row?.user_id) return true;
          return false;
        };

        if (ownedRows.some(row => !canEditRun(row))) {
          return new Response(JSON.stringify({
            error: "Forbidden",
            detail: "卓の所有者・GM・参加プレイヤーのみ更新できます"
          }), { status: 403, headers: jsonHeaders });
        }

        // 所有者が空の旧卓は、今回の更新者へ Auth UUID を紐付ける。
        if (ownedRows.every(row => !row?.user_id)) {
          patchBody.user_id = user.id;
        }

        const { res, text } = await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.runs}${url.search}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: patchBody
        });
        if (res.ok) {
          const updatedData = JSON.parse(text);
          const rows = Array.isArray(updatedData) ? updatedData : [];
          try {
            for (const row of rows) {
              if (!row?.id) continue;
              await replaceMembershipFromBody(env, row.id, body, user.id);
            }
          } catch (membershipError) {
            console.error("run membership write failed:", membershipError);
            return new Response(JSON.stringify({
              error: "Run membership sync failed",
              detail: String(membershipError.message || membershipError)
            }), { status: 500, headers: jsonHeaders });
          }
          const hydrated = await hydrateRunsMembershipFromJunctions(env, request, rows);
          if (hydrated[0]) ctx.waitUntil(syncCharacterScenarios(hydrated[0], env));
          // 卓完了時はセッションルームを読み取り専用へ（Issue #7）
          if (Object.prototype.hasOwnProperty.call(body, "status") && String(body.status) === "done") {
            const doneIds = rows.map((row) => row?.id).filter(Boolean);
            ctx.waitUntil(SessionRoomApi.closeRoomsForRuns(sbServiceFetch, env, sessionRoomTables(), doneIds));
          }
          if (Object.prototype.hasOwnProperty.call(body, "player_ids")) {
            for (const before of ownedRows) {
              const channelId = before?.discord_channel_id;
              if (!channelId) continue;
              const previousIds = resolveRunPlayerIds(before, playersByRun);
              const nextIds = normalizeIdList(body.player_ids) || [];
              if (samePlayerIdSet(previousIds, nextIds)) continue;
              const after = hydrated.find(row => String(row.id) === String(before.id)) || before;
              const synced = await syncRunDiscordChannelMembers(
                env,
                channelId,
                [after.gm_id, ...nextIds]
              );
              if (!synced.ok && hydrated[0]) hydrated[0].discord_channel_error = synced.error;
            }
          }
          return new Response(JSON.stringify(hydrated), { status: 200, headers: jsonHeaders });
        }
        return proxyJson(res, text);
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }
  }
}

async function handleDelete(request, env, url) {
  if (request.method === "DELETE") {
    // Issue #70: 音源の削除。再生中なら止め、シーン参照は外す。R2 失敗は成功扱い。
    if (url.pathname === "/api/session-audio-tracks") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const trackId = String(body?.track_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!trackId) return jsonErr("track_id required", 400);
        const tables = sessionRoomTables();
        const removed = await SessionRoomApi.deleteAudioTrack(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          trackId,
          r2Bucket: env.R2_BUCKET
        });
        if (removed.error) return sessionRoomError(removed.error);
        return jsonOk({
          deleted: true,
          track_id: removed.track_id,
          bgm_stopped: Boolean(removed.bgm_stopped)
        });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // Issue #69: パネル削除。R2 失敗は成功扱い。
    if (url.pathname === "/api/session-panels") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const panelId = String(body?.panel_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!panelId) return jsonErr("panel_id required", 400);
        const tables = sessionRoomTables();
        const removed = await SessionRoomApi.deletePanel(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          panelId,
          r2Bucket: env.R2_BUCKET
        });
        if (removed.error) return sessionRoomError(removed.error);
        return jsonOk({ deleted: true, panel_id: removed.panel_id });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // Issue #54: 掲示画像の削除。表示中ならスポットも終える。R2 失敗は成功扱い。
    if (url.pathname === "/api/session-board-images") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonErr("Invalid JSON", 400);
        }
        const roomId = String(body?.room_id || "").trim();
        const boardImageId = String(body?.board_image_id || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!boardImageId) return jsonErr("board_image_id required", 400);
        const tables = sessionRoomTables();
        const removed = await SessionRoomApi.deleteBoardImage(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          boardImageId,
          r2Bucket: env.R2_BUCKET
        });
        if (removed.error) return sessionRoomError(removed.error);
        return jsonOk({
          deleted: true,
          board_image_id: removed.board_image_id,
          spotlight_cleared: Boolean(removed.spotlight_cleared)
        });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // Issue #10: シーン画像の取り外し
    if (url.pathname === "/api/session-scenes/image") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        const roomId = String(url.searchParams.get("room_id") || "").trim();
        const sceneId = String(url.searchParams.get("scene_id") || "").trim();
        if (!roomId) return jsonErr("room_id required", 400);
        if (!sceneId) return jsonErr("scene_id required", 400);
        const tables = sessionRoomTables();
        const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId,
          capability: "edit_scenes"
        });
        if (gate.error) return sessionRoomError(gate.error);
        if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
          return jsonErr("Room is read-only", 409);
        }
        const sceneResult = await SessionRoomApi.fetchSceneInRoom(
          sbServiceFetch,
          env,
          tables,
          gate.room.id,
          sceneId
        );
        if (sceneResult.error) return sessionRoomError(sceneResult.error);
        const cleared = await SessionRoomApi.clearSceneImage(sbServiceFetch, env, tables, {
          scene: sceneResult.scene,
          r2Bucket: env.R2_BUCKET
        });
        if (cleared.error) return sessionRoomError(cleared.error);
        return jsonOk({
          scene_id: sceneResult.scene.id,
          image_key: null,
          image_url: null
        });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // セッションルーム: シーン削除（現在シーンは最小 sort_order へ自動移動＋隠し system）
    // Issue #10: 削除成功後に image_key の R2 オブジェクトも削除する
    if (url.pathname === "/api/session-scenes") {
      try {
        const linked = await requireLinkedPlayer(request, env);
        if (linked.response) return linked.response;
        const sceneId = url.searchParams.get("id");
        if (!sceneId) return jsonErr("id required", 400);
        const tables = sessionRoomTables();
        const { res: sceneRes, text: sceneText } = await sbServiceFetch(
          env,
          `/rest/v1/${tables.sessionScenes}?select=*&id=eq.${encodeURIComponent(sceneId)}&limit=1`
        );
        if (!sceneRes.ok) return jsonErr("Scene lookup failed", sceneRes.status, { detail: sceneText });
        const scene = JSON.parse(sceneText)?.[0];
        if (!scene?.id) return jsonErr("Scene not found", 404);
        const gate = await SessionRoomApi.requireRoomAccess(sbServiceFetch, env, tables, {
          playerId: linked.playerId,
          roomId: scene.room_id,
          capability: "edit_scenes"
        });
        if (gate.error) return sessionRoomError(gate.error);
        if (!SessionRoom.isRoomWritable(gate.room, gate.run)) {
          return jsonErr("Room is read-only", 409);
        }
        const imageKeyToDelete = scene.image_key != null ? String(scene.image_key) : "";
        const deleted = await SessionRoomApi.deleteSceneWithCurrentMove(sbServiceFetch, env, tables, {
          room: gate.room,
          sceneId: scene.id,
          actorPlayerId: linked.playerId
        });
        if (deleted.error) return sessionRoomError(deleted.error);
        if (imageKeyToDelete) {
          await SessionRoomApi.deleteSceneImageObject(env.R2_BUCKET, imageKeyToDelete);
        }
        const result = deleted.result || {};
        return jsonOk({
          deleted: true,
          id: sceneId,
          room: result.room
            ? {
              id: result.room.id,
              run_id: result.room.run_id,
              current_scene_id: result.room.current_scene_id,
              status: result.room.status
            }
            : null,
          current_scene: SessionRoom.presentSceneWithImageUrl(
            result.current_scene || null,
            resolveR2PublicUrl(env)
          ),
          message: result.message
            ? SessionRoom.presentMessageForViewer(result.message, null, true)
            : null
        });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    // 気になる OFF（通知なし）
    if (url.pathname === "/api/scenario_interests") {
      try {
        const callerPlayerId = await resolveCallerPlayerId(request, env);
        if (!callerPlayerId) {
          return jsonErr("Player mapping required", 403);
        }
        const scenarioId = url.searchParams.get("scenario_id");
        if (!scenarioId) {
          return jsonErr("scenario_id required", 400);
        }
        const { res, text } = await sbServiceFetch(
          env,
          `/rest/v1/${SUPABASE_TABLES.scenarioInterests}?scenario_id=eq.${encodeURIComponent(scenarioId)}&player_id=eq.${encodeURIComponent(callerPlayerId)}`,
          { method: "DELETE", headers: { Prefer: "return=minimal" } }
        );
        if (!res.ok) return jsonErr("Interest delete failed", res.status, { detail: text });
        const count = await countScenarioInterests(env, scenarioId);
        return jsonOk({ scenario_id: scenarioId, interested: false, count, notified: false });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }

    const resource = url.pathname.replace("/api/", "");
    if (DELETE_ALLOWED_RESOURCES.includes(resource)) {
      // フィルタ無しの汎用削除は全行へ届く。PostgREST へ送る前に拒否する（Issue #81）。
      const rejection = filterRequiredRejection(url.search);
      if (rejection) return jsonErr(rejection.error, rejection.status);
      try {
        const { res, text } = await sbFetch(env, request, `/rest/v1/${resource}${url.search}`, { method: "DELETE" });
        if (!res.ok) return jsonErr(`${resource} delete failed`, res.status, { detail: text });
        return new Response(text, { status: 200, headers: jsonHeaders });
      } catch (e) {
        return jsonErr(e.message, 500);
      }
    }
  }
}
// character_scenarios を同期する共通関数
async function syncCharacterScenarios(runData, env) {
  // 通過履歴は完了卓だけから作るため、同期判定に卓状態も含める。
  const { scenario_id, characters, user_id, status, gm_id, player_ids } = runData;

  // 予定・進行中の参加者を通過済みにしないよう、完了時だけ関連を同期する。
  if (status !== 'done') {
    return;
  }

  if (!scenario_id || !Array.isArray(characters) || characters.length === 0) {
    return;
  }

  // 空IDと重複を除去し、卓のGM・参加者だけをキャラクター所有者として許可する。
  const characterIds = [...new Set(
    characters
      .filter(cId => typeof cId === "string" && cId.trim() !== "")
      .map(cId => cId.trim())
  )];
  if (characterIds.length === 0) return;

  const allowedPlayerIds = new Set(
    [gm_id, ...(Array.isArray(player_ids) ? player_ids : [])]
      .filter(playerId => playerId !== null && playerId !== undefined && String(playerId).trim() !== "")
      .map(String)
  );

  const encodedCharacterIds = characterIds.map(encodeURIComponent).join(",");
  const { res: characterRes, text: characterText } = await sbServiceFetch(
    env,
    `/rest/v1/${SUPABASE_TABLES.characters}?select=id,player_id&id=in.(${encodedCharacterIds})`
  );
  if (!characterRes.ok) {
    throw new Error("Character history validation failed");
  }

  const characterRows = JSON.parse(characterText);
  const validCharacterIds = new Set(
    (Array.isArray(characterRows) ? characterRows : [])
      .filter(character => allowedPlayerIds.has(String(character.player_id)))
      .map(character => String(character.id))
  );
  const rejectedCount = characterIds.length - validCharacterIds.size;
  if (rejectedCount > 0) {
    console.warn(`キャラクター履歴同期で許可外または不明なIDを${rejectedCount}件除外しました`);
  }

  const records = characterIds
    .filter(characterId => validCharacterIds.has(characterId))
    .map(characterId => ({
      character_id: characterId,
      scenario_id: scenario_id,
      user_id: user_id
    }));

  if (records.length === 0) return;

  // 認証済みrun保存の後続処理だけは、所有者の複数行同期を内部権限で完遂する。
  await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.characterScenarios}`, {
    method: "POST",
    headers: { "Prefer": "resolution=merge-duplicates" },
    body: records
  });
}

// Discordボタン経由の参加を同じ検証・重複制御・満員判定へ集約する。
async function registerParticipant(recruitmentId, discordUser, env) {
  try {
    // 1. Discord ID を使って players テーブルから player_id を検索
    // ※ players テーブルに discord_id カラムがあることを前提としています
    const { res: playerRes, text: playerText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.players}?discord_id=eq.${encodeURIComponent(discordUser.id)}&select=player_id,player_name`
    );

    if (!playerRes.ok) {
      throw new Error(`Player lookup failed: ${playerText}`);
    }

    const playerData = JSON.parse(playerText);
    const player = playerData[0];

    // システム（playersテーブル）に登録がないユーザーがボタンを押した場合
    if (!player) {
      throw new Error("PLAYER_NOT_FOUND");
    }

    const { recruit } = await fetchRecruitmentForApply(env, recruitmentId);
    const gate = assertRecruitmentAcceptingApplicants(recruit);
    if (!gate.ok) {
      throw new Error(gate.message);
    }
    let existingApplicants = [];
    const { res: countRes, text: countText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&select=player_id,applicant_role`
    );
    if (countRes.ok) {
      existingApplicants = JSON.parse(countText) || [];
    }

    const applicantRole = Recruitment.defaultApplicantRoleForDiscordJoin(recruit, existingApplicants);
    if (normalizeRecruitSelectionMode(recruit.selection_mode) === "first_come") {
      const accept = Recruitment.canAcceptApplicant(recruit, existingApplicants, applicantRole);
      if (!accept.ok) {
        throw new Error(accept.message);
      }
    }

    // 2. recruitment_applicants テーブルへ登録（インサート）
    const { res, text: insertText } = await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}`, {
      method: "POST",
      headers: {
        // 複合主キーによる重複（二重登録）があった場合はエラーにせず無視する設定
        "Prefer": "return=representation,resolution=ignore-duplicates"
      },
      body: {
        recruitment_id: recruitmentId,
        player_id: player.player_id,
        applicant_role: applicantRole
      }
    });

    if (!res.ok) {
      // 重複エラー以外のエラーが発生した場合は例外を投げる
      throw new Error(`Insert failed: ${insertText}`);
    }

    // 参加登録と満員通知の順序を保証するため、同じバックグラウンド処理内で完了を待つ。
    await checkAndNotifyIfFulfilled(recruitmentId, env);

    return { success: true, playerName: player.player_name };
  } catch (e) {
    console.error("registerParticipant 内でエラー:", e.message);
    throw e; // 上位の interaction 処理でエラーを検知させるため
  }
}

// 募集登録後に、募集主とシナリオを解決してDiscordへ操作可能な通知を送る。
async function recruited(data, env) {
  try {
    // 1. 募集者名とシナリオ名をIDから取得する (sbFetchを使用)
    const [playerRes, scenarioRes] = await Promise.all([
      sbFetch(env, null, `/rest/v1/${SUPABASE_TABLES.players}?player_id=eq.${data.owner_player_id}&select=player_name`),
      data.scenario_id ? sbFetch(env, null, `/rest/v1/${SUPABASE_TABLES.scenarios}?id=eq.${data.scenario_id}&select=id,title,image_url`) : Promise.resolve(null)
    ]);

    const playerData = playerRes.res.ok ? JSON.parse(playerRes.text) : [];
    const scenarioData = (scenarioRes && scenarioRes.res.ok) ? JSON.parse(scenarioRes.text) : [];

    const scenarioId = data.scenario_id || "default";
    const scenarioRow = scenarioData[0] || null;
    let scenarioImageUrl = discordScenarioDefaultImageUrl(env);
    if (isHttpUrl(scenarioRow?.image_url)) {
      scenarioImageUrl = String(scenarioRow.image_url).trim();
    } else if (scenarioId && scenarioId !== "default") {
      const candidate = `${resolveR2PublicUrl(env)}/scenario/${scenarioId}.png`;
      if (await isReachableImageUrl(candidate)) {
        scenarioImageUrl = candidate;
      }
    }

    const recruiterName = playerData[0]?.player_name || data.owner_player_id || "不明な募集者";
    const scenarioTitle = scenarioRow?.title || data.scenario_id || "シナリオ未設定";

    const recruitRow = { ...data, owner_role: data.owner_role || data.recruit_role };
    const lines = Recruitment.buildDiscordRecruitLines(recruitRow, { ownerName: recruiterName, applicants: [] });
    const capacityText = Recruitment.formatRecruitCapacityText(data.min_count, data.target_count);
    const modeLabel = normalizeRecruitSelectionMode(data.selection_mode) === "lottery" ? "抽選" : "先着";
    const deadlineText = data.deadline
      ? new Date(data.deadline).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })
      : "未設定";
    const memo = data.memo || "詳細情報なし";
    const detailUrl = `${resolveSiteUrl(env)}/recruit/detail.html?id=${encodeURIComponent(data.id)}`;

    // 2. Discordへ通知 (Bot Tokenを使用するためここは直接fetch)
    await fetch(`${DISCORD_API_BASE_URL}/channels/${env.RECRUIT_CHANNEL_ID}/messages`, {
      method: "POST",
      headers: {
        "Authorization": `Bot ${env.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content: `**新規参加者募集**`,
        embeds: [{
            image: { url: scenarioImageUrl },
            title: Recruitment.buildDiscordRecruitTitle(scenarioTitle),
            description: `**【募集主】**\n- ${recruiterName}（${lines.ownerRoleLabel}）\n**【枠】**\n- ${lines.gmLine}\n- ${lines.plLine}\n**【PL人数レンジ】**\n- ${capacityText}\n**【方式】**\n- ${modeLabel}\n**【締切】**\n- ${deadlineText}\n**【メモ】**\n${memo}`,
            color: DISCORD_COLORS.recruitment,
            url: detailUrl,
        }],
        components: [
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 1,
                label: "参加希望",
                custom_id: `join_${data.id}`
              }
            ]
          }
        ]
      })
    });
  } catch (err) {
    console.error("募集通知エラー:", err);
  }
}

// ==========================================
// 募集が満員に達したかチェックし、ステータス更新＆通知を行う共通関数
// ==========================================
async function checkAndNotifyIfFulfilled(recruitmentId, env) {
  if (!recruitmentId) return;

  try {
    const { res: recruitRes, text: recruitText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.recruitments}?id=eq.${encodeURIComponent(recruitmentId)}&select=target_count,min_count,owner_player_id,owner_role,recruit_role,scenario_id,status,selection_mode,deadline`
    );

    const { res: applicantsRes, text: applicantsText } = await sbServiceFetch(
      env,
      `/rest/v1/${SUPABASE_TABLES.recruitmentApplicants}?recruitment_id=eq.${encodeURIComponent(recruitmentId)}&select=player_id,applicant_role`
    );

    if (recruitRes.ok && applicantsRes.ok) {
      const recruits = JSON.parse(recruitText);
      const applicants = JSON.parse(applicantsText);

      if (recruits.length > 0) {
        const recruit = recruits[0];
        const mode = normalizeRecruitSelectionMode(recruit.selection_mode);

        // 抽選モードは人数到達では満員にしない（締切後に抽選）。
        if (mode !== "first_come") return;

        // 再通知を防ぐため、募集中から初めて定員へ到達した場合だけ状態更新と通知を行う。
        if (recruit.status === "open" && Recruitment.isRecruitmentFulfilled(recruit, applicants)) {

          await sbServiceFetch(env, `/rest/v1/${SUPABASE_TABLES.recruitments}?id=eq.${encodeURIComponent(recruitmentId)}`, {
            method: 'PATCH',
            body: { status: "fulfilled" }
          });

          let ownerDiscordId = null;
          const { res: playerRes, text: playerText } = await sbServiceFetch(
            env,
            `/rest/v1/${SUPABASE_TABLES.players}?player_id=eq.${encodeURIComponent(recruit.owner_player_id)}&select=discord_id`
          );
          if (playerRes.ok) {
            const players = JSON.parse(playerText);
            if (players.length > 0) ownerDiscordId = players[0].discord_id;
          }

          let scenarioTitle = "未定・オリジナル";
          if (recruit.scenario_id) {
            const { res: scRes, text: scenarioText } = await sbServiceFetch(
              env,
              `/rest/v1/${SUPABASE_TABLES.scenarios}?id=eq.${encodeURIComponent(recruit.scenario_id)}&select=title`
            );
            if (scRes.ok) {
              const scData = JSON.parse(scenarioText);
              if (scData.length > 0) scenarioTitle = scData[0].title;
            }
          }

          const availableCharacters = await getCharacterList(env);
          const { customName, customAvatar } = await resolveDiscordCharacterIdentity(
            availableCharacters,
            discordCharacterDefaultAvatarUrl(env),
            env
          );

          const mention = ownerDiscordId ? `<@${ownerDiscordId}>` : `(募集主様)`;
          const capacityText = formatRecruitCapacityText(recruit.min_count, recruit.target_count);
          await sendDiscordNotification(
            `${mention}\n🎉 **募集が満員になりました！**`,
            {
              title: `✅ 募集満員：${scenarioTitle}`,
              description: `先着で定員（${capacityText}）に達したため、募集ステータスを「満員」に自動更新しました！\n詳細画面のコメント欄などで、メンバーと日程の調整を進めてください。`,
              color: DISCORD_COLORS.recruitmentFulfilled
            },
            env,
            env.DISCORD_WEBHOOK_URL,
            customName,
            customAvatar
          );
        }
      }
    }
  } catch (err) {
    console.error("満員通知エラー:", err);
  }
}