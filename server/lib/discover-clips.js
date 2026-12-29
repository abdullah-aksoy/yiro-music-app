"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { settings, PROJECT_ROOT } = require("../config");

const CLIPS_PATH = path.join(PROJECT_ROOT, "app/static/videos/discover-clips.json");

function clipUrl(file) {
  const parts = String(file).trim().replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.includes("..")) return null;
  const base = settings.discoverVideoBaseUrl.replace(/\/+$/, "");
  return `${base || "/ui/videos"}/${parts.join("/")}`;
}

const toInt = (v) => (Number.isInteger(Number(v)) && v !== null && v !== "" ? Number(v) : null);

/** Keşfet kataloğu depodaki JSON'dan gelir; dosya yoksa ya da bozuksa null. */
function loadCatalog() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(CLIPS_PATH, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") console.warn("discover-clips.json okunamadı:", err.message);
    return null;
  }
  const items = Array.isArray(data) ? data : (data?.clips ?? []);
  const clips = [];
  for (const item of items) {
    const id = toInt(item?.id);
    const artist_name = String(item?.artist_name ?? "").trim();
    const title = String(item?.title ?? "").trim();
    const video_url = item?.file ? clipUrl(item.file) : null;
    if (id === null || !artist_name || !title || !video_url) continue;
    const absoluteHls = /^https?:\/\//i.test(item.hls_url ?? "") ? item.hls_url.trim() : null;
    clips.push({
      id,
      artist_name,
      title,
      video_url,
      hls_url: absoluteHls ?? (item.hls ? clipUrl(item.hls) : null),
      itunes_track_id: toInt(item.itunes_track_id ?? null),
      itunes_video_id: toInt(item.itunes_video_id ?? null),
      sort_order: toInt(item.sort_order ?? 0) ?? 0,
    });
  }
  return clips.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}

module.exports = { loadCatalog };
