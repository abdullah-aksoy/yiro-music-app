"use strict";

const { Router } = require("express");
const { db } = require("../db");
const { requireUser, bearer, decodeToken } = require("../lib/auth");
const { HttpError } = require("../lib/http");
const { hub, createSession, getSession, penaltyMinutes } = require("../lib/listen-sessions");

/** Birlikte dinleme: katıl, akışı dinle, mesaj gönder, ayrıl. */
const router = Router();

router.post("/create", requireUser, (req, res) => {
  res.json({ session_id: createSession(req.user.id).id });
});

router.post("/:id/connect", async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) throw new HttpError(404, "Session not found");
  const userId = decodeToken(bearer(req) ?? "");
  const banned = userId === null ? 0 : penaltyMinutes(userId);
  if (banned) throw new HttpError(403, `Banned for ${banned}m`);
  const user =
    userId === null
      ? null
      : await db.one("SELECT id, username, avatar_url FROM users WHERE id = ?", [userId]);
  res.json({ conn: session.join(user).id });
});

router.get("/stream", (req, res) => hub.handleStream(req, res));

router.post("/send", (req, res) => {
  const conn = hub.get(req.body?.conn);
  if (!conn || conn.closed) throw new HttpError(410, "Connection expired");
  const messages = Array.isArray(req.body.messages) ? req.body.messages : [];
  for (const message of messages) conn.meta.session.handle(conn, message);
  res.status(204).end();
});

router.post("/leave", (req, res) => {
  hub.get(req.body?.conn)?.drop();
  res.status(204).end();
});

module.exports = router;
