"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadOrCreateSecret } = require("../lib/secret");

test("SECRET_KEY yoksa üretilen anahtar kalıcıdır ve yalnızca sahibi okuyabilir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-"));
  const first = loadOrCreateSecret("deneme", dir);
  assert.ok(first.length >= 48);
  assert.equal(loadOrCreateSecret("deneme", dir), first);
  assert.equal(fs.statSync(path.join(dir, ".deneme-secret-key")).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true });
});
