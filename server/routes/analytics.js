"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser } = require("../lib/auth");
const { invalid, query } = require("../lib/http");
const itunes = require("../lib/itunes");
const { normalizeText, escapeLike } = require("../lib/text");

const router = Router();
router.use(requireUser);

function rangeParams(req, { limit = 10, minLimit = 1 } = {}) {
  const q = query(req);
  const days = q.int("days", { fallback: 30, min: 1, max: 365 });
  return {
    limit: q.int("limit", { fallback: limit, min: minLimit, max: 50 }),
    since: new Date(Date.now() - days * 86_400_000),
  };
}

const topTracks = (where, params, limit) =>
  db.all(
    `SELECT s.id AS song_id, s.title, s.artist, h.plays, s.artwork_url
     FROM (SELECT song_id, COUNT(*) AS plays FROM listening_history
           WHERE song_id IS NOT NULL AND ${where} GROUP BY song_id) h
     JOIN songs s ON s.id = h.song_id
     ORDER BY h.plays DESC, s.id LIMIT ?`,
    [...params, limit]
  );

router.get("/top-tracks", async (req, res) => {
  const { limit, since } = rangeParams(req);
  res.json(await topTracks("user_id = ? AND listened_at >= ?", [req.user.id, since], limit));
});

router.get("/trending-tracks", async (req, res) => {
  const { limit, since } = rangeParams(req, { limit: 20 });
  res.json(await topTracks("listened_at >= ?", [since], limit));
});

async function topArtists(userId, since, limit) {
  const rows = await db.all(
    `SELECT s.artist, COUNT(*) AS plays,
            SUBSTRING_INDEX(MAX(CASE WHEN s.artwork_url <> ''
              THEN CONCAT(h.listened_at, '|', s.artwork_url) END), '|', -1) AS artwork_url
     FROM listening_history h JOIN songs s ON s.id = h.song_id
     WHERE h.user_id = ? AND h.listened_at >= ?
     GROUP BY s.artist ORDER BY plays DESC, s.artist LIMIT ?`,
    [userId, since, limit]
  );
  return rows;
}

router.get("/top-artists", async (req, res) => {
  const { limit, since } = rangeParams(req);
  res.json(await topArtists(req.user.id, since, limit));
});

router.get("/top-genres", async (req, res) => {
  const { limit, since } = rangeParams(req);
  res.json(
    await db.all(
      `SELECT s.genre, COUNT(*) AS plays FROM listening_history h JOIN songs s ON s.id = h.song_id
       WHERE h.user_id = ? AND h.listened_at >= ? AND s.genre <> ''
       GROUP BY s.genre ORDER BY plays DESC, s.genre LIMIT ?`,
      [req.user.id, since, limit]
    )
  );
});

router.get("/top-tracks-by-genre", async (req, res) => {
  const genre = query(req).str("genre", { required: true, min: 1, max: 128 }).trim();
  const { limit, since } = rangeParams(req);
  if (!genre) return res.json([]);
  res.json(
    await topTracks(
      `user_id = ? AND listened_at >= ? AND song_id IN
         (SELECT id FROM songs WHERE genre COLLATE utf8mb4_unicode_ci LIKE ?)`,
      [req.user.id, since, escapeLike(genre)],
      limit
    )
  );
});

router.get("/popular-artists", async (req, res) => {
  const { limit, since } = rangeParams(req, { limit: 40, minLimit: 15 });
  const merged = new Map();
  const add = (artist, item) => {
    const key = normalizeText(artist);
    if (key && !merged.has(key) && merged.size < limit) merged.set(key, { artist, ...item });
  };
  for (const row of await topArtists(req.user.id, since, limit)) {
    add(row.artist.trim(), {
      artwork_url: row.artwork_url,
      source: "personal",
      score: row.plays,
      reason: "Because you listened",
    });
  }
  if (merged.size < limit) {
    for (const row of await itunes.trendingArtists(limit * 2)) {
      add(row.artist, {
        artwork_url: row.artwork_url,
        source: "trending",
        score: null,
        reason: "Trending in Turkiye",
      });
    }
  }
  res.json([...merged.values()]);
});

/** Kapak her açılışta aynı kalsın: en eski albümün kapağı, yoksa ilk şarkınınki. */
function stableArtwork(albums, songs) {
  const [album] = albums
    .filter((a) => a.artwork_url)
    .sort(
      (a, b) =>
        itunes.compareText(a.release_date ?? "", b.release_date ?? "") ||
        itunes.compareText(a.title.toLowerCase(), b.title.toLowerCase())
    );
  return album?.artwork_url ?? songs.find((s) => s.artwork_url)?.artwork_url ?? null;
}

const SONGS_PER_LOOKUP = 200;

router.get("/artist-detail", async (req, res) => {
  const q = query(req);
  const name = q.str("artist", { required: true, min: 1, max: 255 }).trim();
  const limit = q.int("songs_limit", { fallback: 10_000, min: 1, max: 10_000 });
  const depth = q.str("catalog_depth", { fallback: "full" });
  if (!["fast", "full"].includes(depth)) {
    throw invalid("catalog_depth", "Input should be 'fast' or 'full'");
  }
  const fallback = {
    artist: name || "Unknown",
    artist_id: null,
    artist_artwork_url: null,
    songs: [],
    songs_limit: limit,
    total_songs_available: 0,
    has_more: false,
    source: "fallback",
    catalog_complete: true,
  };
  try {
    const artist = await itunes.findArtist(name);
    if (!artist?.artistId) return res.json(fallback);
    const full = depth === "full";
    const { songs, albums } = full
      ? await itunes.artistCatalog(artist.artistId)
      : { songs: itunes.sortCatalog(await itunes.artistSongs(artist.artistId)), albums: [] };
    res.json({
      artist: artist.artistName || name,
      artist_id: artist.artistId,
      artist_artwork_url: stableArtwork(albums, songs),
      songs: songs.slice(0, limit),
      songs_limit: limit,
      total_songs_available: songs.length,
      has_more: songs.length > limit || (!full && songs.length >= SONGS_PER_LOOKUP),
      source: "itunes",
      catalog_complete: full,
    });
  } catch (err) {
    console.warn("artist-detail:", err.message);
    res.json(fallback);
  }
});

/** iTunes'a ulaşılamazsa arayüz boş liste gösterir. */
const orEmpty = (promise) =>
  promise.catch((err) => {
    console.warn("iTunes:", err.message);
    return [];
  });

router.get("/artist-albums", async (req, res) => {
  const q = query(req);
  const name = q.str("artist", { required: true, min: 1, max: 255 }).trim();
  const limit = q.int("limit", { fallback: 100, min: 1, max: 200 });
  const load = async () => {
    const artist = await itunes.findArtist(name);
    return artist?.artistId ? itunes.artistAlbums(artist.artistId, limit) : [];
  };
  res.json(await orEmpty(load()));
});

router.get("/album-tracks", async (req, res) => {
  const q = query(req);
  const id = q.int("collection_id", { required: true, min: 1, max: Number.MAX_SAFE_INTEGER });
  const limit = q.int("limit", { fallback: 200, min: 1, max: 200 });
  res.json(await orEmpty(itunes.albumTracks(id, limit)));
});

module.exports = router;
