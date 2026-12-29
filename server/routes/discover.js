"use strict";

const { Router } = require("express");
const { db, isDuplicate } = require("../db");
const { requireUser } = require("../lib/auth");
const { loadCatalog } = require("../lib/discover-clips");
const { resolveMedia } = require("../lib/discover-media");
const { HttpError, body, query, pathId } = require("../lib/http");
const itunes = require("../lib/itunes");
const { getOrCreateSong } = require("../lib/songs");
const { isSafeStickerUrl } = require("../lib/text");

const router = Router();
router.use(requireUser);

const getRow = (id) => db.one("SELECT * FROM discover_samples WHERE id = ?", [id]);
const inCatalog = (id) => loadCatalog()?.find((c) => c.id === id) ?? null;

/** Katalogdaki klip ilk beğeni, kayıt ya da yorumda veritabanına yazılır. */
async function ensureRow(id) {
  const row = await getRow(id);
  if (row) return row;
  const clip = inCatalog(id);
  if (!clip) throw new HttpError(404, "Sample not found");
  const { hls_url: _hls, itunes_video_id: _video, ...columns } = clip;
  await db.run("INSERT INTO discover_samples SET ?", [columns]).catch((err) => {
    if (!isDuplicate(err)) throw err;
  });
  return getRow(id);
}

const linking = new Set();

/** Klipleri iTunes ve şarkı kaydıyla eşler; akış beklemesin diye arka planda çalışır. */
async function linkSamples(ids) {
  for (const id of ids) {
    if (linking.has(id)) continue;
    linking.add(id);
    try {
      const row = await getRow(id);
      if (!row || row.song_id) continue;
      const trackId =
        row.itunes_track_id ??
        inCatalog(id)?.itunes_track_id ??
        (await itunes.searchSongs(`${row.artist_name} ${row.title}`, 5)).find((h) => h.trackId)?.trackId;
      if (!trackId) continue;
      const song = await getOrCreateSong({
        itunes_track_id: String(trackId),
        title: row.title,
        artist: row.artist_name,
        album: null,
        genre: null,
        duration_ms: null,
        artwork_url: null,
        preview_url: null,
      });
      await db.run("UPDATE discover_samples SET itunes_track_id = ?, song_id = ? WHERE id = ?", [
        trackId,
        song.id,
        id,
      ]);
    } catch (err) {
      console.warn(`Keşfet klibi ${id} eşlenemedi:`, err.message);
    } finally {
      linking.delete(id);
    }
  }
}

async function countBySample(table, ids) {
  const rows = await db.all(
    `SELECT sample_id, COUNT(*) AS n FROM ${table} WHERE sample_id IN (?) GROUP BY sample_id`,
    [ids]
  );
  return new Map(rows.map((r) => [r.sample_id, r.n]));
}

async function mine(table, userId, ids) {
  const rows = await db.all(
    `SELECT sample_id FROM ${table} WHERE user_id = ? AND sample_id IN (?)`,
    [userId, ids]
  );
  return new Set(rows.map((r) => r.sample_id));
}

async function samplesOut(userId, samples) {
  if (!samples.length) return [];
  const ids = samples.map((s) => s.id);
  linkSamples(ids);
  const [rows, likes, saves, comments, liked, saved, media] = await Promise.all([
    db.all("SELECT id, itunes_track_id, song_id FROM discover_samples WHERE id IN (?)", [ids]),
    countBySample("discover_sample_likes", ids),
    countBySample("discover_sample_saves", ids),
    countBySample("discover_sample_comments", ids),
    mine("discover_sample_likes", userId, ids),
    mine("discover_sample_saves", userId, ids),
    resolveMedia(samples, loadCatalog() ?? []),
  ]);
  const stored = new Map(rows.map((r) => [r.id, r]));
  return samples.map((s) => ({
    id: s.id,
    artist_name: s.artist_name,
    title: s.title,
    ...media.get(s.id),
    itunes_track_id: stored.get(s.id)?.itunes_track_id ?? s.itunes_track_id,
    song_id: stored.get(s.id)?.song_id ?? null,
    sort_order: s.sort_order,
    likes_count: likes.get(s.id) ?? 0,
    saves_count: saves.get(s.id) ?? 0,
    comments_count: comments.get(s.id) ?? 0,
    liked_by_me: liked.has(s.id),
    saved_by_me: saved.has(s.id),
  }));
}

const allSamples = async () =>
  loadCatalog() ?? (await db.all("SELECT * FROM discover_samples ORDER BY sort_order, id"));

router.get("/feed", async (req, res) => {
  res.json(await samplesOut(req.user.id, await allSamples()));
});

router.get("/by-artist", async (req, res) => {
  const artist = query(req).str("artist", { required: true, min: 1, max: 255 }).trim().toLowerCase();
  const samples = (await allSamples()).filter((s) => s.artist_name.trim().toLowerCase() === artist);
  res.json(await samplesOut(req.user.id, samples));
});

router.get("/saved", async (req, res) => {
  const rows = await db.all(
    `SELECT d.* FROM discover_sample_saves v JOIN discover_samples d ON d.id = v.sample_id
     WHERE v.user_id = ? ORDER BY v.created_at DESC`,
    [req.user.id]
  );
  const catalog = new Map((loadCatalog() ?? []).map((c) => [c.id, c]));
  res.json(await samplesOut(req.user.id, rows.map((r) => catalog.get(r.id) ?? r)));
});

router.get("/video-for-song/:id", async (req, res) => {
  const row = await db.one("SELECT * FROM discover_samples WHERE song_id = ? LIMIT 1", [
    pathId(req, "id"),
  ]);
  if (!row) throw new HttpError(404, "No discover clip linked to this song");
  const clip = inCatalog(row.id) ?? row;
  const media = (await resolveMedia([clip], loadCatalog() ?? [])).get(clip.id);
  if (!media.video_url && !media.hls_url) throw new HttpError(404, "No video for this clip");
  res.json({ video_url: media.video_url, hls_url: media.hls_url, discover_sample_id: row.id });
});

router.get("/samples/:id", async (req, res) => {
  const id = pathId(req, "id");
  const sample = inCatalog(id) ?? (await getRow(id));
  if (!sample) throw new HttpError(404, "Sample not found");
  res.json((await samplesOut(req.user.id, [sample]))[0]);
});

for (const [action, table, countKey] of [
  ["like", "discover_sample_likes", "likes_count"],
  ["save", "discover_sample_saves", "saves_count"],
]) {
  router.post(`/samples/:id/${action}`, async (req, res) => {
    const id = pathId(req, "id");
    await ensureRow(id);
    const removed = await db.run(`DELETE FROM ${table} WHERE user_id = ? AND sample_id = ?`, [
      req.user.id,
      id,
    ]);
    const active = !removed.affectedRows;
    if (active) {
      await db.run(`INSERT IGNORE INTO ${table} (user_id, sample_id) VALUES (?, ?)`, [
        req.user.id,
        id,
      ]);
    }
    const count = (await countBySample(table, [id])).get(id) ?? 0;
    res.json({ active, likes_count: null, saves_count: null, [countKey]: count });
  });
}

const COMMENT_SQL = `
  SELECT c.id, u.username, c.body, c.created_at, c.parent_id, pu.username AS reply_to_username
  FROM discover_sample_comments c
  JOIN users u ON u.id = c.user_id
  LEFT JOIN discover_sample_comments p ON p.id = c.parent_id
  LEFT JOIN users pu ON pu.id = p.user_id`;

router.get("/samples/:id/comments", async (req, res) => {
  const id = pathId(req, "id");
  if (!inCatalog(id) && !(await getRow(id))) throw new HttpError(404, "Sample not found");
  res.json(await db.all(`${COMMENT_SQL} WHERE c.sample_id = ? ORDER BY c.created_at, c.id`, [id]));
});

router.post("/samples/:id/comments", async (req, res) => {
  const id = pathId(req, "id");
  const input = body(req);
  const text = input.str("body", { required: true, min: 1, max: 2000 }).trim();
  const parentId = input.int("parent_id");
  await ensureRow(id);
  if (parentId !== null) {
    const parent = await db.one("SELECT sample_id FROM discover_sample_comments WHERE id = ?", [
      parentId,
    ]);
    if (parent?.sample_id !== id) throw new HttpError(400, "Invalid parent comment");
  }
  if (/^https:\/\/\S+$/.test(text) && !isSafeStickerUrl(text)) {
    throw new HttpError(400, "GIF URL must use an allowed host (Giphy, Tenor, Discord CDN).");
  }
  const { insertId } = await db.run(
    "INSERT INTO discover_sample_comments (user_id, sample_id, parent_id, body) VALUES (?, ?, ?, ?)",
    [req.user.id, id, parentId, text]
  );
  res.json(await db.one(`${COMMENT_SQL} WHERE c.id = ?`, [insertId]));
});

module.exports = router;
