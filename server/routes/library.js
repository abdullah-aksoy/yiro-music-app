"use strict";

const { Router } = require("express");
const { db, isDuplicate } = require("../db");
const { requireUser } = require("../lib/auth");
const { body, pathId } = require("../lib/http");

const router = Router();
router.use(requireUser);

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);

router.get("/summary", async (req, res) => {
  const id = req.user.id;
  const row = await db.one(
    `SELECT (SELECT COUNT(*) FROM favorites WHERE user_id = ?) AS favorites,
            (SELECT COUNT(*) FROM playlists WHERE user_id = ?) AS playlists,
            (SELECT COUNT(*) FROM listening_history WHERE user_id = ? AND listened_at >= ?) AS recent,
            (SELECT COALESCE(SUM(listened_duration_ms), 0) FROM listening_history WHERE user_id = ?) AS total`,
    [id, id, id, daysAgo(7), id]
  );
  res.json({
    favorites_count: row.favorites,
    playlists_count: row.playlists,
    recent_plays_count: row.recent,
    total_listen_ms: Number(row.total),
  });
});

router.get("/stats", async (req, res) => {
  const totals = await db.one(
    `SELECT COALESCE(SUM(listened_duration_ms), 0) AS total,
            COALESCE(SUM(CASE WHEN listened_at >= ? THEN listened_duration_ms END), 0) AS week,
            COALESCE(SUM(CASE WHEN listened_at >= ? THEN listened_duration_ms END), 0) AS month
     FROM listening_history WHERE user_id = ?`,
    [daysAgo(7), daysAgo(30), req.user.id]
  );
  const genres = await db.all(
    `SELECT s.genre, COUNT(*) AS plays FROM listening_history h JOIN songs s ON s.id = h.song_id
     WHERE h.user_id = ? AND s.genre <> '' GROUP BY s.genre ORDER BY plays DESC, s.genre LIMIT 5`,
    [req.user.id]
  );
  res.json({
    total_listen_ms: Number(totals.total),
    last_7_days_listen_ms: Number(totals.week),
    last_30_days_listen_ms: Number(totals.month),
    top_genres: genres,
  });
});

router.get("/collections", async (req, res) => {
  const [saved_artists, saved_albums] = await Promise.all([
    db.all(
      "SELECT id, artist_name FROM saved_artists WHERE user_id = ? ORDER BY created_at DESC, id DESC",
      [req.user.id]
    ),
    db.all(
      "SELECT id, album_title, artist_name FROM saved_albums WHERE user_id = ? ORDER BY created_at DESC, id DESC",
      [req.user.id]
    ),
  ]);
  res.json({ saved_artists, saved_albums });
});

/** Kaydı döner, yoksa ekler. `<=>` boş (NULL) sanatçıyı da eşleştirir. */
async function findOrInsert(table, columns) {
  const keys = Object.keys(columns);
  const find = () =>
    db.one(
      `SELECT * FROM ${table} WHERE ${keys.map((k) => `${k} <=> ?`).join(" AND ")}`,
      Object.values(columns)
    );
  const existing = await find();
  if (existing) return existing;
  await db.run(`INSERT INTO ${table} SET ?`, [columns]).catch((err) => {
    if (!isDuplicate(err)) throw err;
  });
  return find();
}

router.post("/collections/artists", async (req, res) => {
  const artist = body(req).str("artist_name", { required: true, max: 255 }).trim();
  const row = await findOrInsert("saved_artists", { user_id: req.user.id, artist_name: artist });
  res.status(201).json({ id: row.id, artist_name: row.artist_name });
});

router.post("/collections/albums", async (req, res) => {
  const input = body(req);
  const row = await findOrInsert("saved_albums", {
    user_id: req.user.id,
    album_title: input.str("album_title", { required: true, max: 255 }).trim(),
    artist_name: input.str("artist_name", { max: 255 })?.trim() || null,
  });
  res
    .status(201)
    .json({ id: row.id, album_title: row.album_title, artist_name: row.artist_name });
});

for (const [route, table] of [
  ["artists", "saved_artists"],
  ["albums", "saved_albums"],
]) {
  router.delete(`/collections/${route}/:id`, async (req, res) => {
    await db.run(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`, [
      pathId(req, "id"),
      req.user.id,
    ]);
    res.status(204).end();
  });
}

module.exports = router;
