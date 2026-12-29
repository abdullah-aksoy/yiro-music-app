"use strict";

const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2");
const { settings } = require("./config");

const pool = mysql.createPool({
  host: settings.db.host,
  port: settings.db.port,
  user: settings.db.user,
  password: settings.db.password,
  database: settings.db.database,
  connectionLimit: settings.db.poolSize,
  charset: "utf8mb4_bin",
  timezone: "Z",
  enableKeepAlive: true,
});
// Zaman damgaları her ortamda UTC olsun; sunucunun yerel saatine bağlı kalmasın.
pool.on("connection", (conn) => conn.query("SET time_zone = '+00:00'"));
const promisePool = pool.promise();

/** Bağlantı ya da havuz üzerinde aynı küçük sorgu arayüzü. */
function wrap(runner) {
  return {
    async all(sql, params = []) {
      return (await runner.query(sql, params))[0];
    },
    async one(sql, params = []) {
      return (await runner.query(sql, params))[0][0] ?? null;
    },
    /** INSERT / UPDATE / DELETE: { insertId, affectedRows } döner. */
    async run(sql, params = []) {
      return (await runner.query(sql, params))[0];
    },
  };
}

const db = wrap(promisePool);

db.tx = async (fn) => {
  const conn = await promisePool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(wrap(conn));
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
};

db.close = () => promisePool.end();

const isDuplicate = (err) => err?.code === "ER_DUP_ENTRY";

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  for (const statement of sql.split(/;\s*(?:\r?\n|$)/)) {
    if (statement.trim()) await db.run(statement);
  }
}

module.exports = { db, isDuplicate, migrate };
