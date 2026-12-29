"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser } = require("../lib/auth");
const { HttpError, body, pathId } = require("../lib/http");
const store = require("../lib/songs");

const router = Router();
router.use(requireUser);

const itemOut = (row) => ({ ...row, is_local: Boolean(row.is_local) });
/** Bir kullanıcının kuyruk değişiklikleri sıraya girer; konumlar karışmaz. */
const lock = (tx, userId) => tx.one("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);

router.get("/", async (req, res) => {
  const rows = await db.all("SELECT * FROM queue_items WHERE user_id = ? ORDER BY position, id", [
    req.user.id,
  ]);
  res.json(rows.map(itemOut));
});

router.post("/items", async (req, res) => {
  const input = body(req);
  const songId = input.int("song_id");
  const position = input.int("position", { min: 0 });
  const track = store.readTrack(input);
  const song = songId ? await store.getSong(songId) : track && (await store.getOrCreateSong(track));
  if (!song) throw new HttpError(400, "Song payload is invalid");

  const userId = req.user.id;
  const id = await db.tx(async (tx) => {
    await lock(tx, userId);
    const { next } = await tx.one(
      "SELECT COALESCE(MAX(position) + 1, 0) AS next FROM queue_items WHERE user_id = ?",
      [userId]
    );
    const at = Math.min(position ?? next, next);
    await tx.run(
      "UPDATE queue_items SET position = position + 1 WHERE user_id = ? AND position >= ?",
      [userId, at]
    );
    const { insertId } = await tx.run("INSERT INTO queue_items SET ?", [
      {
        user_id: userId,
        position: at,
        song_id: song.id,
        title: song.title,
        artist: song.artist,
        album: song.album,
        artwork_url: song.artwork_url,
        preview_url: song.preview_url,
        is_local: song.is_local,
        file_path: song.file_path,
        duration_ms: song.duration_ms,
      },
    ]);
    return insertId;
  });
  res.status(201).json(itemOut(await db.one("SELECT * FROM queue_items WHERE id = ?", [id])));
});

router.delete("/items/:id", async (req, res) => {
  const id = pathId(req, "id");
  const userId = req.user.id;
  await db.tx(async (tx) => {
    await lock(tx, userId);
    const item = await tx.one("SELECT position FROM queue_items WHERE id = ? AND user_id = ?", [
      id,
      userId,
    ]);
    if (!item) throw new HttpError(404, "Queue item not found");
    await tx.run("DELETE FROM queue_items WHERE id = ?", [id]);
    await tx.run(
      "UPDATE queue_items SET position = position - 1 WHERE user_id = ? AND position > ?",
      [userId, item.position]
    );
  });
  res.status(204).end();
});

router.post("/clear", async (req, res) => {
  await db.run("DELETE FROM queue_items WHERE user_id = ?", [req.user.id]);
  res.status(204).end();
});

router.patch("/reorder", async (req, res) => {
  const ids = body(req).ids("item_ids", 2000);
  const userId = req.user.id;
  await db.tx(async (tx) => {
    await lock(tx, userId);
    const rows = await tx.all("SELECT id FROM queue_items WHERE user_id = ?", [userId]);
    const current = new Set(rows.map((r) => r.id));
    if (
      ids.length !== current.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => current.has(id))
    ) {
      throw new HttpError(400, "item_ids mismatch with existing queue");
    }
    await tx.run("UPDATE queue_items SET position = FIELD(id, ?) - 1 WHERE user_id = ?", [
      ids,
      userId,
    ]);
  });
  res.json({ message: "Queue reordered" });
});

module.exports = router;
