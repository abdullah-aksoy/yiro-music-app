"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer } = require("./setup");

let t, owner, friend, stranger;
before(async () => {
  t = await startTestServer();
  [owner, friend, stranger] = [await t.signUp("sahip"), await t.signUp("arkadas"), await t.signUp("yabanci")];
});
after(() => t.stop());

const as = (user) => (method, path, options) => t.call(method, path, { token: user.token, ...options });
const song = (id) => ({ itunes_track_id: String(id), title: `Şarkı ${id}`, artist: "Tarkan", artwork_url: "https://a/b.jpg" });

async function sharedList() {
  const { id } = await as(owner)("POST", "/playlists", { form: { name: "Ortak" }, status: 201 });
  const { invite_token } = await as(owner)("POST", `/playlists/${id}/invite`, { status: 200 });
  await as(friend)("POST", `/playlists/invite/${invite_token}/join`, { status: 200 });
  return { path: `/playlists/${id}`, id, token: invite_token };
}

/** Bağlantının bir sonraki olayını bekler. */
async function nextEvent(conn, after = 0) {
  const res = await fetch(`${t.base}/api/playlists/stream?conn=${conn}&after=${after}&mode=poll`);
  const [, data] = /data: (.*)/.exec(await res.text());
  return JSON.parse(data);
}

test("davetle katılan üye şarkı ekler, yalnızca kendi eklediğini siler", async () => {
  const { path, id, token } = await sharedList();
  const invite = await as(stranger)("GET", `/playlists/invite/${token}`, { status: 200 });
  assert.deepEqual([invite.name, invite.owner_username, invite.member_count, invite.already_member], ["Ortak", "sahip", 2, false]);
  await as(friend)("POST", `/playlists/invite/${token}/join`, { status: 200 }); // ikinci kez zararsız

  const mine = await as(owner)("POST", `${path}/songs`, { form: song(1), status: 201 });
  const theirs = await as(friend)("POST", `${path}/songs`, { form: song(2), status: 201 });
  const detail = await as(friend)("GET", path, { status: 200 });
  assert.equal(detail.role, "editor");
  assert.equal(detail.invite_token, null);
  assert.deepEqual(detail.members.map((m) => m.username), ["arkadas"]);
  assert.deepEqual(Object.fromEntries(detail.songs.map((s) => [s.id, s.added_by.username])), {
    [mine.song_id]: "sahip",
    [theirs.song_id]: "arkadas",
  });
  assert.equal((await as(owner)("GET", path)).invite_token, token);
  assert.equal((await as(friend)("GET", "/playlists")).find((p) => p.id === id).role, "editor");
  assert.equal((await as(friend)("GET", `/songs/${mine.song_id}/relations`)).playlists.length, 1);

  await as(friend)("PATCH", `${path}/songs/reorder`, { json: { song_ids: [mine.song_id, theirs.song_id] }, status: 200 });
  await as(friend)("DELETE", `${path}/songs/${mine.song_id}`, { status: 403 });
  await as(friend)("DELETE", `${path}/songs/${theirs.song_id}`, { status: 204 });
  // Silinip yeniden eklenen şarkı yeni ekleyenin olur.
  await as(owner)("POST", `${path}/songs`, { form: song(2), status: 201 });
  await as(friend)("DELETE", `${path}/songs/${theirs.song_id}`, { status: 403 });
});

test("üye listenin sahibi değildir, yabancı hiçbir şey yapamaz", async () => {
  const { path } = await sharedList();
  const member = as(friend);
  await member("PUT", path, { form: { name: "x" }, status: 404 });
  await member("DELETE", path, { status: 404 });
  await member("PATCH", `${path}/visibility`, { form: { is_public: "true" }, status: 404 });
  await member("POST", `${path}/invite`, { status: 404 });
  await member("DELETE", `${path}/invite`, { status: 404 });
  await member("DELETE", `${path}/collaborators/${stranger.id}`, { status: 403 });

  const out = as(stranger);
  await out("GET", path, { status: 404 });
  await out("POST", `${path}/songs`, { form: song(3), status: 404 });
  await out("POST", `${path}/connect`, { status: 404 });
  await out("GET", `${path}/stats`, { status: 403 });
  await out("DELETE", `${path}/collaborators/${friend.id}`, { status: 404 });
  await out("POST", "/playlists/invite/yanlis/join", { status: 404 });

  // Herkese açık olunca da üyeler ve davet kodu görünmez, şarkı eklenemez.
  await as(owner)("PATCH", `${path}/visibility`, { form: { is_public: "true" }, status: 200 });
  const seen = await out("GET", `${path}/public`, { status: 200 });
  assert.equal(seen.is_collaborative, true);
  assert.equal("invite_token" in seen || "members" in seen, false);
  await out("POST", `${path}/songs`, { form: song(3), status: 404 });
});

test("çıkarılan üye eski bağlantıyla dönemez; bağlantı kapatılabilir", async () => {
  const { path, token } = await sharedList();
  await as(owner)("DELETE", `${path}/collaborators/${friend.id}`, { status: 204 });
  await as(friend)("GET", path, { status: 404 });
  await as(friend)("POST", `/playlists/invite/${token}/join`, { status: 404 });
  const fresh = (await as(owner)("GET", path)).invite_token;
  assert.notEqual(fresh, token);
  await as(friend)("POST", `/playlists/invite/${fresh}/join`, { status: 200 });
  assert.equal((await as(owner)("POST", `${path}/invite`)).invite_token, fresh);
  assert.notEqual((await as(owner)("POST", `${path}/invite`, { json: { reset: true } })).invite_token, fresh);
  await as(owner)("DELETE", `${path}/invite`, { status: 204 });
  await as(friend)("DELETE", `${path}/collaborators/${friend.id}`, { status: 204 });
  const detail = await as(owner)("GET", path);
  assert.deepEqual([detail.invite_token, detail.members, detail.is_collaborative], [null, [], false]);
});

test("değişiklik üyelere anında gider, erişim bitince bağlantı kapanır", async () => {
  const { path } = await sharedList();
  const { conn } = await as(friend)("POST", `${path}/connect`, { status: 200 });
  const waiting = nextEvent(conn);
  const started = Date.now();
  await as(owner)("POST", `${path}/songs`, { form: song(4), status: 201 });
  const event = await waiting;
  assert.deepEqual([event.type, event.action, event.actor, event.title], ["CHANGED", "added", "sahip", "Şarkı 4"]);
  assert.ok(Date.now() - started < 1000);
  await as(owner)("DELETE", `${path}/collaborators/${friend.id}`, { status: 204 });
  assert.deepEqual((await nextEvent(conn, 1)).type, "__close");
});

test("dinleme özeti", async () => {
  const me = as(friend);
  const empty = await me("GET", "/analytics/recap", { status: 200 });
  assert.deepEqual([empty.plays, empty.listened_ms, empty.busiest_day, empty.longest_streak], [0, 0, null, 0]);
  const a = await me("POST", "/songs/by-itunes", { form: { ...song(11), genre: "Pop" }, status: 200 });
  const b = await me("POST", "/songs/by-itunes", { form: { ...song(12), artist: "Sezen Aksu", genre: "Pop" }, status: 200 });
  const play = (songId, at, ms = 30000) =>
    t.db.run("INSERT INTO listening_history (user_id, song_id, listened_duration_ms, listened_at) VALUES (?, ?, ?, ?)", [
      friend.id, songId, ms, new Date(at),
    ]);
  // Türkiye saatiyle 2025'in son, 2026'nın ilk günü; UTC'de ikisi de 31 Aralık.
  await play(b.id, "2025-12-31T20:30:00Z");
  await play(a.id, "2025-12-31T21:30:00Z");
  await play(a.id, "2026-01-02T10:00:00Z");
  await play(a.id, "2026-01-03T10:00:00Z");
  await play(b.id, "2026-01-03T10:30:00Z", 10000);
  await play(a.id, "2026-01-06T10:00:00Z");

  const y = await me("GET", "/analytics/recap?period=2026&tz=180", { status: 200 });
  assert.deepEqual([y.plays, y.listened_ms, y.song_count, y.artist_count], [5, 130000, 2, 2]);
  assert.deepEqual(y.years, [2026, 2025]);
  assert.deepEqual(y.top_tracks.map((r) => [r.song_id, r.plays]), [[a.id, 4], [b.id, 1]]);
  assert.equal(y.top_artists[0].artist, "Tarkan");
  assert.deepEqual([y.hours[0], y.hours[13], y.hours.length], [1, 4, 24]);
  assert.deepEqual([y.longest_streak, y.active_days, y.busiest_day], [3, 4, { day: "2026-01-03", plays: 2 }]);
  assert.equal((await me("GET", "/analytics/recap?period=2025&tz=180")).plays, 1);
  assert.equal((await me("GET", "/analytics/recap?period=all&tz=180")).plays, 6);
  assert.equal((await me("GET", "/analytics/recap?tz=180")).period, "2026");
  assert.equal((await as(stranger)("GET", "/analytics/recap?period=all")).plays, 0);
  await me("GET", "/analytics/recap?period=dun", { status: 422 });
});

test("sürdürülen dinleme aynı kaydı uzatır", async () => {
  const me = as(owner);
  const { id: songId } = await me("POST", "/songs/by-itunes", { form: song(21), status: 200 });
  const row = await me("POST", "/history", { form: { song_id: songId, listened_duration_ms: 10000 }, status: 201 });
  await me("PATCH", `/history/${row.id}`, { form: { listened_duration_ms: 30000 }, status: 204 });
  await me("PATCH", `/history/${row.id}`, { form: { listened_duration_ms: 30000 }, status: 204 });
  await as(friend)("PATCH", `/history/${row.id}`, { form: { listened_duration_ms: 99000 }, status: 404 });
  const [saved, ...rest] = await me("GET", "/history");
  assert.deepEqual([saved.listened_duration_ms, rest.length], [30000, 0]);
});
