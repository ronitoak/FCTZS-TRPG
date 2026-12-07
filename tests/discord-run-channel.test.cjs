const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  clipDiscordName,
  samePlayerIdSet,
  findScenarioCategory,
  buildMemberOverwrites
} = require("../worker/discord-run-channel.cjs");

test("チャンネル名は空白を整え、100文字で切る", () => {
  assert.equal(clipDiscordName("  平日 夜卓  ", "卓"), "平日 夜卓");
  assert.equal(clipDiscordName("   ", "卓"), "卓");
  assert.equal([...clipDiscordName("あ".repeat(120), "卓")].length, 100);
});

test("シナリオ名と同じカテゴリだけを使う", () => {
  const channels = [
    { id: "1", type: 0, name: "募集" },
    { id: "9", type: 4, name: "ANOMALIA", position: 20 },
    { id: "2", type: 4, name: "シナリオA", position: 2 },
    { id: "8", type: 4, name: " anomalia ", position: 5 },
    { id: "3", type: 4, name: "別シナリオ", position: 3 }
  ];
  assert.equal(findScenarioCategory(channels, " シナリオA ")?.id, "2");
  assert.equal(findScenarioCategory(channels, "ANOMALIA")?.id, "8");
  assert.equal(findScenarioCategory(channels, ""), null);
});

test("PLの増減だけを権限更新の対象にする", () => {
  assert.equal(samePlayerIdSet(["b", "a"], ["a", "b", "a"]), true);
  assert.equal(samePlayerIdSet(["a"], ["a", "b"]), false);
});

test("チャンネルは全員から隠し、GMとPLだけに見せる", () => {
  const open = buildMemberOverwrites({
    guildId: "100000000000000001",
    botUserId: "100000000000000002",
    memberDiscordIds: ["100000000000000003", "nope"],
    readonly: false
  });
  assert.equal(open[0].deny, (1n << 10n).toString());
  assert.equal(open.find(row => row.id === "100000000000000003").type, 1);
  assert.notEqual(open.find(row => row.id === "100000000000000003").allow, "0");
  const botAllow = BigInt(open.find(row => row.id === "100000000000000002").allow);
  assert.equal(botAllow & ((1n << 4n) | (1n << 28n)), 0n);
  const readonly = buildMemberOverwrites({
    guildId: "100000000000000001",
    botUserId: "100000000000000002",
    memberDiscordIds: ["100000000000000003"],
    readonly: true
  });
  assert.equal(readonly.find(row => row.id === "100000000000000003").deny, (1n << 11n).toString());
  const workerSource = readFileSync(join(__dirname, "..", "worker", "index.js"), "utf8");
  assert.match(workerSource, /\/api\/runs\/discord-channel/);
  assert.match(workerSource, /delete payload\.discord_channel_id/);
});
