/** Dinleme özeti sayfası ve paylaşılabilir kart. */
import { esc, locale, tr } from "./i18n";

type Track = { song_id: number; title: string; artist: string; artwork_url: string | null; plays: number };
type Recap = {
  period: string;
  years: number[];
  plays: number;
  listened_ms: number;
  song_count: number;
  artist_count: number;
  top_tracks: Track[];
  top_artists: { artist: string; artwork_url: string | null; plays: number }[];
  top_genres: { genre: string; plays: number }[];
  hours: number[];
  active_days: number;
  longest_streak: number;
  busiest_day: { day: string; plays: number } | null;
};
type Deps = {
  request: (path: string) => Promise<Recap>;
  artworkUrl: (raw: unknown) => string;
  playTrack: (songId: number) => void;
  openArtist: (name: string) => void;
  flash: (message: string, isError?: boolean) => void;
};

let deps: Deps;
let recap: Recap | null = null;
/** Boşken sunucu en son dinlenen yılı seçer. */
let period = "";
let failed = false;
let requestSeq = 0;

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const count = (n: number) => n.toLocaleString(locale());
const minutes = (ms: number) => (ms > 0 ? Math.max(1, Math.round(ms / 60_000)) : 0);
const plays = (n: number) => tr("{count} plays", { count: count(n) });
const hourRange = (h: number) => `${String(h).padStart(2, "0")}:00–${String((h + 1) % 24).padStart(2, "0")}:00`;
const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(locale(), { day: "numeric", month: "long", timeZone: "UTC" });
const periodName = (p: string) =>
  p === "30d" ? tr("Last 30 days") : p === "all" ? tr("All time") : p;

export function initRecap(options: Deps): void {
  deps = options;
  byId("recapPeriods").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-period]");
    if (!button) return;
    period = button.dataset.period ?? "";
    void loadRecap();
  });
  byId("recapContent").addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const track = target.closest<HTMLElement>("[data-song]");
    const artist = target.closest<HTMLElement>("[data-artist]");
    if (track) deps.playTrack(Number(track.dataset.song));
    if (artist) deps.openArtist(artist.dataset.artist ?? "");
  });
  byId("recapShareBtn").addEventListener("click", () => void openCard());
}

export function resetRecap(): void {
  requestSeq += 1;
  recap = null;
  period = "";
}

export async function loadRecap(): Promise<void> {
  const seq = ++requestSeq;
  failed = false;
  renderRecap();
  const params = new URLSearchParams({ tz: String(-new Date().getTimezoneOffset()) });
  if (period) params.set("period", period);
  try {
    const next = await deps.request(`/analytics/recap?${params}`);
    if (seq !== requestSeq) return;
    recap = next;
    period = next.period;
  } catch (err) {
    if (seq !== requestSeq) return;
    failed = true;
    deps.flash(String(err), true);
  }
  renderRecap();
}

const cover = (raw: string | null, round = false) => {
  const url = deps.artworkUrl(raw);
  return `<span class="recap-cover${round ? " round" : ""}">${
    url
      ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : '<i class="material-icons">music_note</i>'
  }</span>`;
};

const row = (attr: string, rank: number, art: string, title: string, meta: string) => `
  <button type="button" class="recap-row" ${attr}>
    <span class="recap-rank">${rank}</span>${art}
    <span class="recap-row-text"><span class="recap-row-title">${esc(title)}</span>
    <span class="recap-row-meta">${esc(meta)}</span></span>
  </button>`;

const fact = (value: string, label: string) =>
  `<div class="recap-fact"><dd>${esc(value)}</dd><dt>${esc(label)}</dt></div>`;

function hoursChart(hours: number[]): string {
  const max = Math.max(...hours);
  const peak = hours.indexOf(max);
  const bars = hours
    .map((n, h) => {
      const label = `${hourRange(h)} · ${plays(n)}`;
      return `<div class="recap-hour${h === peak ? " peak" : ""}" tabindex="0" role="img" aria-label="${esc(label)}" data-tip="${esc(label)}">
        <span style="height:${(n / max) * 100}%"></span></div>`;
    })
    .join("");
  return `
    <p class="muted">${esc(tr("You listen most between {range}.", { range: hourRange(peak) }))}</p>
    <div class="recap-hours">${bars}</div>
    <div class="recap-hours-axis" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>`;
}

export function renderRecap(): void {
  const years = recap?.years.slice(0, 3).map(String) ?? [];
  if (/^\d+$/.test(period) && !years.includes(period)) years.unshift(period);
  const options = [...years, "30d", "all"];
  byId("recapPeriods").innerHTML = options
    .map((p) => {
      const active = p === period;
      return `<button type="button" class="btn ghost${active ? " active" : ""}" aria-pressed="${active}" data-period="${p}">${esc(periodName(p))}</button>`;
    })
    .join("");
  const content = byId("recapContent");
  byId("recapShareBtn").classList.toggle("hidden", !recap?.plays);
  if (!recap) {
    content.innerHTML = `<div class="empty">${esc(failed ? tr("Your recap could not be loaded.") : tr("Loading…"))}</div>`;
    return;
  }
  if (!recap.plays) {
    content.innerHTML = `<div class="empty">${esc(tr("Nothing played in this period yet. Listen to a few songs and your recap will appear here."))}</div>`;
    return;
  }
  const r = recap;
  const topGenre = r.top_genres[0]?.plays ?? 1;
  content.innerHTML = `
    <div class="recap-hero">
      <div class="recap-hero-number">${esc(count(minutes(r.listened_ms)))}</div>
      <div class="recap-hero-label">${esc(tr("minutes of music"))}</div>
    </div>
    <dl class="recap-facts">
      ${fact(count(r.plays), tr("plays"))}
      ${fact(count(r.song_count), tr("different songs"))}
      ${fact(count(r.artist_count), tr("artists"))}
      ${fact(count(r.longest_streak), tr("days in a row"))}
    </dl>
    <div class="recap-columns">
      <section><h4>${esc(tr("Top songs"))}</h4>${r.top_tracks
        .map((t, i) => row(`data-song="${t.song_id}"`, i + 1, cover(t.artwork_url), t.title, `${t.artist} · ${plays(t.plays)}`))
        .join("")}</section>
      <section><h4>${esc(tr("Top artists"))}</h4>${r.top_artists
        .map((a, i) => row(`data-artist="${esc(a.artist)}"`, i + 1, cover(a.artwork_url, true), a.artist, plays(a.plays)))
        .join("")}</section>
    </div>
    <div class="recap-columns">
      <section><h4>${esc(tr("When you listen"))}</h4>${hoursChart(r.hours)}
        ${r.busiest_day ? `<p class="muted recap-busiest">${esc(tr("Your busiest day was {date} with {plays}.", { date: dayName(r.busiest_day.day), plays: plays(r.busiest_day.plays) }))}</p>` : ""}
      </section>
      ${
        r.top_genres.length
          ? `<section><h4>${esc(tr("Top genres"))}</h4>${r.top_genres
              .map(
                (g) => `<div class="recap-genre"><span>${esc(g.genre)}</span><span class="muted">${esc(plays(g.plays))}</span>
                  <div class="recap-genre-bar"><span style="width:${(g.plays / topGenre) * 100}%"></span></div></div>`,
              )
              .join("")}</section>`
          : ""
      }
    </div>`;
}

/* ---------- Paylaşım kartı (1080×1920, hikâye boyutu) ---------- */

const W = 1080;
const H = 1920;
const PAD = 88;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    const timer = window.setTimeout(() => resolve(null), 6000);
    const done = (value: HTMLImageElement | null) => {
      window.clearTimeout(timer);
      resolve(value);
    };
    img.crossOrigin = "anonymous";
    img.onload = () => done(img);
    img.onerror = () => done(null);
    // Sayfanın CORS'suz önbelleğe aldığı kopya kullanılırsa kart PNG'ye çevrilemez.
    img.src = /^https:/.test(src) ? `${src}${src.includes("?") ? "&" : "?"}card=1` : src;
  });
}

function fit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length && ctx.measureText(`${chars.join("")}…`).width > width) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

export async function drawCard(r: Recap): Promise<Blob> {
  const font = (size: number, weight: number) => `${weight} ${size}px Outfit, sans-serif`;
  await Promise.all([400, 600, 700].map((w) => document.fonts.load(font(40, w), "ağİş").catch(() => [])));
  const [logo, art] = await Promise.all([
    loadImage("./yiro-wordmark.svg"),
    loadImage(deps.artworkUrl(r.top_tracks[0]?.artwork_url)),
  ]);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const text = (value: string, x: number, y: number, size: number, weight: number, color = "#fff", width = W - PAD - x) => {
    ctx.font = font(size, weight);
    ctx.fillStyle = color;
    ctx.fillText(fit(ctx, value, width), x, y);
  };
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);

  if (logo?.width) ctx.drawImage(logo, PAD, 96, (64 * logo.width) / logo.height, 64);
  ctx.textAlign = "right";
  text(periodName(r.period), W - PAD, 144, 40, 600, "#b0b0b0", 500);
  ctx.textAlign = "left";
  text(tr("My listening recap"), PAD, 268, 60, 700);

  const size = 540;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(PAD, 330, size, size, 28);
  ctx.clip();
  ctx.fillStyle = "#1c1c1c";
  ctx.fillRect(PAD, 330, size, size);
  if (art) {
    ctx.drawImage(art, PAD, 330, size, size);
  } else {
    ctx.textAlign = "center";
    text([...(r.top_tracks[0]?.title ?? "♪")][0], PAD + size / 2, 330 + size / 2 + 90, 260, 700, "#fff", size);
    ctx.textAlign = "left";
  }
  ctx.restore();

  const side = PAD + size + 48;
  const facts: [string, string][] = [
    [count(r.plays), tr("plays")],
    [count(r.song_count), tr("different songs")],
    [count(r.longest_streak), tr("days in a row")],
  ];
  facts.forEach(([value, label], i) => {
    text(value, side, 330 + 78 + i * 184, 88, 700);
    text(label, side, 330 + 122 + i * 184, 32, 400, "#b0b0b0");
  });

  text(count(minutes(r.listened_ms)), PAD, 1062, 168, 700);
  text(tr("minutes of music"), PAD, 1120, 42, 400, "#b0b0b0");
  ctx.fillStyle = "#333";
  ctx.fillRect(PAD, 1172, W - PAD * 2, 2);

  const half = (W - PAD * 2 - 48) / 2;
  const column = (x: number, title: string, items: [string, string][]) => {
    text(title, x, 1240, 34, 600, "#b0b0b0", half);
    items.slice(0, 5).forEach(([name, meta], i) => {
      const y = 1312 + i * 98;
      text(String(i + 1), x, y, 38, 700, "#858585", 40);
      // Uzun adlar kesilmeden önce biraz küçülür.
      ctx.font = font(38, 600);
      const size = Math.max(30, Math.min(38, Math.floor((38 * (half - 48)) / ctx.measureText(name).width)));
      text(name, x + 48, y, size, 600, "#fff", half - 48);
      text(meta, x + 48, y + 38, 28, 400, "#b0b0b0", half - 48);
    });
  };
  column(PAD, tr("My top songs"), r.top_tracks.map((t) => [t.title, t.artist]));
  column(PAD + half + 48, tr("My top artists"), r.top_artists.map((a) => [a.artist, plays(a.plays)]));
  text(window.location.host, PAD, H - 72, 32, 400, "#858585");

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(tr("The card could not be created.")))), "image/png");
  });
}

async function openCard(): Promise<void> {
  if (!recap?.plays) return;
  const dialog = byId("recapCardDialog") as HTMLDialogElement;
  if (dialog.open) return;
  const image = byId("recapCardImage") as HTMLImageElement;
  const share = byId("recapCardShareBtn");
  const download = byId("recapCardDownload") as HTMLAnchorElement;
  dialog.classList.add("loading");
  dialog.showModal();
  let url = "";
  dialog.addEventListener(
    "close",
    () => {
      image.removeAttribute("src");
      // İndirme yeni başlamış olabilir.
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    { once: true },
  );
  try {
    const name = `yiro-${recap.period}.png`;
    const blob = await drawCard(recap);
    if (!dialog.open) return;
    url = URL.createObjectURL(blob);
    image.src = url;
    download.href = url;
    download.download = name;
    const file = new File([blob], name, { type: "image/png" });
    const canShare = Boolean(navigator.canShare?.({ files: [file] }));
    share.classList.toggle("hidden", !canShare);
    download.classList.toggle("btn-primary", !canShare);
    share.onclick = () => {
      navigator.share({ files: [file], title: tr("My listening recap") }).catch((err) => {
        if (err?.name !== "AbortError") deps.flash(tr("The card could not be shared. Download it instead."), true);
      });
    };
    dialog.classList.remove("loading");
  } catch (err) {
    dialog.close();
    deps.flash(String(err), true);
  }
}
