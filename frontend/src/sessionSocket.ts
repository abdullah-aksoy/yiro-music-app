/**
 * WebSocket yerine geçen canlı bağlantı (Hostinger gelen WebSocket kabul etmiyor).
 *
 * Sunucudan gelenler uzun süre açık bir akıştan (SSE), gidenler POST ile taşınır.
 * Akış süre dolunca son olay numarasıyla yenilenir; arada gelen mesaj kaybolmaz.
 * Aradaki bir vekil akışı tamponluyorsa long-poll'a geçilir, teslimat yine anlıktır.
 */

const FIRST_BYTE_MS = 4000;
const IDLE_MS = 40_000;
const RETRY_MAX_MS = 5000;

type CloseInfo = { code: number; reason: string };

export class SessionSocket {
  readyState: number = WebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: CloseInfo) => void) | null = null;
  onerror: (() => void) | null = null;

  private conn = "";
  private lastId = 0;
  private poll = false;
  private outbox: string[] = [];
  private sending = false;
  private stream: AbortController | null = null;
  private readonly onPageHide = () => this.close();

  /** baseUrl: ".../api/sessions" */
  constructor(
    private readonly baseUrl: string,
    sessionId: string,
    token: string,
  ) {
    window.addEventListener("pagehide", this.onPageHide);
    void this.start(sessionId, token);
  }

  send(data: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    this.outbox.push(data);
    void this.flush();
  }

  close() {
    if (this.readyState === WebSocket.CLOSED) return;
    if (this.conn) {
      void this.post("leave", { conn: this.conn }, true).catch(() => {});
    }
    this.finish(1000, "");
  }

  private post(path: string, body: unknown, keepalive = false) {
    return fetch(`${this.baseUrl}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive,
    });
  }

  private finish(code: number, reason: string) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    window.removeEventListener("pagehide", this.onPageHide);
    this.stream?.abort();
    this.onclose?.({ code, reason });
  }

  private async start(sessionId: string, token: string) {
    try {
      const res = await fetch(`${this.baseUrl}/${encodeURIComponent(sessionId)}/connect`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const payload = await res.json();
      if (!res.ok) {
        this.finish(1008, String(payload?.detail || "Connection refused"));
        return;
      }
      this.conn = payload.conn;
    } catch {
      this.finish(1006, "Connection lost");
      return;
    }
    if (this.readyState === WebSocket.CLOSED) {
      void this.post("leave", { conn: this.conn }, true).catch(() => {});
      return;
    }
    this.readyState = WebSocket.OPEN;
    this.onopen?.();
    await this.listen();
  }

  private async listen() {
    let failures = 0;
    while (this.readyState === WebSocket.OPEN) {
      const ok = await this.readOnce();
      failures = ok ? 0 : failures + 1;
      if (failures) {
        await new Promise((r) => setTimeout(r, Math.min(250 * 2 ** failures, RETRY_MAX_MS)));
      }
    }
  }

  /** Bir akış isteğini sonuna kadar okur; sorunsuz bittiyse true. */
  private async readOnce(): Promise<boolean> {
    const controller = new AbortController();
    this.stream = controller;
    let gotBytes = false;
    let timer = 0;
    const arm = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => controller.abort(), ms);
    };
    arm(this.poll ? IDLE_MS : FIRST_BYTE_MS);
    try {
      const params = new URLSearchParams({ conn: this.conn, after: String(this.lastId) });
      if (this.poll) params.set("mode", "poll");
      const res = await fetch(`${this.baseUrl}/stream?${params}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (res.status === 410) {
        this.finish(1006, "Connection lost");
        return true;
      }
      if (!res.ok || !res.body) {
        gotBytes = true; // Yanıt geldi; sorun tamponlama değil.
        return false;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return true;
        gotBytes = true;
        arm(IDLE_MS);
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) this.dispatch(event);
      }
    } catch {
      // Bağlantı var ama ilk bayt gelmediyse arada tamponlayan bir vekil vardır.
      if (!gotBytes && controller.signal.aborted && this.readyState === WebSocket.OPEN) {
        this.poll = true;
      }
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private dispatch(event: string) {
    const id = Number(/^id: (\d+)$/m.exec(event)?.[1]);
    const data = /^data: (.*)$/m.exec(event)?.[1];
    if (!id || data === undefined || id <= this.lastId) return;
    this.lastId = id;
    if (this.readyState !== WebSocket.OPEN) return;
    const message = JSON.parse(data);
    if (message.type === "__close") {
      this.finish(message.code, message.reason);
      return;
    }
    try {
      this.onmessage?.({ data });
    } catch (err) {
      console.error(err);
    }
  }

  /** Mesajları sırayla gönderir; ağ koparsa sırayı bozmadan yeniden dener. */
  private async flush() {
    if (this.sending) return;
    this.sending = true;
    let failures = 0;
    while (this.outbox.length && this.readyState === WebSocket.OPEN) {
      const batch = this.outbox.slice(0, 20);
      try {
        const res = await this.post("send", { conn: this.conn, messages: batch.map((m) => JSON.parse(m)) });
        if (res.status >= 500) throw new Error(String(res.status));
        this.outbox.splice(0, batch.length);
        failures = 0;
      } catch {
        failures += 1;
        await new Promise((r) => setTimeout(r, Math.min(250 * 2 ** failures, RETRY_MAX_MS)));
      }
    }
    this.sending = false;
  }
}
