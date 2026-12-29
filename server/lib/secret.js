"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * SECRET_KEY verilmediğinde kalıcı, rastgele bir anahtar üretir. Dosya ev dizininde durur,
 * çünkü uygulama klasörü her yayında yenilenir ve anahtar değişirse herkesin oturumu kapanır.
 */
function loadOrCreateSecret(name, dir = os.homedir()) {
  const file = path.join(dir, `.${name}-secret-key`);
  try {
    fs.writeFileSync(file, crypto.randomBytes(48).toString("base64url"), { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  const secret = fs.readFileSync(file, "utf8").trim();
  if (secret.length < 32) throw new Error(`${file} geçersiz; SECRET_KEY tanımlayın`);
  return secret;
}

module.exports = { loadOrCreateSecret };
