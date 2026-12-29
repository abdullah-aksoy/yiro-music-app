"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { settings, PROJECT_ROOT } = require("../config");
const itunes = require("./itunes");

const STATIC_DIR = path.join(PROJECT_ROOT, "app/static");
const TTL_MS = 6 * 3_600_000;
const RETRY_MS = 60_000;

/** Sunucuda bulunmayan yerel klip oynatılamaz; uzak adresler olduğu gibi kullanılır. */
function isPlayable(url) {
  if (!url) return false;
  if (!url.startsWith("/ui/")) return true;
  return fs.existsSync(path.join(STATIC_DIR, url.slice("/ui/".length)));
}

let cached = { key: "", nextAt: 0, items: new Map() };
let loading = null;

/** Kliplerin iTunes kayıtları tek sorguda alınır; Apple yanıt vermezse eldeki kayıtlarla sürer. */
async function itunesItems(ids) {
  const key = ids.join(",");
  if (cached.key === key && Date.now() < cached.nextAt) return cached.items;
  loading ??= itunes
    .lookupMany(ids)
    .then((list) => {
      cached = { key, nextAt: Date.now() + TTL_MS, items: new Map(list.map((i) => [i.trackId, i])) };
    })
    .catch((err) => {
      console.warn("Keşfet önizlemeleri alınamadı:", err.message);
      cached = { key, nextAt: Date.now() + RETRY_MS, items: cached.items };
    })
    .finally(() => {
      loading = null;
    });
  await loading;
  return cached.items;
}

/**
 * Klip dosyası varsa o, yoksa şarkının resmî klip önizlemesi, o da yoksa ses önizlemesi.
 * Dönen harita: klip id -> { video_url, hls_url, audio_url, poster_url }.
 */
async function resolveMedia(clips, catalog) {
  const missing = clips.some((c) => !isPlayable(c.video_url) && !c.hls_url);
  const ids = catalog.flatMap((c) => [c.itunes_video_id, c.itunes_track_id]).filter(Boolean);
  const items = missing && ids.length ? await itunesItems([...new Set(ids)]) : new Map();
  return new Map(
    clips.map((clip) => {
      const own = isPlayable(clip.video_url);
      const entry = catalog.find((c) => c.id === clip.id);
      const video = items.get(entry?.itunes_video_id);
      const song = items.get(entry?.itunes_track_id);
      const art = song?.artworkUrl100 ?? video?.artworkUrl100 ?? null;
      return [
        clip.id,
        {
          video_url: own ? clip.video_url : (video?.previewUrl ?? null),
          hls_url: clip.hls_url ?? null,
          audio_url: song?.previewUrl ?? null,
          poster_url: itunes.upgradeArtwork(art),
          is_preview: !own && !clip.hls_url,
        },
      ];
    })
  );
}

module.exports = { resolveMedia, isPlayable };
