"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer } = require("./setup");

let t, host, guest;
before(async () => {
  t = await startTestServer();
  host = await t.signUp("host");
  guest = await t.signUp("guest");
});
after(() => t.stop());

const create = async () =>
  (await t.call("POST", "/sessions/create", { token: host.token, status: 200 })).session_id;

/** Arayüzdeki istemcinin okuma tarafı: olayları sıraya koyar. */
class Client {
  constructor(conn) {
    this.conn = conn;
    this.lastId = 0;
    this.seen = [];
  }
  static async join(id, user) {
    const { conn } = await t.call("POST", `/sessions/${id}/connect`, { token: user?.token, status: 200 });
    return new Client(conn);
  }
  open(mode = "") {
    this.abort = new AbortController();
    this.reading = (async () => {
      const res = await fetch(
        `${t.base}/api/sessions/stream?conn=${this.conn}&after=${this.lastId}&mode=${mode}`,
        { signal: this.abort.signal }
      );
      let buffer = "";
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const parts = buffer.split("\n\n");
        buffer = parts.pop();
        for (const part of parts) {
          const id = /^id: (\d+)/.exec(part)?.[1];
          if (!id) continue;
          this.lastId = Number(id);
          this.seen.push(JSON.parse(part.split("data: ")[1]));
        }
      }
    })().catch(() => {});
    return this;
  }
  send(...messages) {
    return t.call("POST", "/sessions/send", { json: { conn: this.conn, messages }, status: 204 });
  }
  async until(match) {
    for (let i = 0; i < 200; i++) {
      const found = this.seen.find(match);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Beklenen olay gelmedi: ${JSON.stringify(this.seen)}`);
  }
}

test("çalma durumu ve sohbet anında ulaşır", async () => {
  const id = await create();
  const h = (await Client.join(id, host)).open();
  const g = (await Client.join(id, guest)).open();
  await g.until((m) => m.type === "CHAT_HISTORY");
  await h.until((m) => m.type === "PARTICIPANT_LIST" && m.participants.length === 2);

  const sentAt = performance.now();
  await h.send({ type: "STATE_UPDATE", state: { song_id: 5, is_playing: true, progress_ms: 10 } });
  await g.until((m) => m.type === "SYNC" && m.state.song_id === 5);
  assert.ok(performance.now() - sentAt < 200);

  await g.send({ type: "STATE_UPDATE", state: { song_id: 6 } }); // Yalnızca ev sahibi değiştirebilir.
  await g.send({ type: "CHAT_MESSAGE", content: "selam" });
  const message = await h.until((m) => m.type === "CHAT_MESSAGE");
  assert.equal(message.username, "guest");
  assert.ok(!h.seen.some((m) => m.state?.song_id === 6));

  await h.send({ type: "MUTE_USER", user_id: guest.id });
  await g.until((m) => m.type === "MUTE_UPDATE");
  await g.send({ type: "CHAT_MESSAGE", content: "susturuldum" });
  await h.send({ type: "DELETE_MESSAGE", message_id: message.message_id });
  await g.until((m) => m.type === "DELETE_MESSAGE");
  assert.ok(!h.seen.some((m) => m.content === "susturuldum"));
});

test("sonradan katılan şarkının o anki yerini alır", async () => {
  const id = await create();
  const h = await Client.join(id, host);
  const progress = async () => {
    const g = (await Client.join(id, guest)).open();
    return (await g.until((m) => m.type === "SYNC")).state.progress_ms;
  };
  await h.send({ type: "STATE_UPDATE", state: { song_id: 5, is_playing: true, progress_ms: 1000 } });
  await new Promise((r) => setTimeout(r, 300));
  const playing = await progress();
  assert.ok(playing >= 1290 && playing < 2000, String(playing));
  await h.send({ type: "STATE_UPDATE", state: { song_id: 5, is_playing: false, progress_ms: 1500 } });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await progress(), 1500);
});

test("yenileme sırasında gelen mesaj kaybolmaz ve yinelenmez", async () => {
  const id = await create();
  const h = await Client.join(id, host);
  const g = (await Client.join(id, guest)).open();
  await g.until((m) => m.type === "CHAT_HISTORY");
  g.abort.abort();
  await g.reading;
  await h.send({ type: "CHAT_MESSAGE", content: "1" }, { type: "CHAT_MESSAGE", content: "2" });
  g.open();
  await g.until((m) => m.content === "2");
  assert.deepEqual(g.seen.filter((m) => m.type === "CHAT_MESSAGE").map((m) => m.content), ["1", "2"]);
});

test("long-poll ilk olayda yanıt döner", async () => {
  const id = await create();
  const h = await Client.join(id, host);
  const g = (await Client.join(id, guest)).open("poll");
  await g.reading;
  assert.ok(g.seen.some((m) => m.type === "SYNC"));
  g.open("poll");
  setTimeout(() => h.send({ type: "CHAT_MESSAGE", content: "poll" }), 50);
  await g.reading;
  assert.equal(g.seen.at(-1).content, "poll");
});

test("atılan kullanıcı ceza süresince giremez", async () => {
  const id = await create();
  const h = (await Client.join(id, host)).open();
  const g = (await Client.join(id, guest)).open();
  const list = await h.until((m) => m.type === "PARTICIPANT_LIST" && m.participants.length === 2);
  const target = list.participants.find((p) => p.username === "guest");
  await h.send({ type: "KICK", conn_id: target.conn_id });
  assert.equal((await g.until((m) => m.type === "__close")).code, 1008);
  const refused = await t.call("POST", `/sessions/${id}/connect`, { token: guest.token, status: 403 });
  assert.equal(refused.detail, "Banned for 5m");
  await t.call("POST", "/sessions/yok/connect", { token: guest.token, status: 404 });
  await t.call("GET", "/sessions/stream?conn=yok", { status: 410 });
});
