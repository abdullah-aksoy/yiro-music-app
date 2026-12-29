import tr_ from "./tr.json";

/** Anahtar, İngilizce metnin kendisidir; karşılığı olmayan metin İngilizce kalır. */
const turkish = tr_ as Record<string, string>;

export type Lang = "tr" | "en";
const STORAGE_KEY = "yiro_lang";

function initialLang(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "tr" || stored === "en") return stored;
  } catch {
    // depolama kapalıysa tarayıcının diline bak
  }
  return /^tr\b/i.test(navigator.language || "") ? "tr" : "en";
}

let lang: Lang = initialLang();

export const getLang = (): Lang => lang;
/** Tarih ve saat biçimi için. */
export const locale = (): string => (lang === "tr" ? "tr-TR" : "en-US");

export function tr(text: string, vars: Record<string, unknown> = {}): string {
  const template = lang === "tr" && Object.hasOwn(turkish, text) ? turkish[text] : text;
  return template.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

/** Sayı içeren sunucu mesajları tek tek sözlüğe yazılamaz. */
const COUNTED = [
  /^(String should have at (?:least|most) )(\d+)( character\(s\))$/,
  /^(Banned for )(\d+)(m)$/,
];

/** Sunucudan ya da hata nesnesinden gelen İngilizce mesajı çevirir. */
export function trMessage(message: unknown): string {
  const text = String(message ?? "").replace(/^(?:\w*Error: )+/, "");
  for (const pattern of COUNTED) {
    const m = pattern.exec(text);
    if (m) return tr(`${m[1]}{count}${m[3]}`, { count: m[2] });
  }
  return tr(text);
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** innerHTML şablonlarına giren her değer buradan geçmeli; liste ve kullanıcı adlarını başkaları yazabiliyor. */
export const esc = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

type Slot = { key: string; shown: string; read: () => string | null; write: (value: string) => void };
let slots: Slot[] | null = null;
const ATTRIBUTES = ["title", "placeholder", "aria-label", "alt"];

function collectSlots(): Slot[] {
  const found: Slot[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest(".material-icons, script, style, [data-no-translate]")) continue;
    const raw = node.data;
    const key = raw.trim().replace(/\s+/g, " ");
    if (!Object.hasOwn(turkish, key)) continue;
    const before = /^\s*/.exec(raw)![0];
    const after = /\s*$/.exec(raw)![0];
    found.push({
      key,
      shown: raw,
      read: () => (node.isConnected ? node.data : null),
      write: (value) => (node.data = before + value + after),
    });
  }
  for (const element of document.body.querySelectorAll(ATTRIBUTES.map((a) => `[${a}]`).join(","))) {
    for (const name of ATTRIBUTES) {
      const key = element.getAttribute(name);
      if (!key || !Object.hasOwn(turkish, key)) continue;
      found.push({
        key,
        shown: key,
        read: () => element.getAttribute(name),
        write: (value) => element.setAttribute(name, value),
      });
    }
  }
  return found;
}

/** index.html'deki sabit metinleri çevirir. Uygulamanın sonradan değiştirdiği yerlere dokunmaz. */
export function applyStaticTranslations(): void {
  document.documentElement.lang = lang;
  // İlk çağrı, sayfaya kullanıcı verisi yazılmadan önce yapılmalı.
  slots ??= collectSlots();
  for (const slot of slots) {
    if (slot.read() !== slot.shown) continue;
    slot.write(tr(slot.key));
    slot.shown = slot.read() ?? "";
  }
}

export function setLang(next: Lang): void {
  lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // yalnızca bu sayfa için geçerli olur
  }
  applyStaticTranslations();
}
