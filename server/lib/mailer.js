"use strict";

const nodemailer = require("nodemailer");
const { settings } = require("../config");

const SUBJECT = "Password reset request";
const text = (link) =>
  `You requested a password reset.\n\nOpen this link to reset your password:\n${link}\n\n` +
  "If you did not request this, you can ignore this message.";

const isConfigured = () =>
  Boolean(settings.resendApiKey || (settings.smtp.host && settings.smtp.from));

async function sendPasswordReset(to, link) {
  const { smtp } = settings;
  if (settings.resendApiKey) {
    const from = (settings.resendFromEmail || smtp.from).replace(/\s+/g, "");
    if (!/@[^@]+\.[^@]+$/.test(from)) throw new Error("RESEND_FROM_EMAIL geçersiz");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [to], subject: SUBJECT, text: text(link) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 500)}`);
    return;
  }
  if (!smtp.host || !smtp.from) {
    throw new Error("E-posta ayarlı değil (SMTP_* ya da RESEND_API_KEY)");
  }
  const secure = smtp.port === 465;
  await nodemailer
    .createTransport({
      host: smtp.host,
      port: smtp.port,
      secure,
      requireTLS: !secure && smtp.useTls,
      ignoreTLS: !secure && !smtp.useTls,
      auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
      connectionTimeout: 15_000,
    })
    .sendMail({ from: smtp.from, to, subject: SUBJECT, text: text(link) });
}

module.exports = { isConfigured, sendPasswordReset };
