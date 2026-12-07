/**
 * Issue #10 §8 受け入れ: シーン画像 R2 アップロードの純粋ロジックと配線。
 * 外部 API / 実 R2 / 実 DB には接続しない。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SR = require("../worker/session-room.cjs");
const SRA = require("../worker/session-room-api.cjs");

const root = join(__dirname, "..");
const workerSource = readFileSync(join(root, "worker", "index.js"), "utf8");
const apiSource = readFileSync(join(root, "worker", "session-room-api.cjs"), "utf8");
const roomSource = readFileSync(join(root, "worker", "session-room.cjs"), "utf8");
const utilsSource = readFileSync(join(root, "js", "utils.js"), "utf8");
const contractSource = readFileSync(join(root, "docs", "api-contract.md"), "utf8");

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const SCENE_ID = "22222222-2222-4222-8222-222222222222";
const R2_BASE = "https://pub-example.r2.dev";

test("キー命名: scenes/<room>/<scene>/<uuid>.<ext>。JPEG は .jpg。差し替えでも新 UUID", () => {
  const key1 = SR.buildSceneImageKey(ROOM_ID, SCENE_ID, ".png", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(key1, `scenes/${ROOM_ID}/${SCENE_ID}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`);

  const keyJpg = SR.buildSceneImageKey(ROOM_ID, SCENE_ID, ".jpeg", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  assert.equal(keyJpg, `scenes/${ROOM_ID}/${SCENE_ID}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`);

  const key2 = SR.buildSceneImageKey(ROOM_ID, SCENE_ID, ".png", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  assert.notEqual(key1, key2);
  assert.equal(SR.buildSceneImageKey("", SCENE_ID, ".png", "x"), null);
  assert.equal(SR.buildSceneImageKey(ROOM_ID, SCENE_ID, ".gif", "x"), null);
});

test("検証: PNG/JPEG/WebP のみ。GIF・MIME矛盾は 400。10MB 超は 413。寸法は見ない", () => {
  assert.equal(SR.SCENE_IMAGE_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(SR.SCENE_IMAGE_MAX_SIDE, 2560);

  const okPng = SR.validateSceneImageFile({
    name: "map.PNG",
    type: "image/png",
    size: 1024
  });
  assert.equal(okPng.ok, true);
  assert.equal(okPng.ext, ".png");
  assert.equal(okPng.contentType, "image/png");

  const okEmptyMime = SR.validateSceneImageFile({
    name: "bg.webp",
    type: "",
    size: 10
  });
  assert.equal(okEmptyMime.ok, true);
  assert.equal(okEmptyMime.contentType, "image/webp");

  const gif = SR.validateSceneImageFile({ name: "a.gif", type: "image/gif", size: 10 });
  assert.equal(gif.ok, false);
  assert.equal(gif.status, 400);

  const mismatch = SR.validateSceneImageFile({
    name: "a.png",
    type: "image/gif",
    size: 10
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 400);

  const text = SR.validateSceneImageFile({ name: "a.txt", type: "text/plain", size: 10 });
  assert.equal(text.ok, false);
  assert.equal(text.status, 400);

  const tooBig = SR.validateSceneImageFile({
    name: "big.png",
    type: "image/png",
    size: SR.SCENE_IMAGE_MAX_BYTES + 1
  });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.error, "File too large");

  // 寸法フィールドは検証対象外（存在しても無視）
  const hugeDims = SR.validateSceneImageFile({
    name: "wide.jpg",
    type: "image/jpeg",
    size: 100,
    width: 99999,
    height: 99999
  });
  assert.equal(hugeDims.ok, true);
  assert.equal(hugeDims.ext, ".jpg");
});

test("安全キーと image_url 組み立て。PL フィルタは他シーンのキーを落とす", () => {
  assert.equal(SR.isSafeSceneImageKey(`scenes/${ROOM_ID}/${SCENE_ID}/u.png`), true);
  assert.equal(SR.isSafeSceneImageKey("character/u.png"), false);
  assert.equal(SR.isSafeSceneImageKey("scenes/../etc/passwd"), false);

  const url = SR.sceneImageUrlFromKey(`scenes/${ROOM_ID}/${SCENE_ID}/u.png`, R2_BASE);
  assert.equal(url, `${R2_BASE}/scenes/${ROOM_ID}/${SCENE_ID}/u.png`);

  const scenes = [
    { id: "s1", name: "本編", image_key: "scenes/r/s1/a.webp" },
    { id: "s2", name: "書斎", image_key: "scenes/r/s2/b.webp" }
  ];
  const forPl = SR.presentScenesWithImageUrl(
    SR.filterScenesForViewer(scenes, "s1", false),
    R2_BASE
  );
  const payload = JSON.stringify(forPl);
  assert.equal(forPl.length, 1);
  assert.match(payload, /scenes\/r\/s1\/a\.webp/);
  assert.doesNotMatch(payload, /scenes\/r\/s2\/b\.webp/);
  assert.equal(forPl[0].image_url, `${R2_BASE}/scenes/r/s1/a.webp`);

  const forGm = SR.presentScenesWithImageUrl(
    SR.filterScenesForViewer(scenes, "s1", true),
    R2_BASE
  );
  assert.equal(forGm.length, 2);
  assert.ok(forGm.every((s) => typeof s.image_url === "string"));
});

test("差し替え: DB 成功後に旧キー削除。DB 失敗時は新オブジェクトを巻き戻す", async () => {
  const scene = {
    id: SCENE_ID,
    room_id: ROOM_ID,
    image_key: `scenes/${ROOM_ID}/${SCENE_ID}/old.png`
  };
  const newKey = `scenes/${ROOM_ID}/${SCENE_ID}/new.png`;
  const deleted = [];
  const putKeys = [];

  const okFetch = async (_env, path, opts = {}) => {
    assert.match(path, /session_scenes/);
    assert.equal(opts.method, "PATCH");
    assert.equal(opts.body.image_key, newKey);
    return {
      res: { ok: true, status: 200 },
      text: JSON.stringify([{ ...scene, image_key: newKey }])
    };
  };

  const ok = await SRA.replaceSceneImage(okFetch, {}, { sessionScenes: "session_scenes" }, {
    scene,
    newKey,
    body: "bytes",
    contentType: "image/png",
    r2Bucket: { put() {}, delete() {} },
    putFn: async (key) => { putKeys.push(key); },
    deleteFn: async (key) => { deleted.push(key); }
  });
  assert.equal(ok.error, undefined);
  assert.deepEqual(putKeys, [newKey]);
  assert.deepEqual(deleted, [scene.image_key]);
  assert.equal(ok.image_key, newKey);

  const rolledBack = [];
  const failFetch = async () => ({
    res: { ok: false, status: 500 },
    text: "db boom"
  });
  const fail = await SRA.replaceSceneImage(failFetch, {}, { sessionScenes: "session_scenes" }, {
    scene,
    newKey: `scenes/${ROOM_ID}/${SCENE_ID}/orphan.png`,
    body: "bytes",
    contentType: "image/png",
    r2Bucket: { put() {}, delete() {} },
    putFn: async () => {},
    deleteFn: async (key) => { rolledBack.push(key); }
  });
  assert.ok(fail.error);
  assert.equal(fail.error.status, 500);
  assert.deepEqual(rolledBack, [`scenes/${ROOM_ID}/${SCENE_ID}/orphan.png`]);
});

test("取り外し: DB を NULL にしてから旧オブジェクト削除。DB 失敗時は R2 を触らない", async () => {
  const scene = {
    id: SCENE_ID,
    room_id: ROOM_ID,
    image_key: `scenes/${ROOM_ID}/${SCENE_ID}/keep.png`
  };
  const deleted = [];
  const okFetch = async (_env, _path, opts = {}) => {
    assert.equal(opts.body.image_key, null);
    return {
      res: { ok: true, status: 200 },
      text: JSON.stringify([{ ...scene, image_key: null }])
    };
  };
  const cleared = await SRA.clearSceneImage(okFetch, {}, { sessionScenes: "session_scenes" }, {
    scene,
    r2Bucket: { delete() {} },
    deleteFn: async (key) => { deleted.push(key); }
  });
  assert.equal(cleared.image_key, null);
  assert.deepEqual(deleted, [scene.image_key]);

  const noDelete = [];
  const failFetch = async () => ({ res: { ok: false, status: 503 }, text: "fail" });
  const fail = await SRA.clearSceneImage(failFetch, {}, { sessionScenes: "session_scenes" }, {
    scene,
    r2Bucket: { delete() {} },
    deleteFn: async (key) => { noDelete.push(key); }
  });
  assert.ok(fail.error);
  assert.deepEqual(noDelete, []);
});

test("権限マトリクス: edit_scenes は GM のみ。閉室・done は書込不可", () => {
  assert.equal(SR.roleCan("gm", "edit_scenes"), true);
  assert.equal(SR.roleCan("pl", "edit_scenes"), false);
  assert.equal(SR.roleCan(null, "edit_scenes"), false);
  assert.equal(SR.isRoomWritable({ status: "open" }, { status: "active" }), true);
  assert.equal(SR.isRoomWritable({ status: "closed" }, { status: "active" }), false);
  assert.equal(SR.isRoomWritable({ status: "open" }, { status: "done" }), false);
});

test("Worker 配線: 専用エンドポイント・認可順・シーン削除後の R2 削除・汎用 upload 非流用", () => {
  assert.match(workerSource, /\/api\/session-scenes\/image/);
  assert.match(workerSource, /validateSceneImageFile/);
  assert.match(workerSource, /replaceSceneImage/);
  assert.match(workerSource, /clearSceneImage/);
  assert.match(workerSource, /deleteSceneImageObject/);
  assert.match(workerSource, /buildSceneImageKey/);
  assert.match(roomSource, /scenes\/\$\{rid\}\/\$\{sid\}\/\$\{oid\}/);

  // 認可・open 判定がファイル検証より先（専用ハンドラ内の出現順）
  const handlerStart = workerSource.indexOf('url.pathname === "/api/session-scenes/image"');
  assert.ok(handlerStart > 0);
  const handlerSlice = workerSource.slice(handlerStart, handlerStart + 3500);
  const authIdx = handlerSlice.indexOf("requireRoomAccess");
  const writableIdx = handlerSlice.indexOf("isRoomWritable");
  const validateIdx = handlerSlice.indexOf("validateSceneImageFile");
  assert.ok(authIdx > 0 && writableIdx > authIdx && validateIdx > writableIdx);

  // シーン削除ハンドラで DB 削除後に R2 を消す
  const deleteHandler = workerSource.indexOf("// セッションルーム: シーン削除");
  const deleteSlice = workerSource.slice(deleteHandler, deleteHandler + 2500);
  const dbDeleteIdx = deleteSlice.indexOf("deleteSceneWithCurrentMove");
  const r2DeleteIdx = deleteSlice.indexOf("deleteSceneImageObject");
  assert.ok(dbDeleteIdx > 0 && r2DeleteIdx > dbDeleteIdx);

  // 汎用 upload の許可リストに scenes を足していない
  assert.doesNotMatch(workerSource, /R2_ALLOWED_TYPES\s*=\s*Object\.freeze\(\[[^\]]*scenes/);
  assert.match(workerSource, /R2_ALLOWED_TYPES = Object\.freeze\(\["character", "scenario", "run", "general"\]\)/);

  // utils は専用送信関数を持ち、一律 WebP 化をシーン経路で使わない
  assert.match(utilsSource, /compressSceneImageKeepFormat/);
  assert.match(utilsSource, /uploadSessionSceneImage/);
  assert.match(utilsSource, /\/api\/session-scenes\/image/);
  assert.match(utilsSource, /skipIfWithinLimit/);

  assert.match(apiSource, /async function replaceSceneImage/);
  assert.match(apiSource, /async function clearSceneImage/);
  assert.match(apiSource, /presentScenesWithImageUrl/);

  assert.match(contractSource, /\/api\/session-scenes\/image/);
  assert.match(contractSource, /image_key/);
});

test("R2_BUCKET 未バインド文言と 10MB 定数が専用経路にある", () => {
  assert.match(workerSource, /R2_BUCKET is not bound/);
  assert.match(apiSource, /R2_BUCKET is not bound/);
  assert.equal(SR.SCENE_IMAGE_MAX_BYTES, 10485760);
  // 汎用 upload の 5MB 定数は変更しない
  assert.match(workerSource, /R2_MAX_UPLOAD_BYTES = 5 \* 1024 \* 1024/);
});
