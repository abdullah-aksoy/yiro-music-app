"use strict";

const { settings } = require("../config");
const { normalizeText } = require("./text");

const CACHE_TTL_MS = 300_000;
const CACHE_MAX = 500;
const cache = new Map();

/** iTunes CDN kapaklarının büyük sürümünü tercih et (100x100bb -> 600x600bb). */
function upgradeArtwork(url) {
  if (!url) return url ?? null;
  const s = String(url).trim();
  if (!s.toLowerCase().includes("mzstatic.com")) return s;
  return s.replace(/\/\d+x\d+bb\//gi, "/600x600bb/").replace(/(?<!\d)(30x30|60x60|100x100)bb/g, "600x600bb");
}

async function getJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at <= CACHE_TTL_MS) return hit.payload;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`iTunes ${res.status}`);
  const payload = await res.json();
  cache.delete(url);
  cache.set(url, { at: Date.now(), payload });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return payload;
}

const searchUrl = (term, params) =>
  `${settings.itunesBaseUrl}/search?${new URLSearchParams({
    term,
    media: "music",
    country: settings.itunesCountry,
    ...params,
  })}`;
// Ülke verilmezse Apple ABD mağazasına bakar; Türkçe albümlerin çoğu orada boş döner.
const lookupUrl = (id, params = {}) =>
  `${settings.itunesBaseUrl}/lookup?${new URLSearchParams({ id, country: settings.itunesCountry, ...params })}`;

const results = async (url) => (await getJson(url)).results ?? [];
const isSong = (item) => item.wrapperType === "track" && item.kind === "song";

function toArtistSong(item) {
  return {
    artist_id: item.artistId ?? null,
    artist: item.artistName || "Unknown",
    collection_id: item.collectionId ?? null,
    album: item.collectionName ?? null,
    collection_view_url: item.collectionViewUrl ?? null,
    itunes_track_id: item.trackId ? String(item.trackId) : null,
    title: item.trackName || item.collectionName || "Unknown",
    genre: item.primaryGenreName ?? null,
    duration_ms: item.trackTimeMillis ?? null,
    artwork_url: upgradeArtwork(item.artworkUrl100 || item.artworkUrl60),
    preview_url: item.previewUrl ?? null,
    track_number: item.trackNumber ?? null,
    track_view_url: item.trackViewUrl ?? null,
  };
}

const searchSongs = (term, limit = 10) => results(searchUrl(term, { entity: "song", limit }));

async function lookupSong(trackId) {
  const songs = (await results(lookupUrl(trackId))).filter((i) => i.kind === "song");
  return songs.find((i) => Number(i.trackId) === Number(trackId)) ?? songs[0] ?? null;
}

/** Birden çok şarkı ve klibi tek istekte getirir (Apple sınırı 200). */
const lookupMany = (ids) => results(lookupUrl(ids.slice(0, 200).join(",")));

const TREND_SEEDS = [
  "turkiye top songs",
  "turkce pop",
  "turkce rap",
  "arabesk",
  "turk sanat muzigi",
  "turk rock",
];

async function trendingArtists(limit) {
  const perSeed = Math.max(10, Math.min(25, limit));
  const pages = await Promise.allSettled(TREND_SEEDS.map((term) => searchSongs(term, perSeed)));
  const unique = new Map();
  for (const item of pages.flatMap((p) => (p.status === "fulfilled" ? p.value : []))) {
    const artist = String(item.artistName ?? "").trim();
    const key = normalizeText(artist);
    if (!key || unique.has(key)) continue;
    unique.set(key, { artist, artwork_url: item.artworkUrl100 || item.artworkUrl60 || null });
    if (unique.size >= limit) break;
  }
  return [...unique.values()];
}

/** Yalnızca adı birebir (normalize) eşleşen sanatçıyı döner; ilk sonuca düşmez. */
async function findArtist(name) {
  const target = normalizeText(name);
  if (!target) return null;
  const items = await results(
    searchUrl(name, { entity: "musicArtist", limit: 20, attribute: "artistTerm" })
  );
  return items.find((i) => normalizeText(i.artistName) === target) ?? null;
}

const artistSongs = async (artistId) =>
  (await results(lookupUrl(artistId, { entity: "song", limit: 200, sort: "recent" })))
    .filter(isSong)
    .map(toArtistSong);

const albumTracks = async (collectionId, limit = 200) =>
  (await results(lookupUrl(collectionId, { entity: "song", limit: 200 })))
    .filter(isSong)
    .map(toArtistSong)
    .slice(0, limit);

async function artistAlbums(artistId, limit = 200) {
  const unique = new Map();
  for (const item of await results(lookupUrl(artistId, { entity: "album", limit: 200 }))) {
    if (item.wrapperType !== "collection" || item.collectionType !== "Album") continue;
    if (!Number.isInteger(item.collectionId) || unique.has(item.collectionId)) continue;
    unique.set(item.collectionId, {
      collection_id: item.collectionId,
      title: item.collectionName || "Unknown album",
      artist: item.artistName || "Unknown",
      artwork_url: upgradeArtwork(item.artworkUrl100 || item.artworkUrl60),
      track_count: item.trackCount || 0,
      release_date: item.releaseDate ?? null,
      collection_view_url: item.collectionViewUrl ?? null,
    });
  }
  return [...unique.values()].slice(0, limit);
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortCatalog = (songs) =>
  [...songs].sort(
    (a, b) =>
      compareText((a.album ?? "").toLowerCase(), (b.album ?? "").toLowerCase()) ||
      (a.track_number ?? 0) - (b.track_number ?? 0) ||
      compareText(a.title.toLowerCase(), b.title.toLowerCase())
  );

/** Apple tek sorguda en çok 200 şarkı döner; tam katalog için albümler tek tek gezilir. */
async function artistCatalog(artistId) {
  const [quick, albums] = await Promise.all([artistSongs(artistId), artistAlbums(artistId)]);
  const byId = new Map();
  const add = (songs) => {
    for (const s of songs) {
      if (s.itunes_track_id && !byId.has(s.itunes_track_id)) byId.set(s.itunes_track_id, s);
    }
  };
  add(quick);
  const pending = [...albums];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (pending.length) {
        add(await albumTracks(pending.shift().collection_id).catch(() => []));
      }
    })
  );
  return { songs: sortCatalog(byId.values()), albums };
}

module.exports = {
  upgradeArtwork,
  searchSongs,
  lookupSong,
  lookupMany,
  trendingArtists,
  findArtist,
  artistSongs,
  albumTracks,
  artistAlbums,
  artistCatalog,
  sortCatalog,
  compareText,
};
