"use strict";

const { Router } = require("express");
const { db, isDuplicate } = require("../db");
const { requireUser } = require("../lib/auth");
const { HttpError, body, query, pathId } = require("../lib/http");
const playlists = require("./playlists");

/** Kullanıcı takibi, bildirimler, eşitleme ve ses tercihi uçları. */
const router = Router();

router.get("/social/following", requireUser, async (req, res) => {
  res.json(
    await db.all(
      `SELECT u.id AS user_id, u.username, u.avatar_url, u.bio, f.created_at AS followed_at
       FROM user_follows f JOIN users u ON u.id = f.followed_user_id
       WHERE f.follower_user_id = ? ORDER BY f.created_at DESC, f.id DESC`,
      [req.user.id]
    )
  );
});

router.post("/social/follow/:id", requireUser, async (req, res) => {
  const id = pathId(req, "id");
  if (id === req.user.id) throw new HttpError(400, "Cannot follow yourself");
  if (!(await db.one("SELECT id FROM users WHERE id = ?", [id]))) {
    throw new HttpError(404, "User not found");
  }
  await db
    .run("INSERT INTO user_follows (follower_user_id, followed_user_id) VALUES (?, ?)", [
      req.user.id,
      id,
    ])
    .catch((err) => {
      if (!isDuplicate(err)) throw err;
    });
  res.json({ user_id: id, followed: true });
});

router.delete("/social/follow/:id", requireUser, async (req, res) => {
  const id = pathId(req, "id");
  await db.run("DELETE FROM user_follows WHERE follower_user_id = ? AND followed_user_id = ?", [
    req.user.id,
    id,
  ]);
  res.json({ user_id: id, followed: false });
});

router.get("/users/:username/playlists", requireUser, async (req, res) => {
  const owner = await db.one("SELECT id FROM users WHERE username = ?", [req.params.username]);
  if (!owner) throw new HttpError(404, "User not found");
  const rows = await db.all(
    `${playlists.PLAYLIST_SQL} WHERE p.user_id = ? AND p.is_public = 1
     ORDER BY p.updated_at DESC, p.id DESC`,
    [owner.id]
  );
  res.json(await playlists.withFollowState(req.user.id, rows));
});

router.get("/me/following/playlists", requireUser, async (req, res) => {
  const rows = await playlists.listFollowed(req.user.id);
  res.json(rows.map((p) => playlists.playlistOut(p, true)));
});

router.get("/notifications", requireUser, async (req, res) => {
  const q = query(req);
  const limit = q.int("limit", { fallback: 50, min: 1, max: 200 });
  const rows = await playlists.followedUpdates(req.user.id, q.date("since"), limit);
  res.json(
    rows.map((p) => ({
      type: "playlist_updated",
      playlist_id: p.id,
      playlist_name: p.name,
      owner_username: p.owner_username,
      occurred_at: p.updated_at,
    }))
  );
});

router.get("/sync/changes", requireUser, async (req, res) => {
  const q = query(req);
  const since = q.date("since", { required: true });
  const limit = (name) => q.int(name, { fallback: 200, min: 1, max: 1000 });
  const id = req.user.id;
  // Saat, sorgulardan önce alınır; arada eklenen kayıt bir sonraki eşitlemede gelir.
  const serverTime = new Date();
  const [playlistRows, favorites, history] = await Promise.all([
    db.all(
      `${playlists.PLAYLIST_SQL}
       WHERE p.updated_at > ? AND (p.user_id = ? OR (p.is_public = 1 AND EXISTS (
         SELECT 1 FROM playlist_follows f WHERE f.playlist_id = p.id AND f.user_id = ?)))
       ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`,
      [since, id, id, limit("playlist_limit")]
    ),
    db.all(
      `SELECT song_id, created_at FROM favorites WHERE user_id = ? AND created_at > ?
       ORDER BY created_at DESC LIMIT ?`,
      [id, since, limit("favorite_limit")]
    ),
    db.all(
      `SELECT id AS history_id, song_id, listened_at, listened_duration_ms FROM listening_history
       WHERE user_id = ? AND listened_at > ? ORDER BY listened_at DESC LIMIT ?`,
      [id, since, limit("history_limit")]
    ),
  ]);
  res.json({
    since,
    server_time: serverTime,
    playlists: playlistRows.map((p) => ({
      playlist_id: p.id,
      name: p.name,
      owner_username: p.owner_username,
      is_public: Boolean(p.is_public),
      updated_at: p.updated_at,
    })),
    favorites,
    history,
  });
});

async function audioPreferences(userId) {
  await db.run("INSERT IGNORE INTO audio_preferences (user_id) VALUES (?)", [userId]);
  return db.one("SELECT user_id, volume, updated_at FROM audio_preferences WHERE user_id = ?", [
    userId,
  ]);
}

router.get("/audio/preferences", requireUser, async (req, res) => {
  res.json(await audioPreferences(req.user.id));
});

router.put("/audio/preferences", requireUser, async (req, res) => {
  const volume = body(req).num("volume", { min: 0, max: 1, fallback: 0.9 });
  await audioPreferences(req.user.id);
  await db.run("UPDATE audio_preferences SET volume = ?, updated_at = ? WHERE user_id = ?", [
    volume,
    new Date(),
    req.user.id,
  ]);
  res.json(await audioPreferences(req.user.id));
});

module.exports = router;
