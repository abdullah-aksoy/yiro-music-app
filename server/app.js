"use strict";

const path = require("node:path");
const compression = require("compression");
const cors = require("cors");
const express = require("express");
const { corsAllowedOrigins, PROJECT_ROOT } = require("./config");
const { HttpError } = require("./lib/http");
const { versionedIndex } = require("./lib/ui");

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const HOUR_MS = 3_600_000;

/** IP başına kayan pencere sınırı. */
function rateLimit(windowMs, max) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, times] of hits) if (times.at(-1) < cutoff) hits.delete(ip);
  }, windowMs).unref();
  return (req, res, next) => {
    // cf-connecting-ip'yi Cloudflare yazar; x-forwarded-for'un başını istemci uydurabilir.
    const ip =
      req.headers["cf-connecting-ip"] || (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.ip;
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= max) {
      res.set("Retry-After", String(windowMs / 1000));
      throw new HttpError(429, "Too many requests. Try again later.");
    }
    hits.set(ip, [...recent, now]);
    next();
  };
}

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors({ origin: corsAllowedOrigins(), credentials: true }));
  app.use(
    compression({
      // Olay akışı sıkıştırılırsa tamponda bekler; anlık gitmesi için dışarıda kalır.
      filter: (req, res) =>
        !String(res.getHeader("Content-Type")).startsWith("text/event-stream") &&
        compression.filter(req, res),
    })
  );
  app.use(express.json({ limit: MAX_BODY_BYTES }));
  app.use(express.urlencoded({ extended: false, limit: MAX_BODY_BYTES }));

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  api.post("/auth/register", rateLimit(HOUR_MS, 20));
  api.post(["/auth/login", "/auth/token"], rateLimit(60_000, 40));
  api.post("/auth/forgot-password", rateLimit(HOUR_MS, 12));
  api.put("/auth/password", rateLimit(HOUR_MS, 12));
  api.delete("/auth/me", rateLimit(HOUR_MS, 12));
  api.get("/health", (_req, res) => res.json({ status: "ok" }));
  api.use("/auth", require("./routes/auth"));
  api.use("/favorites", require("./routes/favorites"));
  api.use("/history", require("./routes/history"));
  api.use("/playlists", require("./routes/playlists").router);
  api.use("/queue", require("./routes/queue"));
  api.use("/library", require("./routes/library"));
  api.use("/analytics", require("./routes/analytics"));
  api.use("/search", require("./routes/search"));
  api.use("/discover", require("./routes/discover"));
  api.use("/recommendations", require("./routes/recommendations"));
  api.use("/sessions", require("./routes/sessions"));
  api.use(require("./routes/songs"));
  api.use(require("./routes/social"));
  app.use("/api", api);

  const staticDir = path.join(PROJECT_ROOT, "app/static");
  const indexHtml = versionedIndex(staticDir);
  app.get(["/ui/", "/ui/index.html"], (req, res, next) => {
    if (!req.path.endsWith("/") && !req.path.endsWith(".html")) return next(); // /ui -> /ui/ yönlendirmesi
    res.set("Cache-Control", "no-cache").type("html").send(indexHtml);
  });
  app.use(
    "/ui",
    express.static(staticDir, {
      setHeaders: (res, file) => {
        const isVideo = /\.(mp4|webm|m4v)$/i.test(file);
        res.set("Cache-Control", isVideo ? "public, max-age=604800" : "no-cache");
      },
    })
  );
  app.get("/", (_req, res) => res.redirect("/ui/"));

  app.use((_req, _res) => {
    throw new HttpError(404, "Not Found");
  });
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    // body-parser hataları (bozuk JSON, büyük gövde) kendi 4xx kodunu taşır.
    const status = err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({
      detail: err.detail ?? (status === 500 ? "Internal Server Error" : err.message),
    });
  });
  return app;
}

module.exports = { createApp };
