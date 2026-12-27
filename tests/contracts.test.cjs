/**
 * DB/API軽量化で既存URLや画面の描画先を失わないための静的契約テスト。
 * 外部通信を行わず、ソースに残すべき互換入口だけを固定する。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const scheduleSource = readFileSync(join(root, "js", "schedule.js"), "utf8");

test("フロント公開URLはsite-config経由で切り替え可能", () => {
  const siteConfig = readFileSync(join(root, "js", "site-config.js"), "utf8");
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  assert.match(siteConfig, /window\.FCTZS_CONFIG/);
  assert.match(siteConfig, /AUTH_REDIRECT_URL/);
  assert.match(utilsSource, /SITE_CONFIG/);
  assert.match(utilsSource, /window\.FCTZS_CONFIG/);
  assert.match(workerSource, /function resolveSiteUrl\(/);
  assert.match(workerSource, /env\?\.SITE_URL/);
});

test("Pages準備スクリプトが公開対象をdistへ切り出す", () => {
  const prepareSource = readFileSync(join(root, "scripts", "prepare-pages.mjs"), "utf8");
  assert.match(prepareSource, /FCTZS_SITE_URL/);
  assert.match(prepareSource, /COPY_DIRS/);
  assert.match(prepareSource, /appendAssetVersion/);
  assert.match(prepareSource, /ASSET_VERSION/);
  assert.doesNotMatch(prepareSource, /["']public["']/);
  assert.doesNotMatch(prepareSource, /["']worker["']/);
});

test("Workerは既存APIルートを互換入口として維持する", () => {
  const legacyRoutes = [
    "/api/interactions",
    "/api/comments",
    "/api/comments/recent",
    "/api/characters",
    "/api/character_last_session",
    "/api/character_details",
    "/api/player_profiles",
    "/api/players",
    "/api/me",
    "/api/player_availability",
    "/api/schedule_match",
    "/api/schedule_free",
    "/api/schedule_input_status",
    "/api/scenarios",
    "/api/character_scenarios",
    "/api/runs",
    "/api/recruitments",
    "/api/recruitments/draw",
    "/api/recruitment_applicants",
    "/api/sessions",
    "/api/sessions/detail",
    "/api/system_attributes",
    "/api/system_skill_bases",
    "/api/character_skill_list",
    "/api/character_attributes",
    "/api/character_status_params",
    "/api/posts",
    "/api/impressions",
    "/api/impressions/feed",
    "/api/impressions/recent",
    "/api/vote",
    "/api/vote/me",
    "/api/vote/quotes",
    "/api/vote/quotes/candidates",
    "/api/vote/quotes/ballot/me",
    "/api/vote/results",
    "/api/feedback",
    "/api/feedback/admin",
    "/api/upload",
    "/api/character_full",
    "/api/player_availability/session_block",
    "/api/session-rooms",
    "/api/session-rooms/ensure",
    "/api/session-rooms/close",
    "/api/session-rooms/switch-scene",
    "/api/session-scenes",
    "/api/session-scenes/image",
    "/api/session-messages",
    "/api/session-dice-rolls",
    "/api/session-message-documents",
    "/api/session-room-statuses"
  ];

  legacyRoutes.forEach(route => {
    assert.ok(workerSource.includes(route), `互換ルートがありません: ${route}`);
  });
});

test("WorkerはDB軽量ビューの追加APIを公開する", () => {
  const lightweightRoutes = [
    "/api/recruitment_list",
    "/api/scenario_summary",
    "/api/comments/recent/with_names",
    "/api/player_detail_summary"
  ];

  lightweightRoutes.forEach(route => {
    assert.ok(workerSource.includes(route), `軽量APIルートがありません: ${route}`);
  });
});

test("Workerは退役した一覧APIを410で明示する", () => {
  assert.match(workerSource, /RETIRED_GET_ROUTES/);
  assert.match(workerSource, /\/api\/scenario_list/);
  assert.match(workerSource, /\/api\/session_list/);
  assert.match(workerSource, /\/api\/character_details/);
  assert.match(workerSource, /status: 410/);
  assert.match(workerSource, /Use GET \/api\/scenario_summary/);
  assert.match(workerSource, /Use GET \/api\/sessions/);
  assert.match(workerSource, /character_attributes/);
  assert.match(workerSource, /character_status_params/);
});

test("Workerは汎用ステータス／パラメータAPIを公開する", () => {
  assert.match(workerSource, /characterStatusParams:\s*"character_status_params"/);
  assert.match(workerSource, /\/api\/character_status_params/);
  assert.match(workerSource, /status_params:\s*statusParams/);
});

test("WorkerはセッションルームAPIを公開する", () => {
  assert.match(workerSource, /sessionRooms:\s*"session_rooms"/);
  assert.match(workerSource, /sessionMessageSecrets:\s*"session_message_secrets"/);
  assert.match(workerSource, /sessionMessageDocuments:\s*"session_message_documents"/);
  assert.match(workerSource, /sessionRoomStatuses:\s*"session_room_statuses"/);
  assert.match(workerSource, /\/api\/session-rooms\/ensure/);
  assert.match(workerSource, /\/api\/session-rooms\/close/);
  assert.match(workerSource, /\/api\/session-rooms\/switch-scene/);
  assert.match(workerSource, /\/api\/session-dice-rolls/);
  assert.match(workerSource, /session_message_secrets/);
  assert.match(workerSource, /closeRoomsForRuns/);
});

test("Workerは詳細画面向けのID scope queryを維持する", () => {
  [
    'url.searchParams.get("ids")',
    'url.searchParams.get("participant_id")',
    'url.searchParams.get("character_id")',
    'url.searchParams.get("run_id")',
    'url.searchParams.get("run_ids")'
  ].forEach(contract => {
    assert.ok(workerSource.includes(contract), `scope queryがありません: ${contract}`);
  });
});

test("Worker一覧APIは列限定selectを使う", () => {
  [
    "CHARACTER_LIST_SELECT",
    "RUN_LIST_SELECT",
    "SESSION_LIST_SELECT",
    "PLAYER_LIST_SELECT",
    "RECRUITMENT_LIST_SELECT",
    "SCENARIO_SUMMARY_SELECT"
  ].forEach(token => {
    assert.ok(workerSource.includes(token), `列限定定数がありません: ${token}`);
  });
  assert.doesNotMatch(workerSource, /CHARACTER_LIST_SELECT = "[^"]*\bplayer,/);
  // runs テーブルに存在しないレガシー列を select に載せない。
  assert.doesNotMatch(workerSource, /RUN_LIST_SELECT = "[^"]*\bgm,/);
  assert.doesNotMatch(workerSource, /RUN_LIST_SELECT = "[^"]*\bplayers,/);
});

test("Workerは通常書込みのBearer境界とService Role内部経路を分離する", () => {
  // 通常POST/PATCH/DELETEはAuth APIでJWTを実検証し、署名検証するInteractionだけを除外する。
  assert.match(workerSource, /\["POST", "PATCH", "DELETE"\]\.includes\(request\.method\)/);
  assert.match(workerSource, /url\.pathname !== "\/api\/interactions"/);
  assert.match(workerSource, /await validateUserBearer\(request, env\)/);
  assert.match(workerSource, /async function getAuthenticatedUser\(/);
  assert.match(workerSource, /async function resolveCallerPlayerId\(/);

  // Service Role Secretは専用関数内に限定し、通常のsbFetchは利用者Bearerを引き継ぐ。
  assert.match(workerSource, /async function sbServiceFetch\(/);
  assert.match(workerSource, /env\.SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(workerSource, /const authHeader = request\?\.headers\?\.get\("Authorization"\)/);
});

test("部活外通過履歴だけはログインなしの共同編集経路を使う", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const playerDetailSource = readFileSync(join(root, "js", "player_detail.js"), "utf8");
  assert.match(workerSource, /PUBLIC_EXTERNAL_PASSED_PATH = "\/api\/player_profiles\/external_passed"/);
  assert.match(workerSource, /request\.method === "PATCH" && url\.pathname === PUBLIC_EXTERNAL_PASSED_PATH/);
  assert.match(workerSource, /external_passed_scenarios must contain at most 100 items/);
  assert.match(utilsSource, /async function apiPublicPatch\(/);
  assert.match(playerDetailSource, /Utils\.apiPublicPatch\("player_profiles\/external_passed"/);
});

test("Workerはnightreign APIを公開しない", () => {
  assert.doesNotMatch(workerSource, /nightreign/i);
});

test("Workerは所有者フィールドをサーバー側で解決する", () => {
  assert.match(workerSource, /owner_player_id: callerPlayerId/);
  assert.match(workerSource, /player_id: callerPlayerId/);
  assert.match(workerSource, /\/api\/player_availability\/session_block/);
  assert.match(workerSource, /R2_MAX_UPLOAD_BYTES/);
  assert.match(workerSource, /resolveDiscordWebhookUrl/);
});

test("予定一日占有はSupabase直書きせずWorker経由である", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  assert.match(utilsSource, /player_availability\/session_block/);
  assert.doesNotMatch(
    utilsSource,
    /syncSchedulesForFullDay[\s\S]*?\.from\(\s*['"]player_availability['"]\s*\)/
  );
});

test("R2 uploadはSupabase Auth検証後だけ書き込む", () => {
  assert.match(workerSource, /async function validateUserBearer\(request, env\)/);
  assert.match(workerSource, /`\$\{env\.SUPABASE_URL\}\/auth\/v1\/user`/);
  assert.match(workerSource, /apikey: env\.SUPABASE_ANON_KEY/);
  assert.match(workerSource, /if \(!await validateUserBearer\(request, env\)\)/);

  const authCheckIndex = workerSource.indexOf("if (!await validateUserBearer(request, env))");
  const r2PutIndex = workerSource.indexOf("await env.R2_BUCKET.put");
  assert.ok(authCheckIndex >= 0 && authCheckIndex < r2PutIndex, "Auth検証はR2 putより前である必要があります");
});

test("R2 uploadは差し替え時にreplace_urlから旧オブジェクトを削除する", () => {
  assert.match(workerSource, /function r2ObjectKeyFromPublicUrl/);
  assert.match(workerSource, /async function deleteReplacedR2Object/);
  assert.match(workerSource, /formData\.get\("replace_url"\)/);
  assert.match(workerSource, /await env\.R2_BUCKET\.delete\(key\)/);
  assert.match(workerSource, /_default\//);

  const detailChar = readFileSync(join(root, "js", "character_detail.js"), "utf8");
  const detailScen = readFileSync(join(root, "js", "scenario_detail.js"), "utf8");
  assert.match(detailChar, /replaceUrl:\s*currentCharData\.image_url/);
  assert.match(detailScen, /replaceUrl:\s*currentScenarioImageUrl/);
});

test("GET /api/runs は junction から membership を組み立てる", () => {
  assert.match(workerSource, /async function hydrateRunsMembershipFromJunctions/);
  assert.match(workerSource, /SUPABASE_TABLES\.runPlayers/);
  assert.match(workerSource, /SUPABASE_TABLES\.runCharacters/);
  assert.match(workerSource, /fetchRunIdsByPlayer/);
  assert.match(workerSource, /fetchRunIdsByCharacter/);
  assert.match(workerSource, /hydrateRunsMembershipFromJunctions\(env, request, runs\)/);
  assert.doesNotMatch(workerSource, /player_ids\.cs\./);
  assert.doesNotMatch(workerSource, /characters=cs\./);
  assert.doesNotMatch(
    workerSource,
    /RUN_LIST_SELECT = "[^"]*player_ids/,
    "一覧 select に配列列を含めない"
  );
  assert.doesNotMatch(
    workerSource,
    /RUN_LIST_SELECT = "[^"]*characters/,
    "一覧 select に配列列を含めない"
  );
});

test("卓のPOST/PATCHはjunction明示洗替のみ行い配列列へは書かない", () => {
  assert.match(workerSource, /function normalizeIdList\(/);
  assert.match(workerSource, /async function replaceRunPlayers\(/);
  assert.match(workerSource, /async function replaceRunCharacters\(/);
  assert.match(workerSource, /stripMembershipFromRunPayload/);
  assert.match(workerSource, /replaceMembershipFromBody/);
  assert.doesNotMatch(workerSource, /applyNormalizedMembershipToPayload/);
});

test("卓メンバー判定はjunctionのみで行う", () => {
  assert.match(workerSource, /async function fetchPlayerIdsByRunIds\(/);
  assert.match(workerSource, /function resolveRunPlayerIds\(/);
  assert.match(workerSource, /resolveRunPlayerIds\(run, playersByRun\)/);
  assert.match(workerSource, /junction のみ（配列フォールバックなし）/);
});

test("作成画面のuploadは認証付き共通APIへ統一される", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  assert.match(utilsSource, /async function uploadImageAsWebp\(/);
  assert.match(utilsSource, /apiUpload\(/);
  ["character_create.js", "scenario_create.js", "session_create.js"].forEach(file => {
    const source = readFileSync(join(root, "js", file), "utf8");
    assert.match(source, /Utils\.uploadImageAsWebp\(/, `${file} がUtils.uploadImageAsWebpを使用していません`);
    assert.doesNotMatch(source, /fetch\(`\$\{API_BASE\}\/api\/upload`/, `${file} にraw upload fetchが残っています`);
  });
});

test("スケジュールカレンダーは卓タイトルを優先表示する", () => {
  const source = readFileSync(join(root, "js", "schedule.js"), "utf8");
  assert.match(source, /getEventTitle:\s*session\s*=>/);
  assert.match(source, /runTitle/);
  assert.match(source, /sessionTitle/);
  assert.match(source, /allRunsById/);
});

test("ログイン本人解決は /api/me で行う", () => {
  assert.match(workerSource, /\/api\/me/);
  assert.match(workerSource, /\/api\/me\/link/);
  assert.match(workerSource, /resolveCallerPlayerId/);
  assert.match(workerSource, /resolveDiscordIdForRequest/);
  assert.match(workerSource, /listClaimablePlayers/);
  assert.match(workerSource, /claimable_players/);
  assert.match(workerSource, /fetchAuthAdminUser/);
  assert.match(workerSource, /fetchDiscordIdWithProviderToken/);
  assert.match(workerSource, /X-Discord-Provider-Token/);
  const homeSource = readFileSync(join(root, "js", "home.js"), "utf8");
  assert.match(homeSource, /apiGet\("me"/);
  assert.match(homeSource, /apiPost\("me\/link"/);
  assert.match(homeSource, /resolveDiscordIdForCurrentSession/);
  assert.match(homeSource, /provider_token/);
  assert.match(homeSource, /populatePlayerLinkClaimSelect/);
});

test("主要作成の成功時に管理者向けDiscord通知を送る", () => {
  assert.match(workerSource, /async function notifyAdminOfCreate\(/);
  assert.match(workerSource, /function scheduleCreateNotify\(/);
  assert.match(workerSource, /CREATE_NOTIFY_PLAYER_ID/);
  assert.match(workerSource, /kindLabel: "キャラクター"/);
  assert.match(workerSource, /kindLabel: "シナリオ"/);
  assert.match(workerSource, /kindLabel: "卓"/);
  assert.match(workerSource, /kindLabel: "セッション"/);
  assert.match(workerSource, /kindLabel: "募集"/);
  assert.match(workerSource, /kindLabel: "なりきりチャット"/);
  assert.match(workerSource, /kindLabel: "感想"/);
  assert.match(workerSource, /DISCORD_USE_TEST_WEBHOOK/);
});

test("卓membershipと最終セッションはService Roleで読む", () => {
  assert.match(workerSource, /hydrateRunsMembershipFromJunctions/);
  assert.match(workerSource, /公開 SELECT の RLS で junction が空に見えることがあるため Service Role で読む/);
  assert.match(workerSource, /\/api\/character_last_session/);
  assert.match(workerSource, /SUPABASE_TABLES\.characterLastSession/);
  assert.match(workerSource, /select=character_id,last_session_start/);
});

test("キャラ一覧の最終セッションはビューと卓参加の両方をマージする", () => {
  const source = readFileSync(join(root, "js", "character.js"), "utf8");
  assert.match(source, /apiGet\("character_last_session"\)/);
  assert.match(source, /apiGet\("runs"\)/);
  assert.match(source, /apiGet\("sessions"\)/);
  assert.match(source, /function parseSessionTime\(/);
  const viewCall = source.indexOf('apiGet("character_last_session")');
  const runsCall = source.indexOf('apiGet("runs")');
  assert.ok(viewCall >= 0 && runsCall > viewCall, "runs 補完は character_last_session の後である必要がある");
});

test("履歴同期は卓参加者のcharacterだけをService Roleで追加する", () => {
  assert.match(workerSource, /const allowedPlayerIds = new Set/);
  assert.match(workerSource, /select=id,player_id&id=in\./);
  assert.match(workerSource, /allowedPlayerIds\.has\(String\(character\.player_id\)\)/);
  assert.match(workerSource, /const rejectedCount = characterIds\.length - validCharacterIds\.size/);
});

test("予定比較は最新リクエストだけを画面状態へ反映する", () => {
  assert.match(scheduleSource, /const comparisonRequestToken = Utils\.createLatestRequestToken\(\)/);
  assert.match(scheduleSource, /const requestToken = comparisonRequestToken\.issue\(\)/);
  const guardIndex = scheduleSource.indexOf("if (!comparisonRequestToken.isLatest(requestToken)) return false;");
  const assignmentIndex = scheduleSource.indexOf("comparisonData = nextComparisonData;");
  assert.ok(guardIndex >= 0 && guardIndex < assignmentIndex, "古い応答の破棄は状態更新より前である必要があります");
});

test("空き予定は日本時間の毎月1日に2か月前の月末以前を削除する", () => {
  assert.match(workerSource, /async function deleteOldPlayerAvailability\(/);
  assert.match(workerSource, /await deleteOldPlayerAvailability\(env\)/);
  assert.match(workerSource, /function playerAvailabilityRetentionCutoffYmd\(/);
  assert.match(workerSource, /if \(day !== 1\) return;/);
  assert.match(workerSource, /target_date=lte\.\$\{cutoff\}/);
  assert.match(workerSource, /Date\.UTC\(year, month - 2, 0\)/);

  const cutoffFromTokyo = iso => {
    const ymd = new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
    const [year, month] = ymd.split("-").map(Number);
    const cutoff = new Date(Date.UTC(year, month - 2, 0));
    const y = cutoff.getUTCFullYear();
    const m = String(cutoff.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cutoff.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  assert.equal(cutoffFromTokyo("2026-11-01T03:00:00.000Z"), "2026-09-30");
  assert.equal(cutoffFromTokyo("2026-01-01T03:00:00.000Z"), "2025-11-30");
});

test("入力状況は表示月の未入力／入力済／入力完了を集計する", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const scheduleHtml = readFileSync(join(root, "schedule", "index.html"), "utf8");
  assert.match(workerSource, /url\.pathname === "\/api\/schedule_input_status"/);
  assert.match(workerSource, /start_date and end_date must cover the whole month/);
  assert.match(workerSource, /player_ids must contain 1 to 100 values/);
  assert.match(utilsSource, /function aggregateScheduleInputStatus\(/);
  assert.match(utilsSource, /status = "partial"/);
  assert.match(utilsSource, /status = "complete"/);
  assert.match(scheduleSource, /schedule_input_status\?start_date=/);
  assert.match(scheduleSource, /INPUT_STATUS_LABELS/);
  assert.match(scheduleHtml, /id="input-status-btn"/);
  assert.match(scheduleHtml, /id="schedule-input-status"/);
});

test("予定照合は none を不可ではなく未入力として扱う", () => {
  assert.doesNotMatch(workerSource, /statuses\.includes\("ng"\) \|\| statuses\.includes\("none"\)/);
  assert.match(workerSource, /const entered = statuses\.filter\(status => status === "ok" \|\| status === "maybe" \|\| status === "ng"\)/);
  assert.match(workerSource, /const unsetCount = playerIds\.length - entered\.length/);
});


test("特定日の空き一覧はゲストGETと最新リクエストだけを画面へ反映する", () => {
  assert.match(workerSource, /url\.pathname === "\/api\/schedule_free"/);
  assert.match(workerSource, /valid date required/);
  assert.match(workerSource, /both_ok: afternoon\.ok\.filter/);
  assert.match(scheduleSource, /const freePlayersRequestToken = Utils\.createLatestRequestToken\(\)/);
  assert.match(scheduleSource, /schedule_free\?date=/);
  assert.match(scheduleSource, /Utils\.aggregateScheduleFree/);
  const guardIndex = scheduleSource.indexOf("if (!freePlayersRequestToken.isLatest(requestToken)) return false;");
  const renderIndex = scheduleSource.indexOf("renderFreePlayersResult(data);");
  assert.ok(guardIndex >= 0 && guardIndex < renderIndex, "古い空き一覧応答の破棄は描画より前である必要があります");
});

test("年末投票ページはナビからリンクせず、トップの赤帯からリンクする", () => {
  const headerSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const headerStart = headerSource.indexOf("const links = [");
  const headerEnd = headerSource.indexOf("];", headerStart);
  const headerLinks = headerSource.slice(headerStart, headerEnd);
  assert.doesNotMatch(headerLinks, /vote/);
  const home = readFileSync(join(root, "index.html"), "utf8");
  assert.match(home, /href=["'][^"']*vote\//);
  assert.match(readFileSync(join(root, "scripts", "prepare-pages.mjs"), "utf8"), /["']vote["']/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/me"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/quotes"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/quotes\/candidates"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/quotes\/ballot\/me"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/results"/);
  assert.match(workerSource, /url\.pathname === "\/api\/vote\/quotes\/ballot"/);
  assert.match(workerSource, /must contain at most \$\{VOTE_ID_COUNT\} distinct ids/);
  assert.match(readFileSync(join(root, "js", "vote.js"), "utf8"), /キャラクターかシナリオを1つ以上選んでください/);
  assert.doesNotMatch(readFileSync(join(root, "vote", "index.html"), "utf8"), /それぞれ3つ選び/);
});

test("感想のGETはゲスト閲覧可能で通過者フィルタしない", () => {
  const getImpressionsStart = workerSource.indexOf('url.pathname === "/api/impressions"');
  const getFeedStart = workerSource.indexOf('url.pathname === "/api/impressions/feed"');
  const getRecentStart = workerSource.indexOf('url.pathname === "/api/impressions/recent"');
  const getImpressions = workerSource.slice(getImpressionsStart, getFeedStart);
  const getFeed = workerSource.slice(getFeedStart, getRecentStart);
  assert.doesNotMatch(getImpressions, /Player mapping required/);
  assert.doesNotMatch(getFeed, /Player mapping required/);
  assert.match(getImpressions, /can_view_all: true/);
  assert.match(getFeed, /can_view_all: true/);
  const impressionsJs = readFileSync(join(root, "js", "impressions.js"), "utf8");
  const impressionsPage = readFileSync(join(root, "js", "impressions-page.js"), "utf8");
  assert.match(impressionsJs, /閲覧は公開です/);
  assert.doesNotMatch(impressionsPage, /未通過シナリオの他者投稿は見えません/);
});

test("マップ作成ツールがToolsから開ける", () => {
  const hub = readFileSync(join(root, "tools", "index.html"), "utf8");
  assert.match(hub, /map-maker\.html/);
  const html = readFileSync(join(root, "tools", "map-maker.html"), "utf8");
  assert.match(html, /id="map-canvas"/);
  assert.match(html, /tools-map-maker\.js/);
  const source = readFileSync(join(root, "js", "tools-map-maker.js"), "utf8");
  assert.match(source, /downloadCanvasPng/);
  assert.match(source, /chair/);
  assert.match(source, /desk/);
  assert.match(source, /shelf/);
  assert.match(source, /bed/);
  assert.match(html, /data-tool="wall-thin"/);
  assert.match(html, /id="map-text-input"/);
  assert.match(source, /wall-thin/);
  assert.match(source, /type === "text"/);
});

test("トップ新着感想はネタバレ本文を返さず当該ページへ誘導する", () => {
  assert.match(workerSource, /url\.pathname === "\/api\/impressions\/recent"/);
  assert.match(workerSource, /body: isSpoiler \? null :/);
  const source = readFileSync(join(root, "js", "top_impressions.js"), "utf8");
  assert.match(source, /ネタバレを含む感想です/);
  assert.match(source, /impressions\/recent/);
  assert.doesNotMatch(source, /impressions\/feed/);
  const html = readFileSync(join(root, "index.html"), "utf8");
  assert.match(html, /id="top-impressions-root"/);
  assert.match(html, /TopImpressions\.mount\("top-impressions-root"\)/);
});

test("募集削除は応募行を直接削除せずFK CASCADEへ任せる", () => {
  const source = readFileSync(join(root, "js", "recruit_detail.js"), "utf8");
  const deleteHandlerStart = source.indexOf('// 募集の削除ボタン');
  const extendHandlerStart = source.indexOf('// 募集の延長ボタン');
  const deleteHandler = source.slice(deleteHandlerStart, extendHandlerStart);
  assert.match(deleteHandler, /apiDelete\("recruitments"/);
  assert.doesNotMatch(deleteHandler, /apiDelete\("recruitment_applicants"/);
});

test("キャラクターとシナリオの新規登録にソード・ワールド2.5がある", () => {
  const characterCreate = readFileSync(join(root, "character", "create.html"), "utf8");
  const scenarioCreate = readFileSync(join(root, "scenarios", "create.html"), "utf8");
  const scenarioDetail = readFileSync(join(root, "scenarios", "detail.html"), "utf8");
  const playerDetail = readFileSync(join(root, "player", "detail.html"), "utf8");
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const scenarioCreateJs = readFileSync(join(root, "js", "scenario_create.js"), "utf8");
  const characterCreateJs = readFileSync(join(root, "js", "character_create.js"), "utf8");
  assert.match(characterCreate, /<option value="SW2\.5">ソード・ワールド2\.5<\/option>/);
  assert.match(scenarioCreate, /<option value="SW2\.5">ソード・ワールド2\.5<\/option>/);
  assert.match(scenarioDetail, /<option value="SW2\.5">ソード・ワールド2\.5<\/option>/);
  assert.match(playerDetail, /<option value="SW2\.5">ソード・ワールド2\.5<\/option>/);
  assert.match(utilsSource, /value: "SW2\.5", label: "ソード・ワールド2\.5"/);
  assert.match(utilsSource, /function fillSystemSelect\(/);
  assert.match(scenarioCreateJs, /Utils\.fillSystemSelect\(/);
  assert.match(characterCreateJs, /Utils\.fillSystemSelect\(/);
});

test("新規登録のシステム選択肢にマーダーミステリー（MMG）がある", () => {
  const characterCreate = readFileSync(join(root, "character", "create.html"), "utf8");
  const scenarioCreate = readFileSync(join(root, "scenarios", "create.html"), "utf8");
  const scenarioDetail = readFileSync(join(root, "scenarios", "detail.html"), "utf8");
  const playerDetail = readFileSync(join(root, "player", "detail.html"), "utf8");
  const characterDetail = readFileSync(join(root, "character", "detail.html"), "utf8");
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const scenarioCreateJs = readFileSync(join(root, "js", "scenario_create.js"), "utf8");
  const characterCreateJs = readFileSync(join(root, "js", "character_create.js"), "utf8");
  // プルダウンの正本は SYSTEM_SELECT_OPTIONS（fillSystemSelect が HTML を上書きする）
  assert.match(utilsSource, /value: "MMG", label: "マーダーミステリー"/);
  assert.match(utilsSource, /MMG: "マーダーミステリー"/);
  assert.match(characterCreateJs, /Utils\.fillSystemSelect\(/);
  assert.match(scenarioCreateJs, /Utils\.fillSystemSelect\(/);
  assert.match(characterCreate, /<option value="MMG">マーダーミステリー<\/option>/);
  assert.match(scenarioCreate, /<option value="MMG">マーダーミステリー<\/option>/);
  assert.match(scenarioDetail, /<option value="MMG">マーダーミステリー<\/option>/);
  assert.match(playerDetail, /<option value="MMG">マーダーミステリー<\/option>/);
  assert.match(characterDetail, /<option value="MMG">マーダーミステリー<\/option>/);
});

test("一覧のシステム絞り込みはキャラクターと同じ表示名を使う", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  const characterSource = readFileSync(join(root, "js", "character.js"), "utf8");
  const scenarioSource = readFileSync(join(root, "js", "scenarios.js"), "utf8");
  const sessionSource = readFileSync(join(root, "js", "sessions.js"), "utf8");
  const characterDetailSource = readFileSync(join(root, "js", "character_detail.js"), "utf8");
  const scenarioDetailSource = readFileSync(join(root, "js", "scenario_detail.js"), "utf8");
  const playerDetailSource = readFileSync(join(root, "js", "player_detail.js"), "utf8");
  const voteSource = readFileSync(join(root, "js", "vote.js"), "utf8");
  assert.match(utilsSource, /function systemDisplayName\(/);
  assert.match(utilsSource, /CoC6: "クトゥルフ神話TRPG"/);
  assert.match(utilsSource, /CoC7: "新クトゥルフ神話TRPG"/);
  assert.match(utilsSource, /"SW2\.5": "ソード・ワールド2\.5"/);
  assert.match(utilsSource, /MMG: "マーダーミステリー"/);
  assert.match(characterSource, /Utils\.systemDisplayName\(sys\)/);
  assert.match(characterSource, /Utils\.systemDisplayName\(c\.system\)/);
  assert.match(scenarioSource, /Utils\.systemDisplayName\(sys\)/);
  assert.match(scenarioSource, /Utils\.systemDisplayName\(s\.system\)/);
  assert.match(sessionSource, /Utils\.systemDisplayName\(sys\)/);
  assert.match(characterDetailSource, /Utils\.systemDisplayName\(c\.system\)/);
  assert.match(scenarioDetailSource, /Utils\.systemDisplayName\(scenario\.system\)/);
  assert.match(playerDetailSource, /Utils\.systemDisplayName\(c\.system\)/);
  assert.match(voteSource, /Utils\.systemDisplayName\(item\.system\)/);
});

test("セッション履歴の編集は配信URLの現在値をフォームへ入れる", () => {
  const sessionDetailSource = readFileSync(join(root, "js", "session_detail.js"), "utf8");
  assert.match(sessionDetailSource, /currentRunSessions/);
  assert.match(sessionDetailSource, /form\.stream_url\.value = session\?\.stream_url/);
  assert.doesNotMatch(
    sessionDetailSource,
    /form\.stream_url\.value = btn\.dataset\.stream_url/
  );
});

test("主要画面のDOM描画先は維持される", () => {
  const contracts = {
    "index.html": ["guest-dashboard", "member-dashboard", "home-calendar-grid", "my-style-matches", "top-comments-root", "top-impressions-root"],
    "character/detail.html": ["character-detail", "comments-root"],
    "scenarios/detail.html": ["scenario-detail", "comments-root", "scenario-play-create-modal", "scenario-play-choice-modal"],
    "sessions/detail.html": ["session-detail", "comments-root"],
    "recruit/index.html": ["recruit-list-container"],
    "impressions/index.html": ["impressions-list", "impressions-form-root"],
    "vote/index.html": ["vote-main", "vote-character-list", "vote-scenario-list", "vote-quote-form", "vote-npc-scenario", "vote-npc-name"],
    "player/detail.html": ["player-detail-root", "availability-modal"],
    "schedule/index.html": ["calendar-grid", "compare-modal", "free-players-modal", "free-players-btn", "free-players-date", "free-players-result", "compare-btn"],
    "recruit/detail.html": ["recruit-detail-root", "edit-recruit-modal", "edit-recruit-form", "apply-role-modal"],
    "sessions/create.html": ["character-search", "extra-player-select", "btn-add-extra-player"]
  };

  Object.entries(contracts).forEach(([path, ids]) => {
    const html = readFileSync(join(root, path), "utf8");
    ids.forEach(id => assert.ok(html.includes(`id="${id}"`), `${path} #${id}`));
  });
});

test("ログインは同じ画面へ戻り、保存後は全画面再読込しない", () => {
  const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
  assert.match(utilsSource, /fctzs_auth_return_path/);
  assert.match(utilsSource, /function rememberAuthReturnPath/);
  assert.match(utilsSource, /function redirectIfAuthReturn/);
  assert.match(utilsSource, /rememberAuthReturnPath\(\)/);
  [
    "js/session_detail.js",
    "js/character_detail.js",
    "js/scenario_detail.js",
    "js/player_detail.js",
    "js/recruit_detail.js"
  ].forEach(path => {
    assert.doesNotMatch(readFileSync(join(root, path), "utf8"), /location\.reload\(/);
  });
});

test("編集ボタンは絵文字ではなく編集と表示する", () => {
  assert.match(readFileSync(join(root, "js", "session_detail.js"), "utf8"), />編集<\/button>/);
  assert.match(readFileSync(join(root, "js", "character_detail.js"), "utf8"), />編集<\/button>/);
  assert.match(readFileSync(join(root, "js", "scenario_detail.js"), "utf8"), />編集<\/button>/);
  assert.match(readFileSync(join(root, "js", "player_detail.js"), "utf8"), />編集<\/button>/);
});

test("投票は検索先行でNPC自由欄を保存できる", () => {
  const voteSource = readFileSync(join(root, "js", "vote.js"), "utf8");
  const voteHtml = readFileSync(join(root, "vote", "index.html"), "utf8");
  assert.match(voteSource, /名前を入力すると候補が出ます/);
  assert.match(voteSource, /npc_scenario/);
  assert.match(voteSource, /npc_name/);
  assert.match(voteHtml, /任意です。空のままでも投票を保存できます/);
  assert.match(workerSource, /npc_scenario: npcScenario\.value/);
  assert.match(workerSource, /function parseOptionalVoteText/);
});

test("スケジュール前面操作は比較まで出しカレンダーは幅に合わせて縮む", () => {
  const scheduleHtml = readFileSync(join(root, "schedule", "index.html"), "utf8");
  const primaryStart = scheduleHtml.indexOf("calendar-toolbar-primary");
  const primaryEnd = scheduleHtml.indexOf("</div>", primaryStart);
  const primary = scheduleHtml.slice(primaryStart, primaryEnd);
  assert.match(primary, /compare-btn/);
  assert.doesNotMatch(primary, /input-status-btn/);
  assert.doesNotMatch(primary, /btn-add-session/);
  const more = scheduleHtml.slice(scheduleHtml.indexOf("calendar-toolbar-more"));
  assert.match(more, /input-status-btn/);
  const css = readFileSync(join(root, "css", "style.css"), "utf8");
  assert.match(css, /\.calendar-wrapper \{[\s\S]*width: 100%/);
  assert.match(css, /\.schedule-page \.calendar-cell/);
});

test("卓作成はキャラ検索先行で追加PLはタグ追加できる", () => {
  const createHtml = readFileSync(join(root, "sessions", "create.html"), "utf8");
  const createJs = readFileSync(join(root, "js", "session_create.js"), "utf8");
  assert.match(createHtml, /character-search/);
  assert.doesNotMatch(createHtml, /Ctrl\+クリック/);
  assert.match(createJs, /selectedCharIds/);
  assert.match(createJs, /extraPlayerIds/);
  assert.match(createJs, /名前を入力すると候補が出ます/);
  assert.match(createHtml, /name="create_discord_channel"/);
  assert.match(createJs, /create_discord_channel/);
});

test("キャラ一覧は入力のたびに絞り、詳細でシステムを変えられる", () => {
  const listHtml = readFileSync(join(root, "character", "index.html"), "utf8");
  const listJs = readFileSync(join(root, "js", "character.js"), "utf8");
  const detailHtml = readFileSync(join(root, "character", "detail.html"), "utf8");
  const detailJs = readFileSync(join(root, "js", "character_detail.js"), "utf8");
  assert.doesNotMatch(listHtml, /search-button/);
  assert.match(listJs, /addEventListener\("input", runKeywordFilter\)/);
  assert.match(detailHtml, /edit-character-system/);
  assert.match(detailJs, /system: fd\.get\("system"\)/);
});

test("募集は公開後も編集でき、なりチャはPL名とキャラ名で選ぶ", () => {
  const recruitJs = readFileSync(join(root, "js", "recruit_detail.js"), "utf8");
  const bbsHtml = readFileSync(join(root, "bbs", "index.html"), "utf8");
  const bbsJs = readFileSync(join(root, "js", "bbs.js"), "utf8");
  assert.match(recruitJs, /btn-edit-recruit/);
  assert.match(recruitJs, /募集内容を更新しました/);
  assert.doesNotMatch(bbsHtml, /bbs-player/);
  assert.match(bbsJs, /PL名 \/ キャラ名/);
});
