"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser } = require("../lib/auth");
const { query } = require("../lib/http");
const itunes = require("../lib/itunes");
const { normalizeText, escapeLike } = require("../lib/text");
const store = require("../lib/songs");

const router = Router();

const toSearchSong = (item) => ({
  id: null,
  title: item.trackName || item.collectionName || "Unknown",
  artist: item.artistName || "Unknown",
  album: item.collectionName ?? null,
  genre: item.primaryGenreName ?? null,
  duration_ms: item.trackTimeMillis ?? null,
  artwork_url: itunes.upgradeArtwork(item.artworkUrl100 || item.artworkUrl60),
  preview_url: item.previewUrl ?? null,
  file_path: null,
  itunes_track_id: item.trackId ? String(item.trackId) : null,
  is_local: false,
  created_at: null,
});

function songKeys(song) {
  const keys = [];
  if (song.itunes_track_id) keys.push(`itunes:${song.itunes_track_id}`);
  const title = normalizeText(song.title);
  const artist = normalizeText(song.artist);
  if (title && artist) keys.push(`title_artist:${title}:${artist}`);
  return keys;
}

router.get("/", requireUser, async (req, res) => {
  const term = query(req).str("q", { required: true, min: 1, max: 256 }).trim();
  if (!term) return res.json({ source: "empty", songs: [] });

  const like = `%${escapeLike(term)}%`;
  const [rows, remote] = await Promise.all([
    db.all(
      `SELECT ${store.SONG_COLUMNS} FROM songs s
       WHERE s.title COLLATE utf8mb4_unicode_ci LIKE ? OR s.artist COLLATE utf8mb4_unicode_ci LIKE ?
       ORDER BY s.created_at DESC, s.id DESC LIMIT 20`,
      [like, like]
    ),
    itunes.searchSongs(term, 20).catch((err) => {
      console.warn("iTunes araması:", err.message);
      return null;
    }),
  ]);
  const local = rows
    .map(store.songOut)
    .map((s) => ({ ...s, artwork_url: itunes.upgradeArtwork(s.artwork_url) }));
  const fromItunes = (remote ?? []).map(toSearchSong);

  // Sanatçısı bilinmeyen yerel kayıt varsa aynı adlı iTunes sonucu gizlenir.
  const unknownArtistTitles = new Set(
    local
      .filter((s) => ["", "unknown"].includes(normalizeText(s.artist)))
      .map((s) => normalizeText(s.title))
      .filter(Boolean)
  );
  const seen = new Set();
  const songs = [...local, ...fromItunes].filter((song) => {
    if (!song.is_local && unknownArtistTitles.has(normalizeText(song.title))) return false;
    const keys = songKeys(song);
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });

  let source = "empty";
  if (local.length && fromItunes.length) source = "mixed";
  else if (fromItunes.length) source = "itunes_only";
  else if (!remote) source = "itunes_unavailable";
  else if (local.length) source = "local_only";
  res.json({ source, songs });
});

module.exports = router;
