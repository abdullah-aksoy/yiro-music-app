"use strict";

const { Router } = require("express");
const { db, isDuplicate } = require("../db");
const { requireUser } = require("../lib/auth");
const { HttpError, body, pathId } = require("../lib/http");
const store = require("../lib/songs");

const router = Router();
router.use(requireUser);

async function addFavorite(userId, songId) {
  try {
    await db.run("INSERT INTO favorites (user_id, song_id) VALUES (?, ?)", [userId, songId]);
    return { message: "Added to favorites", song_id: songId };
  } catch (err) {
    if (isDuplicate(err)) return { message: "Already in favorites", song_id: songId };
    throw err;
  }
}

router.get("/", async (req, res) => {
  const rows = await db.all(
    `SELECT ${store.SONG_COLUMNS} FROM songs s JOIN favorites f ON f.song_id = s.id
     WHERE f.user_id = ? ORDER BY f.created_at DESC, f.id DESC`,
    [req.user.id]
  );
  res.json(rows.map(store.songOut));
});

router.post("/by-itunes", async (req, res) => {
  const track = store.readTrack(body(req));
  if (!track) throw new HttpError(400, "iTunes payload is required");
  const song = await store.getOrCreateSong(track);
  res.status(201).json(await addFavorite(req.user.id, song.id));
});

router.post("/:id", async (req, res) => {
  const id = pathId(req, "id");
  if (!(await store.getSong(id))) throw new HttpError(404, "Song not found");
  res.status(201).json(await addFavorite(req.user.id, id));
});

router.delete("/:id", async (req, res) => {
  const { affectedRows } = await db.run("DELETE FROM favorites WHERE user_id = ? AND song_id = ?", [
    req.user.id,
    pathId(req, "id"),
  ]);
  if (!affectedRows) throw new HttpError(404, "Favorite not found");
  res.status(204).end();
});

module.exports = router;
