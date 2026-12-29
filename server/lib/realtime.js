"use strict";

/**
 * Sunucudan tarayıcıya anlık olay kanalı.
 *
 * Hostinger web planları gelen WebSocket kabul etmez ve her isteği 120 saniyede keser.
 * Bu yüzden istemci uzun süre açık kalan bir istek tutar (SSE) ve süre dolmadan yeniler.
 * Olaylar numaralı bir tamponda durur; yenileme sırasında gelen mesaj kaybolmaz.
 * Arada akışı tamponlayan bir vekil varsa istemci aynı uca mode=poll ile gelir:
 * istek ilk olaya kadar bekler, yani teslimat yine anlıktır.
 */

const crypto = require("node:crypto");

const STREAM_MS = 100_000;
const POLL_MS = 25_000;
const HEARTBEAT_MS = 15_000;
const GRACE_MS = 30_000;
const BUFFER_MAX = 300;

class Connection {
  constructor(hub, meta) {
    this.hub = hub;
    this.meta = meta;
    this.id = crypto.randomUUID();
    this.seq = 0;
    this.events = [];
    this.waiter = null;
    this.closed = false;
    this.armGrace();
  }

  armGrace() {
    clearTimeout(this.graceTimer);
    this.graceTimer = setTimeout(() => this.drop(), GRACE_MS);
    this.graceTimer.unref();
  }

  send(message) {
    if (this.closed) return;
    this.events.push({ seq: ++this.seq, data: JSON.stringify(message) });
    if (this.events.length > BUFFER_MAX) this.events.shift();
    this.waiter?.();
  }

  /** İstemciye kapanış bildirir ve bağlantıyı düşürür. */
  close(code = 1000, reason = "") {
    this.send({ type: "__close", code, reason });
    this.drop();
  }

  drop() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.graceTimer);
    // Kapanış olayının okunabilmesi için kısa süre daha bulunabilir kalır.
    setTimeout(() => this.hub.connections.delete(this.id), GRACE_MS).unref();
    this.waiter?.();
    this.hub.onDrop(this);
  }

  attach(req, res, { after, poll }) {
    this.detach?.();
    clearTimeout(this.graceTimer);
    let cursor = after;
    // Onaylanan olaylar artık gerekmez.
    this.events = this.events.filter((e) => e.seq > after);

    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });

    const finish = () => {
      if (!this.detach) return;
      this.detach = null;
      this.waiter = null;
      clearInterval(heartbeat);
      clearTimeout(limit);
      res.end();
      if (!this.closed) this.armGrace();
    };
    const flush = () => {
      const pending = this.events.filter((e) => e.seq > cursor);
      for (const e of pending) res.write(`id: ${e.seq}\ndata: ${e.data}\n\n`);
      if (pending.length) cursor = pending.at(-1).seq;
      if ((poll && pending.length) || this.closed) finish();
    };
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
    const limit = setTimeout(finish, poll ? POLL_MS : STREAM_MS);
    this.detach = finish;
    this.waiter = flush;
    res.on("close", () => {
      if (this.detach === finish) finish();
    });

    if (!poll) res.write(": ready\n\n");
    flush();
  }
}

class Hub {
  constructor({ onDrop = () => {} } = {}) {
    this.connections = new Map();
    this.onDrop = onDrop;
  }

  connect(meta) {
    const conn = new Connection(this, meta);
    this.connections.set(conn.id, conn);
    return conn;
  }

  get(id) {
    return typeof id === "string" ? (this.connections.get(id) ?? null) : null;
  }

  /** GET .../stream?conn=&after=&mode= */
  handleStream(req, res) {
    const conn = this.get(req.query.conn);
    if (!conn) return res.status(410).json({ detail: "Connection expired" });
    const after = Number.parseInt(req.query.after, 10) || 0;
    conn.attach(req, res, { after, poll: req.query.mode === "poll" });
  }
}

module.exports = { Hub };
