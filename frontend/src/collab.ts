/** Ortak çalma listesi: davet paneli, katılma penceresi ve anlık güncelleme. */
import { tr, trMessage } from "./i18n";
import { SessionSocket } from "./sessionSocket";

type Member = { user_id: number; username: string };
export type CollabDetail = {
  id: number;
  name: string;
  owner_username: string;
  role?: "owner" | "editor";
  is_collaborative: boolean;
  members?: Member[];
  invite_token?: string | null;
};
type Change = { type: string; action: string; title: string | null; actor_id: number; actor: string };
type Deps = {
  request: (path: string, options?: RequestInit & { allowNotFound?: boolean }) => Promise<any>;
  baseUrl: () => string;
  token: () => string;
  userId: () => number | null;
  flash: (message: string, isError?: boolean) => void;
  /** Açık listeyi sunucudan tazeler; erişim kalmadıysa false döner. */
  refresh: (playlistId: number) => Promise<boolean>;
  /** Erişimi biten listeyi ekrandan kaldırır. */
  removed: (playlistId: number) => void;
  open: (playlistId: number) => Promise<void>;
};

let deps: Deps;
export const initCollab = (options: Deps): void => {
  deps = options;
};

/* ---------- Anlık güncelleme ---------- */

const RETRY_MS = 3000;
let live: { id: number; socket: SessionSocket } | null = null;
let wantedId: number | null = null;
let retryTimer = 0;

/** Ekrandaki ortak listeyi dinler; null verilince bağlantıyı bırakır. */
export function watchPlaylist(id: number | null): void {
  wantedId = id;
  if (live && live.id !== id) {
    const { socket } = live;
    live = null;
    socket.close();
  }
  if (id !== null && !live && !retryTimer) connect(id);
}

function connect(id: number): void {
  const socket = new SessionSocket(`${deps.baseUrl()}/playlists`, String(id), deps.token());
  live = { id, socket };
  // Bağlantı kurulana kadar geçen değişiklikler kaçmasın.
  socket.onopen = () => void refresh(id);
  socket.onmessage = ({ data }) => {
    const change = JSON.parse(data) as Change;
    if (change.type !== "CHANGED") return;
    if (change.actor_id !== deps.userId()) deps.flash(describe(change));
    void refresh(id);
  };
  socket.onclose = async ({ code, reason }) => {
    if (live?.socket !== socket) return;
    live = null;
    if (code === 1000) return;
    if (code === 1008 && !(await deps.refresh(id).catch(() => true))) {
      deps.flash(trMessage(reason), true);
      deps.removed(id);
      return;
    }
    if (retryTimer) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      if (wantedId !== null && !live) connect(wantedId);
    }, RETRY_MS);
  };
}

let refreshing = false;
let again = false;
/** Üst üste gelen değişikliklerde istekleri birleştirir, son durum her zaman alınır. */
async function refresh(id: number): Promise<void> {
  if (refreshing) {
    again = true;
    return;
  }
  refreshing = true;
  do {
    again = false;
    await deps.refresh(wantedId ?? id).catch(() => {});
  } while (again);
  refreshing = false;
}

function describe({ action, actor, title }: Change): string {
  const vars = { name: actor, title: title ?? "" };
  if (action === "added") return tr("{name} added {title}", vars);
  if (action === "removed") return tr("{name} removed {title}", vars);
  if (action === "joined") return tr("{name} joined the playlist", vars);
  if (action === "left") return tr("{name} left the playlist", vars);
  return tr("{name} updated the playlist", vars);
}

/* ---------- Davet paneli ---------- */

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function action(label: string, className: string, run: () => Promise<void>): HTMLButtonElement {
  const button = make("button", className, label);
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await run();
    } catch (err) {
      deps.flash(String(err), true);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

const inviteUrl = (token: string) => `${window.location.origin}${window.location.pathname}#join/${token}`;

async function shareInvite(detail: CollabDetail, token: string): Promise<void> {
  const url = inviteUrl(token);
  if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({
        title: detail.name,
        text: tr("Add songs to {name} with me on Yiro", { name: detail.name }),
        url,
      });
      return;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    deps.flash(tr("Invite link copied."));
  } catch {
    deps.flash(tr("Could not share or copy the link."), true);
  }
}

export async function startInvite(detail: CollabDetail): Promise<void> {
  const { invite_token } = await deps.request(`/playlists/${detail.id}/invite`, { method: "POST" });
  await deps.refresh(detail.id);
  await shareInvite(detail, invite_token);
}

export async function leavePlaylist(id: number, name: string): Promise<void> {
  if (!window.confirm(tr('Leave the playlist "{name}"? The songs you added stay in it.', { name }))) return;
  watchPlaylist(null);
  await deps.request(`/playlists/${id}/collaborators/${deps.userId()}`, { method: "DELETE" });
  deps.removed(id);
  deps.flash(tr("You left the playlist."));
}

function person(name: string, note = ""): HTMLElement {
  const chip = make("li", "collab-member");
  const initial = make("span", "collab-initial", ([...name][0] ?? "?").toLocaleUpperCase("tr"));
  initial.setAttribute("aria-hidden", "true");
  chip.append(initial, make("span", "collab-name", name));
  if (note) chip.append(make("span", "muted", note));
  return chip;
}

export function renderCollabPanel(container: HTMLElement, detail: CollabDetail | null): void {
  container.replaceChildren();
  const shown = Boolean(detail?.role && detail.is_collaborative);
  container.classList.toggle("hidden", !shown);
  if (!shown || !detail) return;
  const isOwner = detail.role === "owner";
  const path = `/playlists/${detail.id}`;

  const list = make("ul", "collab-members");
  list.append(person(detail.owner_username, tr("Owner")));
  for (const member of detail.members ?? []) {
    const chip = person(member.username);
    if (isOwner) {
      const label = tr("Remove {name}", { name: member.username });
      const remove = action("", "collab-remove", async () => {
        if (!window.confirm(tr("Remove {name} from this playlist? The invite link will be renewed.", { name: member.username }))) return;
        await deps.request(`${path}/collaborators/${member.user_id}`, { method: "DELETE" });
        await deps.refresh(detail.id);
      });
      remove.innerHTML = '<i class="material-icons">close</i>';
      remove.title = label;
      remove.setAttribute("aria-label", label);
      chip.append(remove);
    }
    list.append(chip);
  }
  container.append(list);

  if (isOwner && detail.invite_token) {
    const token = detail.invite_token;
    const line = make("div", "collab-link");
    const input = make("input");
    input.readOnly = true;
    input.value = inviteUrl(token);
    input.setAttribute("aria-label", tr("Invite link"));
    input.addEventListener("focus", () => input.select());
    line.append(input, action(tr("Share invite"), "btn btn-primary", () => shareInvite(detail, token)));
    const links = make("div", "collab-link-actions");
    links.append(
      make("span", "muted", tr("Anyone with this link can join and add songs.")),
      action(tr("Renew link"), "collab-text-btn", async () => {
        await deps.request(`${path}/invite`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reset: true }),
        });
        await deps.refresh(detail.id);
        deps.flash(tr("Link renewed. The old one no longer works."));
      }),
      action(tr("Turn off link"), "collab-text-btn", async () => {
        await deps.request(`${path}/invite`, { method: "DELETE" });
        await deps.refresh(detail.id);
      }),
    );
    container.append(line, links);
  }
}

/* ---------- Davet bağlantısıyla katılma ---------- */

/** #join/<kod> bağlantısını açar. Geçersizse false döner. */
export async function openInvite(token: string): Promise<boolean> {
  const path = `/playlists/invite/${encodeURIComponent(token)}`;
  // Sayfa yenilenince ya da geri dönünce davet yeniden sorulmasın.
  window.history.replaceState(window.history.state, document.title, window.location.pathname + window.location.search);
  let invite;
  try {
    invite = await deps.request(path);
  } catch (err) {
    deps.flash(String(err), true);
    return false;
  }
  if (invite.already_member) {
    await deps.open(invite.playlist_id);
    return true;
  }
  const dialog = document.getElementById("joinPlaylistDialog") as HTMLDialogElement;
  const set = (id: string, text: string) => (document.getElementById(id)!.textContent = text);
  set("joinPlaylistName", invite.name);
  set("joinPlaylistMeta", tr("{name} invites you to add songs to this playlist.", { name: invite.owner_username }));
  set("joinPlaylistCounts", tr("{songs} songs · {members} members", { songs: invite.song_count, members: invite.member_count }));
  const join = document.getElementById("joinPlaylistBtn") as HTMLButtonElement;
  join.onclick = async () => {
    join.disabled = true;
    try {
      await deps.request(`${path}/join`, { method: "POST" });
      dialog.close();
      await deps.open(invite.playlist_id);
      deps.flash(tr("You joined. Songs you add appear for everyone."));
    } catch (err) {
      deps.flash(String(err), true);
      dialog.close();
    } finally {
      join.disabled = false;
    }
  };
  if (!dialog.open) dialog.showModal();
  return true;
}
