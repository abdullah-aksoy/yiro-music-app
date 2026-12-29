"use strict";

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { settings } = require("../config");
const { db } = require("../db");
const { HttpError } = require("./http");

const hashPassword = (password) => bcrypt.hash(password, 12);
const verifyPassword = (password, hash) => bcrypt.compare(password, hash);

const createAccessToken = (userId) =>
  jwt.sign({ sub: String(userId) }, settings.secretKey, {
    algorithm: "HS256",
    expiresIn: settings.accessTokenExpireMinutes * 60,
  });

function decodeToken(token) {
  try {
    const { sub } = jwt.verify(token, settings.secretKey, { algorithms: ["HS256"] });
    return /^\d+$/.test(sub ?? "") ? Number(sub) : null;
  } catch {
    return null;
  }
}

const bearer = (req) => /^bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;

async function resolveUser(token, missingDetail) {
  if (!token) throw new HttpError(401, missingDetail);
  const id = decodeToken(token);
  if (id === null) throw new HttpError(401, "Invalid token");
  const user = await db.one("SELECT * FROM users WHERE id = ?", [id]);
  if (!user) throw new HttpError(401, "User not found");
  return user;
}

async function requireUser(req, _res, next) {
  req.user = await resolveUser(bearer(req), "Not authenticated");
  next();
}

/** <img> ve <audio> başlık gönderemediği için ?token= da kabul edilir. */
async function requireUserOrQueryToken(req, _res, next) {
  const fromQuery = settings.allowStreamQueryToken ? req.query.token : null;
  const token = bearer(req) ?? (typeof fromQuery === "string" ? fromQuery.slice(0, 4096) : null);
  req.user = await resolveUser(token, "Missing token");
  next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  createAccessToken,
  decodeToken,
  bearer,
  requireUser,
  requireUserOrQueryToken,
};
