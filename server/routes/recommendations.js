"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser } = require("../lib/auth");
const { query } = require("../lib/http");
const store = require("../lib/songs");

const router = Router();
router.use(requireUser);

const PEER_WINDOW_MS = 120 * 86_400_000;
const NOT_INTERACTED = `
  NOT EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ? AND f.song_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM listening_history lh WHERE lh.user_id = ? AND lh.song_id = s.id)`;

const topGenres = async (userId) =>
  (
    await db.all(
      `SELECT s.genre FROM listening_history h JOIN songs s ON s.id = h.song_id
       WHERE h.user_id = ? AND s.genre <> '' GROUP BY s.genre ORDER BY COUNT(*) DESC, s.genre`,
      [userId]
    )
  ).map((r) => r.genre);

/** Önce sevilen türlerden yeni şarkılar; yoksa aynı şarkıları dinleyenlerin dinledikleri. */
async function recommend(userId, genres, limit) {
  if (genres.length) {
    const songs = await db.all(
      `SELECT ${store.SONG_COLUMNS} FROM songs s WHERE s.genre IN (?) AND ${NOT_INTERACTED} LIMIT ?`,
      [genres, userId, userId, limit]
    );
    if (songs.length) return songs;
  }
  const since = new Date(Date.now() - PEER_WINDOW_MS);
  return db.all(
    `SELECT ${store.SONG_COLUMNS} FROM songs s
     JOIN (SELECT theirs.song_id, COUNT(DISTINCT theirs.user_id) AS peers
           FROM listening_history theirs
           WHERE theirs.listened_at >= ? AND theirs.user_id IN (
             SELECT DISTINCT peer.user_id FROM listening_history mine
             JOIN listening_history peer ON peer.song_id = mine.song_id AND peer.user_id <> mine.user_id
             WHERE mine.user_id = ? AND mine.listened_at >= ? AND peer.listened_at >= ?)
           GROUP BY theirs.song_id) c ON c.song_id = s.id
     WHERE ${NOT_INTERACTED} ORDER BY c.peers DESC, s.id LIMIT ?`,
    [since, userId, since, since, userId, userId, limit]
  );
}

const readLimit = (req) => query(req).int("limit", { fallback: 10, min: 1, max: 50 });

router.get("/", async (req, res) => {
  const songs = await recommend(req.user.id, await topGenres(req.user.id), readLimit(req));
  res.json(songs.map(store.songOut));
});

router.get("/why", async (req, res) => {
  const genres = await topGenres(req.user.id);
  const top = new Set(genres.slice(0, 3).map((g) => g.toLowerCase()));
  const songs = await recommend(req.user.id, genres, readLimit(req));
  res.json(
    songs.map((s) => ({
      song: store.songOut(s),
      reasons: [top.has(s.genre?.toLowerCase()) ? "genre_match" : "collaborative_signal"],
    }))
  );
});

module.exports = router;
