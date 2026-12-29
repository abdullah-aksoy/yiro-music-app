"use strict";

const { test, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
require("./setup"); // test ortam değişkenleri
const itunes = require("../lib/itunes");
const { resolveMedia } = require("../lib/discover-media");

afterEach(() => mock.restoreAll());

const clip = (id, extra) => ({
  id,
  video_url: "/ui/videos/yok.mp4",
  hls_url: null,
  itunes_track_id: id * 10,
  itunes_video_id: null,
  ...extra,
});
const item = (trackId) => ({
  trackId,
  previewUrl: `https://apple/${trackId}`,
  artworkUrl100: `https://is1.mzstatic.com/${trackId}/100x100bb.jpg`,
});

test("dosya yoksa klip önizlemesi, o da yoksa ses gelir", async () => {
  mock.method(itunes, "lookupMany", async (ids) => ids.map(item));
  const clips = [
    clip(1, { itunes_video_id: 5 }),
    clip(2),
    clip(3, { video_url: "https://cdn.example/3.mp4" }),
  ];
  const media = await resolveMedia(clips, clips);
  assert.equal(media.get(1).video_url, "https://apple/5");
  assert.equal(media.get(2).video_url, null);
  assert.equal(media.get(2).audio_url, "https://apple/20");
  assert.equal(media.get(3).video_url, "https://cdn.example/3.mp4");
  assert.equal(media.get(3).is_preview, false);
});

test("Apple yanıt vermezse akış yine döner", async () => {
  mock.method(console, "warn", () => {});
  mock.method(itunes, "lookupMany", async () => {
    throw new Error("kapalı");
  });
  const clips = [clip(4)];
  assert.equal((await resolveMedia(clips, clips)).get(4).video_url, null);
});
