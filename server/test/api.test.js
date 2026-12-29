"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer } = require("./setup");

let t, ali, veli;
before(async () => {
  t = await startTestServer();
  ali = await t.signUp("ali");
  veli = await t.signUp("veli");
});
after(() => t.stop());

const as = (user) => (method, path, opts) => t.call(method, path, { token: user.token, ...opts });
const itunes = (id, title = `Şarkı ${id}`) => ({
  itunes_track_id: String(id),
  title,
  artist: "Tarkan",
  genre: "Pop",
});

test("kayıt, giriş ve profil", async () => {
  await t.call("POST", "/auth/register", {
    form: { username: "baska", email: "ALI@example.com", password: "secret1" },
    status: 400,
  });
  await t.call("POST", "/auth/login", {
    form: { email: "ali@example.com", password: "yanlis1" },
    status: 401,
  });
  await t.call("POST", "/auth/token", {
    form: { username: "Ali@Example.com", password: "secret1" },
    status: 200,
  });
  assert.equal((await t.call("GET", "/auth/me", { status: 401 })).detail, "Not authenticated");
  assert.equal((await t.call("GET", "/auth/me", { token: "x", status: 401 })).detail, "Invalid token");

  const me = as(ali);
  assert.equal((await me("PATCH", "/auth/me", { json: { bio: "selam 🎧" }, status: 200 })).bio, "selam 🎧");
  await me("PATCH", "/auth/me", { json: {}, status: 400 });
  await me("PATCH", "/auth/me", { json: { username: "veli" }, status: 409 });
  await me("PATCH", "/auth/me", { json: { avatar_url: "javascript:alert(1)" }, status: 422 });
});

test("şifre sıfırlama", async () => {
  await t.call("POST", "/auth/forgot-password", { form: { email: "yok@example.com" }, status: 503 });
  await t.call("POST", "/auth/forgot-password", { form: { email: "veli@example.com" }, status: 503 });
  const token = "test-reset-token";
  const hash = require("node:crypto").createHash("sha256").update(token).digest("hex");
  await t.db.run(
    "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
    [veli.id, hash, new Date(Date.now() + 60_000)]
  );
  const form = { token, new_password: "yenisifre" };
  await t.call("POST", "/auth/reset-password", { form, status: 200 });
  await t.call("POST", "/auth/reset-password", { form, status: 400 });
  await t.call("POST", "/auth/login", {
    form: { email: "veli@example.com", password: "yenisifre" },
    status: 200,
  });
});

test("şarkı, favori ve arama", async () => {
  const me = as(ali);
  const song = await me("POST", "/songs/by-itunes", { form: itunes(501), status: 200 });
  assert.match(song.artwork_url, /600x600bb/);
  assert.equal((await me("POST", "/songs/by-itunes", { form: itunes(501) })).id, song.id);
  // Aynı anda gelen iki istek tek kayıt oluşturur.
  const pair = await Promise.all([1, 2].map(() => me("POST", "/songs/by-itunes", { form: itunes(601) })));
  assert.equal(pair[0].id, pair[1].id);

  await me("POST", `/favorites/${song.id}`, { status: 201 });
  assert.equal((await me("POST", `/favorites/${song.id}`)).message, "Already in favorites");
  await me("POST", "/favorites/by-itunes", { form: itunes(502, "Şımarık"), status: 201 });
  assert.deepEqual((await me("GET", "/favorites")).map((s) => s.title), ["Şımarık", "Şarkı 501"]);
  await me("DELETE", `/favorites/${song.id}`, { status: 204 });
  await me("DELETE", `/favorites/${song.id}`, { status: 404 });

  const found = await me("GET", "/search?q=s%C4%B1mar%C4%B1k");
  assert.equal(found.source, "mixed");
  assert.equal(found.songs.filter((s) => s.itunes_track_id === "502").length, 1);
  assert.equal((await me("GET", "/search?q=%20")).source, "empty");
  await me("GET", "/songs/99999", { status: 404 });
  await me("GET", "/songs/abc", { status: 422 });
  await me("GET", `/stream/${song.id}`, { status: 400 });
  await me("POST", "/songs", { form: { title: "x", artist: "y", file_path: "../etc/passwd" }, status: 400 });
  const [relation] = await me("POST", "/songs/relations/batch", { json: { song_ids: [song.id, 99999] } });
  assert.deepEqual(relation, { song_id: song.id, favorited: false, playlists: [] });
});

test("çalma listeleri, sıralama ve takip", async () => {
  const me = as(ali);
  const other = as(veli);
  const list = await me("POST", "/playlists", { form: { name: "Yaz" }, status: 201 });
  const path = `/playlists/${list.id}`;
  const ids = [];
  for (const id of [701, 702, 703]) {
    const added = await me("POST", `${path}/songs`, { form: { ...itunes(id), position: 0 }, status: 201 });
    ids.unshift(added.song_id);
  }
  const order = async () => (await me("GET", path)).songs.map((s) => s.id);
  assert.deepEqual(await order(), ids);
  await me("PATCH", `${path}/songs/reorder`, { json: { song_ids: [...ids].reverse() }, status: 200 });
  assert.deepEqual(await order(), [...ids].reverse());
  await me("PATCH", `${path}/songs/reorder`, { json: { song_ids: ids.slice(1) }, status: 400 });
  await me("DELETE", `${path}/songs/${ids[1]}`, { status: 204 });
  assert.deepEqual(await order(), [ids[2], ids[0]]);

  await other("GET", path, { status: 404 });
  await other("POST", `${path}/follow`, { status: 404 });
  await me("PATCH", `${path}/visibility`, { form: { is_public: "true" }, status: 200 });
  await other("POST", `${path}/follow`, { status: 200 });
  await other("POST", `${path}/follow`, { status: 200 });
  await me("POST", `${path}/follow`, { status: 400 });
  assert.equal((await other("GET", `${path}/public`)).is_followed, true);
  assert.equal((await other("GET", "/playlists/following")).length, 1);
  assert.equal((await other("GET", "/notifications"))[0].playlist_name, "Yaz");
  assert.equal((await other("GET", "/playlists/discover?q=yaz")).length, 1);
  assert.equal((await other("GET", "/users/ali/playlists")).length, 1);
  assert.equal((await me("GET", `${path}/stats`)).follower_count, 1);
  assert.equal((await me("GET", `${path}/followers`))[0].username, "veli");
  const copy = await me("POST", `${path}/duplicate`, { status: 201 });
  assert.equal(copy.name, "Yaz (Copy)");
  assert.equal((await me("GET", `/playlists/${copy.id}`)).songs.length, 2);
  await me("DELETE", path, { status: 204 });
  assert.equal((await other("GET", "/playlists/following")).length, 0);
});

test("geçmiş, istatistik ve öneriler", async () => {
  const me = as(ali);
  const row = await me("POST", "/history/by-itunes", {
    form: { ...itunes(501), listened_duration_ms: 5000 },
    status: 201,
  });
  await me("POST", "/history", { form: { song_id: row.song_id, listened_duration_ms: 7000 }, status: 201 });
  await as(veli)("POST", "/history", { form: { song_id: row.song_id }, status: 201 });
  const history = await me("GET", "/history");
  assert.equal(history.length, 2);
  assert.equal(history[0].song.id, row.song_id);
  assert.match(history[0].listened_at, /^\d{4}-.*Z$/);
  assert.ok(Math.abs(Date.now() - Date.parse(history[0].listened_at)) < 60_000);
  assert.equal((await me("GET", "/history/artist-listeners?artist=TARKAN"))[0].play_count, 2);

  assert.equal((await me("GET", "/analytics/top-tracks"))[0].plays, 2);
  assert.equal((await me("GET", "/analytics/trending-tracks"))[0].plays, 3);
  assert.match((await me("GET", "/analytics/top-artists"))[0].artwork_url, /^https:/);
  assert.deepEqual(await me("GET", "/analytics/top-genres"), [{ genre: "Pop", plays: 2 }]);
  assert.equal((await me("GET", "/analytics/top-tracks-by-genre?genre=pop")).length, 1);
  assert.equal((await me("GET", "/analytics/popular-artists"))[0].source, "personal");
  const artist = await me("GET", "/analytics/artist-detail?artist=tarkan");
  assert.equal(artist.total_songs_available, 3);
  assert.equal(artist.catalog_complete, true);
  assert.equal((await me("GET", "/analytics/artist-detail?artist=Yok")).source, "fallback");
  assert.equal((await me("GET", "/analytics/artist-albums?artist=Tarkan")).length, 1);
  assert.equal((await me("GET", "/analytics/album-tracks?collection_id=900")).length, 3);

  const summary = await me("GET", "/library/summary");
  assert.equal(summary.recent_plays_count, 2);
  assert.equal(summary.total_listen_ms, 12000);
  assert.equal((await me("GET", "/library/stats")).last_7_days_listen_ms, 12000);
  const recs = await me("GET", "/recommendations/why");
  assert.ok(recs.length && recs.every((r) => r.reasons[0] === "genre_match" && r.song.id !== row.song_id));

  const sync = await me("GET", "/sync/changes?since=2020-01-01T00:00:00Z");
  assert.equal(sync.history.length, 2);
  await me("GET", "/sync/changes", { status: 422 });
  await me("DELETE", `/history/${row.id}`, { status: 204 });
  await me("DELETE", "/history", { status: 204 });
  assert.equal((await me("GET", "/history/recent")).length, 0);
});

test("kuyruk, koleksiyon, takip ve ses ayarı", async () => {
  const me = as(ali);
  const items = [];
  for (const id of [801, 802, 803]) {
    items.push(await me("POST", "/queue/items", { form: itunes(id), status: 201 }));
  }
  assert.deepEqual(items.map((i) => i.position), [0, 1, 2]);
  await me("PATCH", "/queue/reorder", { json: { item_ids: items.map((i) => i.id).reverse() }, status: 200 });
  await me("DELETE", `/queue/items/${items[2].id}`, { status: 204 });
  assert.deepEqual(
    (await me("GET", "/queue")).map((i) => [i.id, i.position]),
    [[items[1].id, 0], [items[0].id, 1]]
  );
  await me("POST", "/queue/clear", { status: 204 });
  assert.deepEqual(await me("GET", "/queue"), []);

  const album = { album_title: "Karma" };
  const saved = await me("POST", "/library/collections/albums", { form: album, status: 201 });
  assert.equal((await me("POST", "/library/collections/albums", { form: album })).id, saved.id);
  await me("POST", "/library/collections/artists", { form: { artist_name: "Tarkan" }, status: 201 });
  const saves = await me("GET", "/library/collections");
  assert.equal(saves.saved_albums.length + saves.saved_artists.length, 2);

  await me("POST", `/social/follow/${veli.id}`, { status: 200 });
  await me("POST", `/social/follow/${ali.id}`, { status: 400 });
  assert.equal((await me("GET", "/social/following"))[0].username, "veli");
  assert.equal((await me("GET", "/audio/preferences")).volume, 0.9);
  assert.equal((await me("PUT", "/audio/preferences", { form: { volume: "0.25" } })).volume, 0.25);
  await me("PUT", "/audio/preferences", { form: { volume: "2" }, status: 422 });
});

test("keşfet", async () => {
  const me = as(ali);
  const [first] = await me("GET", "/discover/feed");
  // Klip dosyaları depoda yok: yerine iTunes önizlemesi ve kapak gelir.
  assert.equal(first.video_url ?? first.audio_url, "https://audio/p.m4a");
  assert.match(first.poster_url, /600x600bb/);
  assert.equal(first.is_preview, true);
  const path = `/discover/samples/${first.id}`;
  assert.deepEqual(await me("POST", `${path}/like`), { active: true, likes_count: 1, saves_count: null });
  assert.equal((await me("POST", `${path}/like`)).active, false);
  await me("POST", `${path}/save`, { status: 200 });
  assert.equal((await me("GET", "/discover/saved"))[0].saved_by_me, true);
  const comment = await me("POST", `${path}/comments`, { form: { body: "süper 🔥" }, status: 200 });
  const reply = await as(veli)("POST", `${path}/comments`, {
    form: { body: "aynen", parent_id: String(comment.id) },
    status: 200,
  });
  assert.equal(reply.reply_to_username, "ali");
  await me("POST", `${path}/comments`, { form: { body: "https://evil.example/x.gif" }, status: 400 });
  assert.equal((await me("GET", `${path}/comments`)).length, 2);
  await me("GET", "/discover/samples/999999", { status: 404 });
  assert.ok((await me("GET", `/discover/by-artist?artist=${encodeURIComponent(first.artist_name)}`)).length);
});

test("arayüz, bozuk istek ve istek sınırı", async () => {
  const root = await fetch(`${t.base}/`);
  assert.equal(root.url, `${t.base}/ui/`);
  assert.match(await root.text(), /app\.js\?v=[0-9a-f]{12}"/);
  assert.equal((await t.call("GET", "/yok", { status: 404 })).detail, "Not Found");
  const headers = { "Content-Type": "application/json", "X-Forwarded-For": "9.9.9.9" };
  const post = (body) => fetch(`${t.base}/api/auth/login`, { method: "POST", headers, body });
  assert.equal((await post("{bozuk")).status, 400);
  assert.equal((await post(JSON.stringify({ a: "x".repeat(3_000_000) }))).status, 413);
  let last;
  for (let i = 0; i < 41; i++) last = await post("{}");
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "60");
});

test("şifre değiştirme ve hesap silme", async () => {
  const user = await t.signUp("gecici");
  const me = as(user);
  const playlist = await me("POST", "/playlists", { form: { name: "Silinecek" } });
  await me("POST", "/favorites/by-itunes", { form: itunes(990), status: 201 });

  const change = (current_password, new_password, status) =>
    me("PUT", "/auth/password", { json: { current_password, new_password }, status });
  assert.equal((await change("yanlis1", "yenisifre", 400)).detail, "Current password is incorrect");
  await change("secret1", "kisa", 422);
  await change("secret1", "yenisifre", 200);
  const login = (password, status) =>
    t.call("POST", "/auth/login", { form: { email: "gecici@example.com", password }, status });
  await login("secret1", 401);
  await login("yenisifre", 200);

  await t.call("DELETE", "/auth/me", { json: { password: "yenisifre" }, status: 401 });
  await me("DELETE", "/auth/me", { json: { password: "secret1" }, status: 400 });
  await me("DELETE", "/auth/me", { json: { password: "yenisifre" }, status: 204 });
  await login("yenisifre", 401);
  await me("GET", "/auth/me", { status: 401 });
  assert.equal(await t.db.one("SELECT id FROM playlists WHERE id = ?", [playlist.id]), null);
});
