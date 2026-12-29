"use strict";

/** Aksan ve noktalama farklarını yok sayan karşılaştırma anahtarı. */
function normalizeText(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** LIKE joker karakterlerini düz metne çevirir (MySQL varsayılan kaçışı: \). */
const escapeLike = (value) => value.replace(/[\\%_]/g, "\\$&");

const STICKER_HOSTS = ["giphy.com", "tenor.com", "discordapp.com", "discordapp.net", "discord.com"];

function isSafeStickerUrl(url) {
  const raw = String(url ?? "").trim();
  if (!raw || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      STICKER_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
    );
  } catch {
    return false;
  }
}

module.exports = { normalizeText, escapeLike, isSafeStickerUrl };
