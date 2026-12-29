"use strict";

const { Router } = require("express");
const { db, isDuplicate } = require("../db");
const { requireUser } = require("../lib/auth");
const { HttpError, body, query, pathId } = require("../lib/http");
const store = require("../lib/songs");

const PLAYLIST_SQL =
  "SELECT p.*, u.username AS owner_username FROM playlists p JOIN users u ON u.id = p.user_id";

const playlistOut = (p, isFollowed = false) => ({
  id: p.id,
  user_id: p.user_id,
  owner_username: p.owner_username,
  name: p.name,
  description: p.description,
  is_public: Boolean(p.is_public),
  created_at: p.created_at,
  updated_at: p.updated_at,
  is_followed: isFollowed,
});

const byId = (id) => db.one(`${PLAYLIST_SQL} WHERE p.id = ?`, [id]);

async function owned(req) {
  const playlist = await byId(pathId(req, "id"));
  if (playlist?.user_id !== req.user.id) throw new HttpError(404, "Playlist not found");
  return playlist;
}

async function publicOne(req) {
  const playlist = await byId(pathId(req, "id"));
  if (!playlist?.is_public) throw new HttpError(404, "Public playlist not found");
  return playlist;
}

async function visible(req) {
  const playlist = await byId(pathId(req, "id"));
  if (!playlist) throw new HttpError(404, "Playlist not found");
  if (!playlist.is_public && playlist.user_id !== req.user.id) {
    throw new HttpError(403, "Playlist is private");
  }
  return playlist;
}

async function followedIds(userId, playlists) {
  if (!playlists.length) return new Set();
  const rows = await db.all(
    "SELECT playlist_id FROM playlist_follows WHERE user_id = ? AND playlist_id IN (?)",
    [userId, playlists.map((p) => p.id)]
  );
  return new Set(rows.map((r) => r.playlist_id));
}

async function withFollowState(userId, playlists) {
  const followed = await followedIds(userId, playlists);
  return playlists.map((p) => playlistOut(p, followed.has(p.id)));
}

async function detail(playlist, isFollowed) {
  const songs = await db.all(
    `SELECT ${store.SONG_COLUMNS} FROM playlist_songs ps JOIN songs s ON s.id = ps.song_id
     WHERE ps.playlist_id = ? ORDER BY ps.position, ps.id`,
    [playlist.id]
  );
  return { ...playlistOut(playlist, isFollowed), songs: songs.map(store.songOut) };
}

const listFollowed = (userId) =>
  db.all(
    `${PLAYLIST_SQL} JOIN playlist_follows f ON f.playlist_id = p.id
     WHERE f.user_id = ? ORDER BY p.updated_at DESC, p.id DESC`,
    [userId]
  );

/** Takip edilen, herkese açık listelerdeki son değişiklikler. */
function followedUpdates(userId, since, limit) {
  return db.all(
    `${PLAYLIST_SQL} JOIN playlist_follows f ON f.playlist_id = p.id
     WHERE f.user_id = ? AND p.is_public = 1 AND p.updated_at >= ?
     ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`,
    [userId, since ?? new Date(0), limit]
  );
}

const touch = (tx, id) => tx.run("UPDATE playlists SET updated_at = ? WHERE id = ?", [new Date(), id]);
/** Aynı listeyi değiştiren istekler sıraya girer; konumlar karışmaz. */
const lock = (tx, id) => tx.one("SELECT id FROM playlists WHERE id = ? FOR UPDATE", [id]);

const router = Router();
router.use(requireUser);

router.get("/", async (req, res) => {
  const rows = await db.all(
    `${PLAYLIST_SQL} WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC`,
    [req.user.id]
  );
  res.json(rows.map((p) => playlistOut(p)));
});

router.post("/", async (req, res) => {
  const input = body(req);
  const name = input.str("name", { required: true, min: 1, max: 255 });
  const description = input.str("description", { max: 500 });
  const { insertId } = await db.run(
    "INSERT INTO playlists (user_id, name, description) VALUES (?, ?, ?)",
    [req.user.id, name, description]
  );
  res.status(201).json(playlistOut(await byId(insertId)));
});

router.get("/discover", async (req, res) => {
  const q = query(req);
  const term = q.str("q", { min: 1, max: 256 })?.toLowerCase();
  const limit = q.int("limit", { fallback: 50, min: 1, max: 200 });
  const rows = await db.all(
    `${PLAYLIST_SQL} WHERE p.is_public = 1 ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`,
    [limit]
  );
  const matches = rows.filter(
    (p) =>
      !term ||
      [p.name, p.description, p.owner_username].some((v) => v?.toLowerCase().includes(term))
  );
  res.json(await withFollowState(req.user.id, matches));
});

router.get("/following", async (req, res) => {
  res.json((await listFollowed(req.user.id)).map((p) => playlistOut(p, true)));
});

router.get("/following/feed", async (req, res) => {
  const q = query(req);
  const limit = q.int("limit", { fallback: 30, min: 1, max: 200 });
  const rows = await followedUpdates(req.user.id, q.date("since"), limit);
  res.json(
    rows.map((p) => ({
      playlist_id: p.id,
      playlist_name: p.name,
      owner_username: p.owner_username,
      updated_at: p.updated_at,
    }))
  );
});

router.get("/:id", async (req, res) => res.json(await detail(await owned(req), false)));

router.put("/:id", async (req, res) => {
  const playlist = await owned(req);
  const input = body(req);
  const name = input.str("name", { min: 1, max: 255 }) ?? playlist.name;
  const description = input.str("description", { max: 500 }) ?? playlist.description;
  await db.run("UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?", [
    name,
    description,
    new Date(),
    playlist.id,
  ]);
  res.json(playlistOut(await byId(playlist.id)));
});

router.delete("/:id", async (req, res) => {
  await db.run("DELETE FROM playlists WHERE id = ?", [(await owned(req)).id]);
  res.status(204).end();
});

router.post("/:id/songs", async (req, res) => {
  const playlist = await owned(req);
  const input = body(req);
  const songId = input.int("song_id");
  const position = input.int("position", { fallback: 0, min: 0 });
  const track = store.readTrack(input);
  const song = songId ? await store.getSong(songId) : track && (await store.getOrCreateSong(track));
  if (!song) throw new HttpError(400, "Song payload is invalid");

  const added = await db.tx(async (tx) => {
    await lock(tx, playlist.id);
    const rows = await tx.all("SELECT song_id, position FROM playlist_songs WHERE playlist_id = ?", [
      playlist.id,
    ]);
    if (rows.some((r) => r.song_id === song.id)) return false;
    const next = rows.reduce((max, r) => Math.max(max, r.position + 1), 0);
    const at = Math.min(position, next);
    await tx.run(
      "UPDATE playlist_songs SET position = position + 1 WHERE playlist_id = ? AND position >= ?",
      [playlist.id, at]
    );
    await tx.run("INSERT INTO playlist_songs (playlist_id, song_id, position) VALUES (?, ?, ?)", [
      playlist.id,
      song.id,
      at,
    ]);
    await touch(tx, playlist.id);
    return true;
  });
  res
    .status(201)
    .json({ message: added ? "Song added" : "Song already in playlist", song_id: song.id });
});

router.delete("/:id/songs/:songId", async (req, res) => {
  const playlist = await owned(req);
  const songId = pathId(req, "songId");
  await db.tx(async (tx) => {
    await lock(tx, playlist.id);
    const link = await tx.one(
      "SELECT id, position FROM playlist_songs WHERE playlist_id = ? AND song_id = ?",
      [playlist.id, songId]
    );
    if (!link) throw new HttpError(404, "Song not found in playlist");
    await tx.run("DELETE FROM playlist_songs WHERE id = ?", [link.id]);
    await tx.run(
      "UPDATE playlist_songs SET position = position - 1 WHERE playlist_id = ? AND position > ?",
      [playlist.id, link.position]
    );
    await touch(tx, playlist.id);
  });
  res.status(204).end();
});

router.patch("/:id/songs/reorder", async (req, res) => {
  const playlist = await owned(req);
  const ids = body(req).ids("song_ids", 5000);
  await db.tx(async (tx) => {
    await lock(tx, playlist.id);
    const rows = await tx.all("SELECT song_id FROM playlist_songs WHERE playlist_id = ?", [
      playlist.id,
    ]);
    const current = new Set(rows.map((r) => r.song_id));
    if (
      ids.length !== current.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => current.has(id))
    ) {
      throw new HttpError(400, "song_ids must include exactly the songs already in the playlist");
    }
    await tx.run(
      "UPDATE playlist_songs SET position = FIELD(song_id, ?) - 1 WHERE playlist_id = ?",
      [ids, playlist.id]
    );
    await touch(tx, playlist.id);
  });
  res.json({ message: "Playlist reordered", playlist_id: playlist.id });
});

router.post("/:id/duplicate", async (req, res) => {
  const source = await owned(req);
  const name = `${source.name.slice(0, 248)} (Copy)`;
  const id = await db.tx(async (tx) => {
    const { insertId } = await tx.run(
      "INSERT INTO playlists (user_id, name, description) VALUES (?, ?, ?)",
      [req.user.id, name, source.description]
    );
    await tx.run(
      `INSERT INTO playlist_songs (playlist_id, song_id, position)
       SELECT ?, song_id, position FROM playlist_songs WHERE playlist_id = ?`,
      [insertId, source.id]
    );
    return insertId;
  });
  res.status(201).json(playlistOut(await byId(id)));
});

router.get("/:id/public", async (req, res) => {
  const playlist = await publicOne(req);
  const followed = await followedIds(req.user.id, [playlist]);
  res.json(await detail(playlist, followed.has(playlist.id)));
});

router.post("/:id/follow", async (req, res) => {
  const playlist = await publicOne(req);
  if (playlist.user_id === req.user.id) throw new HttpError(400, "Cannot follow your own playlist");
  await db
    .run("INSERT INTO playlist_follows (user_id, playlist_id) VALUES (?, ?)", [
      req.user.id,
      playlist.id,
    ])
    .catch((err) => {
      if (!isDuplicate(err)) throw err;
    });
  res.json({ playlist_id: playlist.id, followed: true });
});

router.delete("/:id/follow", async (req, res) => {
  const id = pathId(req, "id");
  await db.run("DELETE FROM playlist_follows WHERE user_id = ? AND playlist_id = ?", [
    req.user.id,
    id,
  ]);
  res.json({ playlist_id: id, followed: false });
});

router.get("/:id/followers", async (req, res) => {
  const playlist = await visible(req);
  res.json(
    await db.all(
      `SELECT u.id AS user_id, u.username, f.created_at AS followed_at
       FROM playlist_follows f JOIN users u ON u.id = f.user_id
       WHERE f.playlist_id = ? ORDER BY f.created_at DESC, f.id DESC`,
      [playlist.id]
    )
  );
});

router.get("/:id/stats", async (req, res) => {
  const playlist = await visible(req);
  const counts = await db.one(
    `SELECT (SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = ?) AS songs,
            (SELECT COUNT(*) FROM playlist_follows WHERE playlist_id = ?) AS followers`,
    [playlist.id, playlist.id]
  );
  const followed = await followedIds(req.user.id, [playlist]);
  res.json({
    playlist_id: playlist.id,
    song_count: counts.songs,
    follower_count: counts.followers,
    is_followed: followed.has(playlist.id),
    updated_at: playlist.updated_at,
  });
});

router.patch("/:id/visibility", async (req, res) => {
  const playlist = await owned(req);
  const isPublic = body(req).bool("is_public", { required: true });
  await db.run("UPDATE playlists SET is_public = ?, updated_at = ? WHERE id = ?", [
    isPublic,
    new Date(),
    playlist.id,
  ]);
  res.json(playlistOut(await byId(playlist.id)));
});

module.exports = { router, PLAYLIST_SQL, playlistOut, withFollowState, listFollowed, followedUpdates };
