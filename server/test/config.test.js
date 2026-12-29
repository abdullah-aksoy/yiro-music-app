"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

function loadDb(env) {
  const code = 'console.log(JSON.stringify(require("./server/config").settings.db))';
  const base = { PATH: process.env.PATH, SECRET_KEY: "x".repeat(40), APP_PUBLIC_URL: "https://ornek.test" };
  const out = execFileSync(process.execPath, ["-e", code], {
    cwd: path.resolve(__dirname, "../.."),
    env: { ...base, DB_HOST: "", DB_PORT: "", DB_USER: "", DB_PASSWORD: "", DB_NAME: "", DATABASE_URL: "", ...env },
  });
  return JSON.parse(out);
}

test("DATABASE_URL çözülür, şifredeki özel karakterler korunur", () => {
  const db = loadDb({ DATABASE_URL: "mysql://u1_app:p%40s%2Fs%3A%23@127.0.0.1:3307/u1_app" });
  assert.deepEqual(db, {
    host: "127.0.0.1",
    port: 3307,
    user: "u1_app",
    password: "p@s/s:#",
    database: "u1_app",
    poolSize: 10,
  });
});

test("DB_* değerleri DATABASE_URL'den önceliklidir", () => {
  const db = loadDb({ DATABASE_URL: "mysql://a:b@127.0.0.1/c", DB_NAME: "baska" });
  assert.equal(db.database, "baska");
  assert.equal(db.user, "a");
});

test("kodlanmamış özel karakterli şifre de çözülür", () => {
  const db = loadDb({ DATABASE_URL: "mysql://u1_app:a#b/c@d%:e?@127.0.0.1:3306/u1_app" });
  assert.equal(db.password, "a#b/c@d%:e?");
  assert.equal(db.host, "127.0.0.1");
  assert.equal(db.database, "u1_app");
});
