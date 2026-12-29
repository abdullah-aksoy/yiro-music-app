"use strict";

const path = require("node:path");

const { loadOrCreateSecret } = require("./lib/secret");

const PROJECT_ROOT = path.resolve(__dirname, "..");
require("dotenv").config({ path: path.join(PROJECT_ROOT, ".env"), quiet: true });

const env = process.env;
const str = (key, fallback = "") => (env[key] ?? fallback).trim();
const int = (key, fallback) => {
  const n = Number.parseInt(env[key] ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (key, fallback) => {
  const v = str(key).toLowerCase();
  return v ? ["1", "true", "yes", "on"].includes(v) : fallback;
};

const settings = {
  port: int("PORT", 8010),
  secretKey: str("SECRET_KEY") || loadOrCreateSecret("yiro"),
  accessTokenExpireMinutes: int("ACCESS_TOKEN_EXPIRE_MINUTES", 1440),
  db: {
    host: str("DB_HOST", "localhost"),
    port: int("DB_PORT", 3306),
    user: str("DB_USER"),
    password: env.DB_PASSWORD ?? "",
    database: str("DB_NAME"),
    poolSize: int("DB_POOL_SIZE", 10),
  },
  itunesBaseUrl: str("ITUNES_BASE_URL", "https://itunes.apple.com"),
  itunesCountry: str("ITUNES_COUNTRY", "tr"),
  musicDir: path.resolve(PROJECT_ROOT, str("MUSIC_DIR", "music")),
  allowStreamQueryToken: bool("ALLOW_STREAM_QUERY_TOKEN", true),
  uiBaseUrl: str("UI_BASE_URL", "https://yiro.aaksoy.com/ui"),
  discoverVideoBaseUrl: str("DISCOVER_VIDEO_BASE_URL"),
  corsExtraOrigins: str("CORS_EXTRA_ORIGINS"),
  passwordResetExpireMinutes: int("PASSWORD_RESET_EXPIRE_MINUTES", 30),
  resendApiKey: str("RESEND_API_KEY"),
  resendFromEmail: str("RESEND_FROM_EMAIL"),
  smtp: {
    host: str("SMTP_HOST"),
    port: int("SMTP_PORT", 587),
    user: str("SMTP_USER"),
    password: env.SMTP_PASSWORD ?? "",
    from: str("SMTP_FROM_EMAIL"),
    useTls: bool("SMTP_USE_TLS", true),
  },
};

const PLACEHOLDER_SECRETS = new Set([
  "change-this-secret-key",
  "replace-with-strong-secret-key",
  "dev-secret-key",
  "CHANGE_ME_TO_A_LONG_RANDOM_SECRET_KEY",
]);

if (PLACEHOLDER_SECRETS.has(settings.secretKey)) {
  throw new Error("SECRET_KEY güçlü, rastgele bir değer olmalı");
}
if (!settings.db.user || !settings.db.database) {
  throw new Error("DB_USER ve DB_NAME tanımlı olmalı");
}

function corsAllowedOrigins() {
  const origins = new Set(["http://localhost:8010", "http://127.0.0.1:8010"]);
  try {
    origins.add(new URL(settings.uiBaseUrl).origin);
  } catch {
    // UI_BASE_URL bozuksa yalnızca diğer kökenlere izin verilir.
  }
  for (const o of settings.corsExtraOrigins.split(",")) {
    if (o.trim()) origins.add(o.trim());
  }
  return [...origins];
}

module.exports = { settings, corsAllowedOrigins, PROJECT_ROOT };
