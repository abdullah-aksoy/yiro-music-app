import { tr } from "./i18n";

/** Kilit ekranı, kulaklık ve klavye medya tuşları. */
type Controls = {
  media: () => HTMLMediaElement;
  elements: HTMLMediaElement[];
  toggle: () => void;
  next: () => void;
  previous: () => void;
  canSeek: () => boolean;
};

const session = "mediaSession" in navigator ? navigator.mediaSession : null;

export function setMediaSessionTrack(
  song: { title?: string; artist?: string; album?: string } | null,
  artworkUrl: string,
): void {
  if (!session || typeof MediaMetadata === "undefined") return;
  session.metadata = song
    ? new MediaMetadata({
        title: song.title || tr("Unknown"),
        artist: song.artist || tr("Unknown artist"),
        album: song.album || "",
        artwork: artworkUrl ? [{ src: artworkUrl, sizes: "600x600" }] : [],
      })
    : null;
}

export function initMediaSession(controls: Controls): void {
  if (!session) return;
  const on = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // tarayıcı bu tuşu desteklemiyor
    }
  };
  on("play", () => controls.media().paused && controls.toggle());
  on("pause", () => !controls.media().paused && controls.toggle());
  on("nexttrack", controls.next);
  on("previoustrack", controls.previous);
  on("seekto", ({ seekTime }) => {
    if (seekTime != null && controls.canSeek()) controls.media().currentTime = seekTime;
  });

  const syncState = () => {
    const media = controls.media();
    session.playbackState = media.paused ? "paused" : "playing";
    if (Number.isFinite(media.duration) && media.duration > 0) {
      session.setPositionState?.({
        duration: media.duration,
        position: Math.min(media.currentTime, media.duration),
        playbackRate: media.playbackRate || 1,
      });
    }
  };
  for (const element of controls.elements) {
    for (const event of ["play", "pause", "seeked", "durationchange"]) element?.addEventListener(event, syncState);
  }
}
