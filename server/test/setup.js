"use strict";

/** Testler gerçek bir MySQL/MariaDB ister; iTunes yerine küçük bir sahte sunucu çalışır. */
const http = require("node:http");

const dbName = process.env.TEST_DB_NAME ?? "yiro_test";
Object.assign(process.env, {
  SECRET_KEY: "yalnizca-testte-kullanilan-anahtar-0123456789",
  DB_HOST: process.env.TEST_DB_HOST ?? "127.0.0.1",
  DB_USER: process.env.TEST_DB_USER ?? "t",
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? "devpass",
  DB_NAME: dbName,
  RESEND_API_KEY: "",
  SMTP_HOST: "",
});

const track = (id, name, artist = "Tarkan", extra = {}) => ({
  wrapperType: "track",
  kind: "song",
  trackId: id,
  trackName: name,
  artistName: artist,
  artistId: 77,
  collectionId: 900,
  collectionName: "Karma",
  primaryGenreName: "Pop",
  trackTimeMillis: 200000,
  trackNumber: id % 10,
  artworkUrl100: `https://is1.mzstatic.com/image/${id}/100x100bb/a.jpg`,
  previewUrl: "https://audio/p.m4a",
  ...extra,
});

function fakeItunes(req, res) {
  const url = new URL(req.url, "http://x");
  const q = url.searchParams;
  let results = [];
  if (q.get("country") !== "tr") {
    res.end(JSON.stringify({ resultCount: 0, results })); // yanlış mağaza: Türkçe kayıt yok
    return;
  }
  if (url.pathname === "/search" && q.get("entity") === "musicArtist") {
    results = [{ wrapperType: "artist", artistId: 77, artistName: "Tarkan" }];
  } else if (url.pathname === "/search") {
    results = [track(501, "Kuzu Kuzu"), track(502, "Şımarık")];
  } else if (q.get("entity") === "album") {
    results = [
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 900,
        collectionName: "Karma",
        artistName: "Tarkan",
        artworkUrl100: "https://is1.mzstatic.com/image/al/100x100bb/a.jpg",
        trackCount: 3,
        releaseDate: "2001-07-27T07:00:00Z",
      },
    ];
  } else if (q.get("entity") === "song") {
    const ids = q.get("id") === "900" ? [501, 502, 503] : [501, 502];
    results = ids.map((id) => track(id, `Şarkı ${id}`));
  } else {
    results = q.get("id").split(",").map((id) => track(Number(id), `Şarkı ${id}`));
  }
  res.setHeader("Content-Type", "text/javascript");
  res.end(JSON.stringify({ resultCount: results.length, results }));
}

const listen = (server) =>
  new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });

async function startTestServer() {
  const itunes = http.createServer(fakeItunes);
  process.env.ITUNES_BASE_URL = await listen(itunes);
  const { db, migrate } = require("../db");
  if (!dbName.endsWith("_test")) throw new Error("Test veritabanının adı _test ile bitmeli");
  await db.tx(async (tx) => {
    await tx.run("SET FOREIGN_KEY_CHECKS = 0");
    for (const row of await tx.all("SHOW TABLES")) {
      await tx.run("DROP TABLE ??", [Object.values(row)[0]]);
    }
    await tx.run("SET FOREIGN_KEY_CHECKS = 1");
  });
  await migrate();
  await migrate(); // Her açılışta çalışır, tekrar edilebilir olmalı.
  const server = http.createServer(require("../app").createApp());
  const base = await listen(server);

  let ip = 1;
  const call = async (method, path, { token, json, form, status } = {}) => {
    const headers = { "X-Forwarded-For": `10.0.0.${(ip = (ip % 250) + 1)}` };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (json) headers["Content-Type"] = "application/json";
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers,
      body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined,
    });
    const text = await res.text();
    if (status && res.status !== status) {
      throw new Error(`${method} ${path}: beklenen ${status}, gelen ${res.status} ${text}`);
    }
    return text ? JSON.parse(text) : null;
  };
  const signUp = async (username) => {
    const email = `${username}@example.com`;
    const user = await call("POST", "/auth/register", {
      form: { username, email, password: "secret1" },
      status: 201,
    });
    const { access_token } = await call("POST", "/auth/login", {
      form: { email, password: "secret1" },
      status: 200,
    });
    return { ...user, token: access_token };
  };
  const stop = async () => {
    server.close();
    server.closeAllConnections();
    itunes.close();
    itunes.closeAllConnections();
    await db.close();
  };
  return { base, call, signUp, stop, db };
}

module.exports = { startTestServer };
