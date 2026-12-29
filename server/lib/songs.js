"use strict";

const { db, isDuplicate } = require("../db");
const itunes = require("./itunes");

const SONG_COLUMNS =
  "s.id, s.title, s.artist, s.album, s.genre, s.duration_ms, s.artwork_url, s.preview_url, " +
  "s.file_path, s.itunes_track_id, s.is_local, s.created_at";

const songOut = (row) => ({
  id: row.id,
  title: row.title,
  artist: row.artist,
  album: row.album,
  genre: row.genre,
  duration_ms: row.duration_ms,
  artwork_url: row.artwork_url,
  preview_url: row.preview_url,
  file_path: row.file_path,
  itunes_track_id: row.itunes_track_id,
  is_local: Boolean(row.is_local),
  created_at: row.created_at,
});

const getSong = (id) => db.one(`SELECT ${SONG_COLUMNS} FROM songs s WHERE s.id = ?`, [id]);

/** Formdan gelen iTunes alanları; hiçbiri doluysa null. */
function readTrack(input) {
  const track = {
    itunes_track_id: input.str("itunes_track_id", { max: 32 }),
    title: input.str("title", { max: 512 }),
    artist: input.str("artist", { max: 512 }),
    album: input.str("album", { max: 512 }),
    genre: input.str("genre", { max: 128 }),
    duration_ms: input.int("duration_ms"),
    artwork_url: input.str("artwork_url", { max: 2048 }),
    preview_url: input.str("preview_url", { max: 2048 }),
  };
  const hasData = Object.values(track).some((v) => v !== null && v !== "");
  return hasData ? track : null;
}

const numericTrackId = (value) => (/^\d+$/.test(value ?? "") ? Number(value) : null);

const lookup = (trackId) =>
  itunes.lookupSong(trackId).catch((err) => {
    console.warn("iTunes lookup atlandı:", err.message);
    return null;
  });

/** iTunes kimliği olup kapağı olmayan şarkıyı tamamlar. */
async function backfillArtwork(song) {
  const trackId = numericTrackId(song.itunes_track_id);
  if (trackId === null || song.artwork_url?.trim()) return song;
  const item = await lookup(trackId);
  if (!item) return song;
  const next = {
    artwork_url: itunes.upgradeArtwork(item.artworkUrl100 || item.artworkUrl60) || song.artwork_url,
    preview_url: song.preview_url?.trim() ? song.preview_url : (item.previewUrl ?? null),
    duration_ms: song.duration_ms ?? item.trackTimeMillis ?? null,
  };
  await db.run("UPDATE songs SET artwork_url = ?, preview_url = ?, duration_ms = ? WHERE id = ?", [
    next.artwork_url,
    next.preview_url,
    next.duration_ms,
    song.id,
  ]);
  return { ...song, ...next };
}

const findExisting = (track) => {
  if (track.itunes_track_id) {
    return db.one(`SELECT ${SONG_COLUMNS} FROM songs s WHERE s.itunes_track_id = ?`, [
      track.itunes_track_id,
    ]);
  }
  const title = track.title || track.album;
  if (!title || !track.artist) return null;
  return db.one(
    `SELECT ${SONG_COLUMNS} FROM songs s WHERE s.title = ? AND s.artist = ? ORDER BY s.id LIMIT 1`,
    [title, track.artist]
  );
};

async function getOrCreateSong(input) {
  const existing = await findExisting(input);
  if (existing) return backfillArtwork(existing);

  const track = { ...input };
  const trackId = numericTrackId(track.itunes_track_id);
  if (trackId !== null && !track.artwork_url) {
    const item = await lookup(trackId);
    if (item) {
      track.title ||= item.trackName ?? null;
      track.artist ||= item.artistName ?? null;
      track.album ||= item.collectionName ?? null;
      track.genre ||= item.primaryGenreName ?? null;
      track.duration_ms ??= item.trackTimeMillis ?? null;
      track.artwork_url = item.artworkUrl100 || item.artworkUrl60 || null;
      track.preview_url ||= item.previewUrl ?? null;
    }
  }
  try {
    const { insertId } = await db.run("INSERT INTO songs SET ?", [
      {
        title: track.title || track.album || "Unknown",
        artist: track.artist || "Unknown",
        album: track.album || null,
        genre: track.genre || null,
        duration_ms: track.duration_ms,
        artwork_url: itunes.upgradeArtwork(track.artwork_url) || null,
        preview_url: track.preview_url || null,
        itunes_track_id: track.itunes_track_id || null,
        is_local: 0,
      },
    ]);
    return await getSong(insertId);
  } catch (err) {
    // Aynı şarkı bu sırada başka bir istekle eklenmiş olabilir.
    const winner = isDuplicate(err) ? await findExisting(input) : null;
    if (winner) return winner;
    throw err;
  }
}

module.exports = { SONG_COLUMNS, songOut, getSong, readTrack, backfillArtwork, getOrCreateSong };
