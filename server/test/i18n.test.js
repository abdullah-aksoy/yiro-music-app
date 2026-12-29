"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const turkish = JSON.parse(read("frontend/src/i18n/tr.json"));
const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();

// İki dilde de aynı kalan metinler.
const SAME = new Set(["iTunes", "Video", "Yiro", "ID", "••••••••", "http://localhost:8000/api", "Türkçe", "English"]);

test("koddaki her tr() metninin Türkçesi var", () => {
  const source = ["application.ts", "mediaSession.ts", "collab.ts", "recap.ts"].map((f) => read(`frontend/src/${f}`)).join("\n");
  const keys = [...source.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)].map((m) =>
    m[1][0] === '"' ? JSON.parse(m[1]) : m[1].slice(1, -1)
  );
  assert.ok(keys.length > 300);
  assert.deepEqual([...new Set(keys)].filter((k) => !(k in turkish)), []);
});

test("index.html'deki her metnin Türkçesi var", () => {
  const html = read("app/static/index.html")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^[\s\S]*<body>/, "")
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<i\s+class="material-icons[^>]*>[^<]*<\/i>/g, "");
  const texts = [
    ...[...html.matchAll(/>([^<>]+)</g)].map((m) => m[1].trim().replace(/\s+/g, " ")),
    ...[...html.matchAll(/\s(?:title|placeholder|aria-label|alt)="([^"]+)"/g)].map((m) => m[1]),
  ].filter((text) => /\p{L}{2}/u.test(text) && !SAME.has(text));
  assert.deepEqual([...new Set(texts)].filter((k) => !(k in turkish)), []);
});

test("çeviriler aynı değişkenleri kullanıyor", () => {
  for (const [key, value] of Object.entries(turkish)) {
    assert.deepEqual(placeholders(value), placeholders(key), key);
  }
});

test("şablonlarda çevrilmeden bırakılmış İngilizce metin yok", () => {
  const source = ["application.ts", "collab.ts", "recap.ts"].map((f) => read(`frontend/src/${f}`)).join("\n");
  const missed = [
    ...source.matchAll(/\s(?:title|placeholder|aria-label|alt)="[A-Za-z][^"$]*"/g),
    ...source.matchAll(/<(?:button|span|div|p|h\d)\b[^<>]*>\s*[A-Z][a-z]+[^<>$`]*<\//g),
    ...source.matchAll(/`\$\{[^}]*\} (?:plays|playlists|artwork)`/g),
  ].map((m) => m[0].trim());
  assert.deepEqual(missed, []);
});
