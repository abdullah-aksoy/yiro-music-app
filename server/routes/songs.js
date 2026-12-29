"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Router } = require("express");
const { settings } = require("../config");
const { db, isDuplicate } = require("../db");
const { requireUser, requireUserOrQueryToken } = require("../lib/auth");
const { HttpError, body, query, pathId } = require("../lib/http");
const store = require("../lib/songs");

const router = Router();

/** Müzik klasörünün dışına çıkan yollarda null döner. */
function insideMusicDir(file) {
  const resolved = path.resolve(settings.musicDir, file.trim().replace(/\\/g, "/"));
  return resolved.startsWith(settings.musicDir + path.sep) ? resolved : null;
}

const sendFile = (res, file, notFound) => {
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, notFound);
  res.sendFile(file, { dotfiles: "deny" });
};

function localFilePath(value) {
  const raw = (value ?? "").trim().replace(/\\/g, "/");
  if (!raw) throw new HttpError(400, "file_path is required for local songs");
  if (path.posix.isAbsolute(raw) || /^[a-z]:/i.test(raw)) {
    throw new HttpError(400, "Absolute file_path is not allowed");
  }
  if (raw.split("/").includes("..")) {
    throw new HttpError(400, "Parent directory traversal is not allowed");
  }
  return path.posix.normalize(raw);
}

router.get("/songs", requireUser, async (req, res) => {
  const q = query(req);
  const rows = await db.all(
    `SELECT ${store.SONG_COLUMNS} FROM songs s ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [q.int("limit", { fallback: 50, min: 1, max: 200 }), q.int("skip", { fallback: 0, min: 0 })]
  );
  res.json(rows.map(store.songOut));
});

router.get("/songs/artwork", requireUserOrQueryToken, (req, res) => {
  const file = insideMusicDir(query(req).str("path", { required: true, min: 1, max: 2048 }));
  if (!file) throw new HttpError(400, "Invalid artwork path");
  sendFile(res, file, "Artwork file not found");
});

router.post("/songs/by-itunes", requireUser, async (req, res) => {
  const track = store.readTrack(body(req));
  if (!track) throw new HttpError(400, "iTunes payload is required");
  res.json(store.songOut(await store.getOrCreateSong(track)));
});

async function relations(userId, ids) {
  const existing = new Set(
    (await db.all("SELECT id FROM songs WHERE id IN (?)", [ids])).map((r) => r.id)
  );
  const favorites = new Set(
    (await db.all("SELECT song_id FROM favorites WHERE user_id = ? AND song_id IN (?)", [userId, ids]))
      .map((r) => r.song_id)
  );
  const links = await db.all(
    `SELECT ps.song_id, p.id, p.name FROM playlist_songs ps JOIN playlists p ON p.id = ps.playlist_id
     WHERE (p.user_id = ? OR p.id IN (SELECT playlist_id FROM playlist_collaborators WHERE user_id = ?))
       AND ps.song_id IN (?) ORDER BY p.name`,
    [userId, userId, ids]
  );
  return ids
    .filter((id) => existing.has(id))
    .map((id) => ({
      song_id: id,
      favorited: favorites.has(id),
      playlists: links.filter((l) => l.song_id === id).map((l) => ({ id: l.id, name: l.name })),
    }));
}

router.post("/songs/relations/batch", requireUser, async (req, res) => {
  res.json(await relations(req.user.id, [...new Set(body(req).ids("song_ids", 50))]));
});

router.get("/songs/:id/relations", requireUser, async (req, res) => {
  const [found] = await relations(req.user.id, [pathId(req, "id")]);
  if (!found) throw new HttpError(404, "Song not found");
  res.json(found);
});

router.get("/songs/:id", requireUser, async (req, res) => {
  const song = await store.getSong(pathId(req, "id"));
  if (!song) throw new HttpError(404, "Song not found");
  res.json(store.songOut(await store.backfillArtwork(song)));
});

router.post("/songs", requireUser, async (req, res) => {
  const input = body(req);
  input.str("title", { required: true, max: 512 });
  input.str("artist", { required: true, max: 512 });
  const isLocal = input.bool("is_local", { fallback: true });
  const filePath = input.str("file_path", { max: 2048 });
  try {
    const { insertId } = await db.run("INSERT INTO songs SET ?", [
      {
        ...store.readTrack(input),
        is_local: isLocal,
        file_path: isLocal ? localFilePath(filePath) : null,
      },
    ]);
    res.status(201).json(store.songOut(await store.getSong(insertId)));
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, "Song already exists with this iTunes track id");
    throw err;
  }
});

router.get("/stream/:id", requireUserOrQueryToken, async (req, res) => {
  const song = await store.getSong(pathId(req, "id"));
  if (!song) throw new HttpError(404, "Song not found");
  if (!song.file_path) throw new HttpError(400, "Song has no local file path for streaming");
  const file = insideMusicDir(song.file_path);
  if (!file) throw new HttpError(400, "Audio file path escapes music directory");
  // sendFile, Range isteklerini (ileri/geri sarma) kendisi karşılar.
  sendFile(res, file, "Audio file not found");
});

module.exports = router;
