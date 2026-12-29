"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/**
 * index.html içindeki app.js ve style.css adreslerine içerik özeti ekler.
 * Cloudflare .js ve .css dosyalarını no-cache başlığına rağmen 4 saat saklıyor;
 * adres değişmezse yeni sürüm kullanıcıya geç ulaşır.
 */
function versionedIndex(staticDir) {
  const html = fs.readFileSync(path.join(staticDir, "index.html"), "utf8");
  return html.replace(/(?:src|href)="\.\/(app\.js|style\.css)"/g, (match, file) => {
    const hash = createHash("sha256").update(fs.readFileSync(path.join(staticDir, file))).digest("hex");
    return match.replace(file, `${file}?v=${hash.slice(0, 12)}`);
  });
}

module.exports = { versionedIndex };
