"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser } = require("../lib/auth");
const { HttpError, body, query, pathId } = require("../lib/http");
const { escapeLike } = require("../lib/text");
const store = require("../lib/songs");

const router = Router();
router.use(requireUser);

async function addHistory(user, song, listenedMs) {
  const { insertId } = await db.run("INSERT INTO listening_history SET ?", [
    {
      user_id: user.id,
      song_id: song.id,
      source_type: song.is_local ? "local" : "itunes",
      track_title: song.title,
      track_artist: song.artist,
      track_album: song.album,
      track_genre: song.genre,
      track_duration_ms: song.duration_ms,
      track_artwork_url: song.artwork_url,
      track_preview_url: song.preview_url,
      track_itunes_id: song.itunes_track_id,
      listened_duration_ms: listenedMs,
    },
  ]);
  return db.one(
    "SELECT id, user_id, song_id, listened_duration_ms, listened_at FROM listening_history WHERE id = ?",
    [insertId]
  );
}

router.post("/", async (req, res) => {
  const input = body(req);
  const songId = input.int("song_id", { required: true, min: 1 });
  const listened = input.int("listened_duration_ms", { fallback: 0, min: 0 });
  const song = await store.getSong(songId);
  if (!song) throw new HttpError(404, "Song not found");
  res.status(201).json(await addHistory(req.user, song, listened));
});

router.post("/by-itunes", async (req, res) => {
  const input = body(req);
  const listened = input.int("listened_duration_ms", { fallback: 0, min: 0 });
  const track = store.readTrack(input);
  if (!track) throw new HttpError(400, "iTunes payload is required for history entry");
  res.status(201).json(await addHistory(req.user, await store.getOrCreateSong(track), listened));
});

router.get("/artist-listeners", async (req, res) => {
  const q = query(req);
  const artist = q.str("artist", { required: true, min: 1, max: 255 }).trim();
  const limit = q.int("limit", { fallback: 24, min: 1, max: 100 });
  if (!artist) return res.json([]);
  const rows = await db.all(
    `SELECT u.id AS user_id, u.username, u.avatar_url, u.bio, h.play_count, h.last_listened_at
     FROM (SELECT user_id, COUNT(*) AS play_count, MAX(listened_at) AS last_listened_at
           FROM listening_history
           WHERE track_artist COLLATE utf8mb4_unicode_ci LIKE ?
           GROUP BY user_id) h
     JOIN users u ON u.id = h.user_id
     ORDER BY h.play_count DESC, h.last_listened_at DESC LIMIT ?`,
    [escapeLike(artist), limit]
  );
  res.json(rows);
});

async function listHistory(userId, limit) {
  const rows = await db.all(
    "SELECT * FROM listening_history WHERE user_id = ? ORDER BY listened_at DESC, id DESC LIMIT ?",
    [userId, limit]
  );
  const ids = [...new Set(rows.map((r) => r.song_id).filter(Boolean))];
  const songs = ids.length
    ? await db.all(`SELECT ${store.SONG_COLUMNS} FROM songs s WHERE s.id IN (?)`, [ids])
    : [];
  const byId = new Map(songs.map((s) => [s.id, store.songOut(s)]));
  return rows.map((r) => ({ ...r, song: byId.get(r.song_id) ?? null }));
}

router.get("/", async (req, res) => {
  const limit = query(req).int("limit", { fallback: 100, min: 1, max: 500 });
  res.json(await listHistory(req.user.id, limit));
});

router.get("/recent", async (req, res) => {
  const limit = query(req).int("limit", { fallback: 20, min: 1, max: 100 });
  res.json(await listHistory(req.user.id, limit));
});

/** Duraklatılıp sürdürülen dinleme ikinci bir kayıt açmaz, aynı kaydın süresini uzatır. */
router.patch("/:id", async (req, res) => {
  const listened = body(req).int("listened_duration_ms", { required: true, min: 0 });
  const id = pathId(req, "id");
  const owner = [id, req.user.id];
  if (!(await db.one("SELECT id FROM listening_history WHERE id = ? AND user_id = ?", owner))) {
    throw new HttpError(404, "History row not found");
  }
  await db.run(
    `UPDATE listening_history SET listened_duration_ms = GREATEST(listened_duration_ms, ?)
     WHERE id = ? AND user_id = ?`,
    [listened, ...owner]
  );
  res.status(204).end();
});

router.delete("/:id", async (req, res) => {
  const { affectedRows } = await db.run(
    "DELETE FROM listening_history WHERE id = ? AND user_id = ?",
    [pathId(req, "id"), req.user.id]
  );
  if (!affectedRows) throw new HttpError(404, "History row not found");
  res.status(204).end();
});

router.delete("/", async (req, res) => {
  await db.run("DELETE FROM listening_history WHERE user_id = ?", [req.user.id]);
  res.status(204).end();
});

module.exports = router;
