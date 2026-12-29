"use strict";

const crypto = require("node:crypto");
const { Hub } = require("./realtime");
const { isSafeStickerUrl } = require("./text");

const CHAT_MAX = 100;
const VOICE_MAX = 512_000;
const EMPTY_SESSION_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const sessions = new Map();
const penalties = new Map();
let nextConnNumber = 1;

const hub = new Hub({ onDrop: (conn) => conn.meta.session.leave(conn) });

class ListenSession {
  constructor(hostId) {
    this.id = crypto.randomUUID().slice(0, 8);
    this.hostId = hostId;
    this.participants = new Map();
    this.muted = new Set();
    this.chat = [];
    this.state = { song_id: null, is_playing: false, progress_ms: 0, timestamp: null };
    this.stateAt = 0;
    this.armExpiry();
  }

  armExpiry() {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => sessions.delete(this.id), EMPTY_SESSION_MS);
    this.expiry.unref();
  }

  /** Durum son komutta kalır; şarkı o andan beri çalıyorsa geçen süre eklenir ki sonradan katılan geride kalmasın. */
  liveState() {
    if (!this.state.is_playing) return this.state;
    return { ...this.state, progress_ms: this.state.progress_ms + (Date.now() - this.stateAt) };
  }

  publish(message, exclude = null) {
    for (const conn of this.participants.values()) {
      if (conn !== exclude) conn.send(message);
    }
  }

  publishParticipants() {
    this.publish({
      type: "PARTICIPANT_LIST",
      participants: [...this.participants.values()].map(({ meta }) => ({
        conn_id: meta.number,
        user_id: meta.user?.id ?? null,
        username: meta.user?.username ?? "Anonymous",
        avatar_url: meta.user?.avatar_url ?? null,
        is_host: meta.user?.id === this.hostId,
        is_muted: this.muted.has(meta.user?.id),
      })),
    });
  }

  join(user) {
    clearTimeout(this.expiry);
    const number = nextConnNumber++;
    const conn = hub.connect({ session: this, user, number });
    this.participants.set(number, conn);
    this.publishParticipants();
    conn.send({ type: "SYNC", state: this.liveState(), host_id: this.hostId, conn_id: number });
    conn.send({ type: "CHAT_HISTORY", messages: this.chat });
    return conn;
  }

  leave(conn) {
    if (!this.participants.delete(conn.meta.number)) return;
    this.publishParticipants();
    if (!this.participants.size) this.armExpiry();
  }

  close() {
    sessions.delete(this.id);
    clearTimeout(this.expiry);
    for (const conn of [...this.participants.values()]) conn.close(1000, "Session closed");
  }

  handle(conn, data) {
    const { user } = conn.meta;
    const isHost = user?.id === this.hostId;
    if (data?.type === "CHAT_MESSAGE") return this.addChat(user, data);
    if (!isHost) return;

    if (data.type === "STATE_UPDATE" && data.state && typeof data.state === "object") {
      const { song_id, is_playing, progress_ms, timestamp } = { ...this.state, ...data.state };
      this.state = { song_id: song_id ?? null, is_playing: Boolean(is_playing), progress_ms: Math.max(0, Number(progress_ms) || 0), timestamp };
      this.stateAt = Date.now();
      this.publish({ type: "SYNC", state: this.state }, conn);
    } else if (data.type === "KICK") {
      const target = this.participants.get(Number(data.conn_id));
      if (!target) return;
      if (target.meta.user) addKickPenalty(target.meta.user.id);
      target.close(1008, "Kicked by host");
    } else if (data.type === "MUTE_USER" || data.type === "UNMUTE_USER") {
      const id = Number(data.user_id);
      if (!Number.isInteger(id)) return;
      if (data.type === "MUTE_USER") this.muted.add(id);
      else this.muted.delete(id);
      this.publishParticipants();
      this.publish({ type: "MUTE_UPDATE" });
    } else if (data.type === "DELETE_MESSAGE" && data.message_id) {
      this.chat = this.chat.filter((m) => m.message_id !== data.message_id);
      this.publish({ type: "DELETE_MESSAGE", message_id: data.message_id });
    }
  }

  addChat(user, data) {
    if (!user || this.muted.has(user.id)) return;
    let subtype = String(data.subtype ?? "text");
    let content = String(data.content ?? "");
    if (subtype === "text") {
      content = content.slice(0, 1000);
    } else if (subtype === "sticker") {
      content = content.trim();
      if (!isSafeStickerUrl(content)) return;
    } else if (content.length > VOICE_MAX) {
      subtype = "text";
      content = "Voice message too long";
    }
    const message = {
      type: "CHAT_MESSAGE",
      subtype,
      message_id: crypto.randomUUID(),
      user_id: user.id,
      username: user.username,
      avatar_url: user.avatar_url,
      content,
      timestamp: new Date().toISOString(),
    };
    this.chat = [...this.chat, message].slice(-CHAT_MAX);
    this.publish(message);
  }
}

/** Her atılmada ceza 5 dakika uzar; sayaç 24 saatte sıfırlanır. */
function addKickPenalty(userId) {
  const now = Date.now();
  const previous = penalties.get(userId);
  const count = previous && previous.resetAt > now ? previous.count + 1 : 1;
  penalties.set(userId, { count, until: now + count * 5 * 60_000, resetAt: now + DAY_MS });
}

function penaltyMinutes(userId) {
  const until = penalties.get(userId)?.until ?? 0;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 60_000) : 0;
}

function createSession(hostId) {
  for (const s of [...sessions.values()]) if (s.hostId === hostId) s.close();
  const session = new ListenSession(hostId);
  sessions.set(session.id, session);
  return session;
}

module.exports = { hub, createSession, penaltyMinutes, getSession: (id) => sessions.get(id) ?? null };
