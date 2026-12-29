"use strict";

const crypto = require("node:crypto");
const { Router } = require("express");
const { settings } = require("../config");
const { db, isDuplicate } = require("../db");
const auth = require("../lib/auth");
const { HttpError, invalid, body } = require("../lib/http");
const { isConfigured, sendPasswordReset } = require("../lib/mailer");

const router = Router();

const userOut = (u) => ({
  id: u.id,
  username: u.username,
  email: u.email,
  avatar_url: u.avatar_url,
  bio: u.bio,
  created_at: u.created_at,
});
const getUser = (id) => db.one("SELECT * FROM users WHERE id = ?", [id]);
const userByEmail = (email) =>
  db.one("SELECT * FROM users WHERE LOWER(email) = ?", [email.trim().toLowerCase()]);
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

router.post("/register", async (req, res) => {
  const input = body(req);
  const username = input.str("username", { required: true, min: 3, max: 50 });
  const email = input.email("email");
  const password = input.str("password", { required: true, min: 6, max: 128 });

  const taken = await db.one("SELECT id FROM users WHERE LOWER(email) = ? OR username = ?", [
    email.toLowerCase(),
    username,
  ]);
  if (taken) throw new HttpError(400, "User already exists");
  try {
    const { insertId } = await db.run(
      "INSERT INTO users (username, email, hashed_password) VALUES (?, ?, ?)",
      [username, email, await auth.hashPassword(password)]
    );
    res.status(201).json(userOut(await getUser(insertId)));
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(400, "User already exists");
    throw err;
  }
});

async function login(email, password, res) {
  const user = await userByEmail(email);
  if (!user || !(await auth.verifyPassword(password, user.hashed_password))) {
    throw new HttpError(401, "Invalid credentials");
  }
  res.json({ access_token: auth.createAccessToken(user.id), token_type: "bearer" });
}

router.post("/login", async (req, res) => {
  const input = body(req);
  await login(input.email("email"), input.str("password", { required: true, min: 6, max: 128 }), res);
});

router.post("/token", async (req, res) => {
  const input = body(req);
  await login(
    input.str("username", { required: true, max: 254 }),
    input.str("password", { required: true, min: 1, max: 128 }),
    res
  );
});

router.post("/forgot-password", async (req, res) => {
  const email = body(req).email("email");
  // Hesap sorgusundan önce: hata yalnız kayıtlı adreslerde çıkarsa hesabın varlığı anlaşılır.
  if (!isConfigured()) {
    throw new HttpError(503, "Password reset e-mails are not set up yet. Please contact the site owner.");
  }
  const user = await userByEmail(email);
  if (user) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    const expires = new Date(now.getTime() + settings.passwordResetExpireMinutes * 60_000);
    // Jeton adresin # kısmında durur; sunucu kayıtlarına ve Referer'a düşmez.
    const link = `${settings.uiBaseUrl.replace(/\/+$/, "")}/#reset_token=${token}`;
    try {
      await db.tx(async (tx) => {
        await tx.run(
          "UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL",
          [now, user.id]
        );
        await tx.run(
          "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
          [user.id, sha256(token), expires]
        );
        await sendPasswordReset(user.email, link);
      });
    } catch (err) {
      console.error("Şifre sıfırlama e-postası gönderilemedi:", err.message);
      throw new HttpError(503, "Email service unavailable");
    }
  }
  res.status(202).json({ message: "If this email exists, reset instructions were sent." });
});

router.post("/reset-password", async (req, res) => {
  const input = body(req);
  const token = input.str("token", { required: true, min: 10, max: 512 });
  const password = input.str("new_password", { required: true, min: 6, max: 128 });
  const hash = await auth.hashPassword(password);
  const now = new Date();
  await db.tx(async (tx) => {
    const row = await tx.one(
      `SELECT user_id FROM password_reset_tokens
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? FOR UPDATE`,
      [sha256(token), now]
    );
    if (!row) throw new HttpError(400, "Invalid or expired reset token");
    await tx.run("UPDATE users SET hashed_password = ? WHERE id = ?", [hash, row.user_id]);
    await tx.run(
      "UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL",
      [now, row.user_id]
    );
  });
  res.json({ message: "Password reset successful" });
});

router.get("/me", auth.requireUser, (req, res) => res.json(userOut(req.user)));

function safeAvatarUrl(value) {
  const s = value?.trim();
  if (!s) return null;
  if (/^(https:\/\/|data:image\/)/i.test(s)) return s;
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(s)) return s;
  throw invalid("avatar_url", "avatar_url must be https://, data:image/..., or http:// on localhost");
}

router.patch("/me", auth.requireUser, async (req, res) => {
  const input = body(req);
  const changes = {};
  // Boş (null) gönderilen ad ve e-posta zorunlu alan olduğu için reddedilir.
  if (input.has("username")) {
    changes.username = input.str("username", { required: true, min: 3, max: 50 });
  }
  if (input.has("email")) changes.email = input.email("email");
  if (input.has("avatar_url")) {
    changes.avatar_url = safeAvatarUrl(input.str("avatar_url", { max: 500_000 }));
  }
  if (input.has("bio")) changes.bio = input.str("bio", { max: 1000 });
  if (!Object.keys(changes).length) throw new HttpError(400, "No fields to update");

  const { id } = req.user;
  if (
    changes.username &&
    (await db.one("SELECT id FROM users WHERE username = ? AND id <> ?", [changes.username, id]))
  ) {
    throw new HttpError(409, "Username already in use");
  }
  if (
    changes.email &&
    (await db.one("SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?", [
      changes.email.toLowerCase(),
      id,
    ]))
  ) {
    throw new HttpError(409, "Email already in use");
  }
  try {
    await db.run("UPDATE users SET ? WHERE id = ?", [changes, id]);
  } catch (err) {
    if (isDuplicate(err)) throw new HttpError(409, "Profile update conflicts with existing user");
    throw err;
  }
  res.json(userOut(await getUser(id)));
});

async function requirePassword(req, field) {
  const password = body(req).str(field, { required: true, min: 1, max: 128 });
  // 401 arayüzde oturumu kapatır; yanlış şifre yalnızca bu isteği reddetmeli.
  if (!(await auth.verifyPassword(password, req.user.hashed_password))) {
    throw new HttpError(400, "Current password is incorrect");
  }
}

router.put("/password", auth.requireUser, async (req, res) => {
  const next = body(req).str("new_password", { required: true, min: 6, max: 128 });
  await requirePassword(req, "current_password");
  await db.run("UPDATE users SET hashed_password = ? WHERE id = ?", [await auth.hashPassword(next), req.user.id]);
  res.json({ message: "Password changed" });
});

/** Kullanıcıya bağlı tablolar ON DELETE CASCADE ile temizlenir. */
router.delete("/me", auth.requireUser, async (req, res) => {
  await requirePassword(req, "password");
  await db.run("DELETE FROM users WHERE id = ?", [req.user.id]);
  res.status(204).end();
});

module.exports = router;
