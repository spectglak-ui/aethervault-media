import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  PlayableMedia,
  PlaybackQueueState,
  PlayerSettingsChangedPayload,
  PlayerStateEvent,
} from "@aethervault/shared-types";
import { playerApi } from "../features/player/api";
import { SeekScrubber } from "./seekScrubber";
import { loadPrefetchSettings, prefetchTarget } from "./prefetchPolicy";
import { titleApi } from "../features/title/api";
import { windowApi } from "../features/window/api";
import { playerSettingsApi } from "../features/playerSettings/api";
import { friendsApi } from "../features/friends/api";
import { notifyWatchStateChanged } from "../features/watchState/api";
import { getWindowLabel } from "../window/getWindowLabel";
import { applyNearMax } from "../window/nearMax";
import { translate } from "../i18n";
import { errorMessage, musicApi } from "../features/music/api";
import { watchUrl } from "../features/vaulttube/api";
import { hybridNativeVideo } from "./hybridNativeVideo";

export interface PlayerProgressValue {
  position: number;
  duration: number;
  buffered: number;
}

export interface PlayerCoreContextValue {
  currentMedia: PlayableMedia | null;
  isPlaying: boolean;
  duration: number;
  /** mpv est réellement en pause faute de données (`paused-for-cache`). */
  isBuffering: boolean;
  volume: number;
  muted: boolean;
  rate: number;
  isFullscreen: boolean;
  displayMode: "contain" | "cover" | "stretch" | "original";
  setDisplayMode: (mode: "contain" | "cover" | "stretch" | "original") => void;
  isDetached: boolean;
  hasNext: boolean;
  hasPrevious: boolean;
  lastError: string | null;
  dismissError: () => void;
  loopEnabled: boolean;
  toggleLoop: () => void;
  autoNextEnabled: boolean;
  toggleAutoNext: () => void;
  shuffleEnabled: boolean;
  toggleShuffle: () => void;
  queueNext: (index: number) => void;
  play: (media: PlayableMedia) => void;
  playQueue: (items: PlayableMedia[], startIndex: number) => void;
  /** 0.6.4c : lance la file SANS ouvrir l'overlay immersif. */
  playQueueBackground: (items: PlayableMedia[], startIndex: number) => void;
  playNext: () => void;
  playPrevious: () => void;
  togglePlay: () => void;
  seek: (seconds: number) => void;
  setVolumeLevel: (value: number) => void;
  toggleMuted: () => void;
  setRate: (value: number) => void;
  toggleFullscreen: () => void;
  toggleDetached: () => void;
  stop: () => void;
  captureScreenshot: () => Promise<string | null>;
  queue: PlaybackQueueState;
  immersiveMode: "audio" | "video" | null;
  immersiveOpen: boolean;
  openImmersive: () => void;
  closeAudioView: () => void;
}

interface PlayerContextValue extends PlayerCoreContextValue, PlayerProgressValue {}

const PlayerCoreContext = createContext<PlayerCoreContextValue | null>(null);
const PlayerProgressContext = createContext<PlayerProgressValue | null>(null);

const PROGRESS_SAVE_INTERVAL_MS = 5000;
const MIN_RESUMABLE_SECONDS = 5;
const PREVIOUS_RESTART_THRESHOLD_SECONDS = 3;
const TV_POLL_INTERVAL_MS = 500;
const EMPTY_QUEUE: PlaybackQueueState = { items: [], currentIndex: null };

export const FULLSCREEN_TARGET_ID = "avm-player-fullscreen-root";

// `loadGeneration` annule les suites (.then) des appels obsolètes : seul
// le DERNIER loadAndBroadcast appelé atteint playerApi.load()/seek().
let loadGeneration = 0;

function mediaKey(media: PlayableMedia | null | undefined): string | null {
  if (!media) return null;
  return `${media.id}|${media.path}|${media.resolveTrack?.id ?? ""}|${media.title}`;
}

function emitLoadError(message: string): void {
  void emit("player-state", {
    ended: false,
    playing: false,
    buffering: false,
    error: message,
  } satisfies PlayerStateEvent);
}

/** 0.9.4 — VERROU ULTIME : point de passage UNIQUE de TOUS les
    chargements (loadAndBroadcast, branche loop/auto-next de
    handleEnded, replis). Un média TV (id négatif) hors de sa route
    watch est refusé ICI, quel que soit l'appelant. */
async function loadMedia(
  media: PlayableMedia,
  generation?: number,
  queueSnapshot?: { items: PlayableMedia[]; index: number; background?: boolean },
  initialStartSeconds = 0,
  nativeOptions?: {
    volume?: number;
    muted?: boolean;
    rate?: number;
    displayMode?: "contain" | "cover" | "stretch" | "original";
  }
): Promise<void> {
  if (media.id < 0 && !window.location.hash.includes("/tv/watch")) {
    console.warn("[AFY-DBG] loadMedia TV bloqué hors /tv/watch, hash =", window.location.hash);
    return;
  }
  try {
    let targetPath = media.path;
    if (!targetPath && media.resolveTrack) {
      const resolution = await musicApi.resolveTrack(media.resolveTrack);
      if (generation !== undefined && generation !== loadGeneration) return;
      targetPath = watchUrl("youtube", resolution.video_id);
      media.path = targetPath;
      media.youtubeId = resolution.video_id;
      if (!media.thumbnail) {
        media.thumbnail = `https://i.ytimg.com/vi/${resolution.video_id}/hqdefault.jpg`;
      }
      if (queueSnapshot) {
        const nextItems = queueSnapshot.items.map((it, idx) =>
          idx === queueSnapshot.index ? { ...media } : it
        );
        void emit("player-queue-changed", {
          items: nextItems,
          currentIndex: queueSnapshot.index,
          background: queueSnapshot.background,
        } as unknown as PlaybackQueueState);
      }
    }
    if (!targetPath) {
      throw new Error(translate("aetherfy.music.resolveTrackFailed"));
    }

    const isDiffuserClient =
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-diffuser") === "1";
    const canTryHybridGpu =
      !media.mode &&
      !isOnlineMedia(media) &&
      media.id >= 0 &&
      !isDiffuserClient &&
      getWindowLabel() !== "player";

    if (canTryHybridGpu) {
      let postShader = "off";
      try {
        postShader = await playerApi.getPostShader();
      } catch {
        postShader = "off";
      }
      if (generation !== undefined && generation !== loadGeneration) return;
      const chosen = await hybridNativeVideo.loadLocal(targetPath, initialStartSeconds, {
        ...nativeOptions,
        postShader,
      });
      if (generation !== undefined && generation !== loadGeneration) {
        if (chosen === "native") hybridNativeVideo.unload();
        return;
      }
      if (chosen === "native") {
        return;
      }
    } else {
      hybridNativeVideo.unload();
    }

    await (media.mode
      ? playerApi.loadMode(targetPath, media.mode).then(() => {})
      : playerApi.load(targetPath));
    if (generation !== undefined && generation !== loadGeneration) return;
    if (initialStartSeconds > MIN_RESUMABLE_SECONDS) {
      void playerApi.seek(initialStartSeconds);
    }
  } catch (err) {
    if (generation !== undefined && generation !== loadGeneration) return;
    const msg = errorMessage(err, translate("aetherfy.music.resolveTrackFailed"));
    console.error("[playback] Échec chargement média :", msg);
    emitLoadError(msg);
  }
}

/** Média en ligne (YouTube, Dailymotion, flux HLS…) : son `id` n'est PAS un
    `media_files.id`. La progression locale (`playback_progress`, clé étrangère
    vers `media_files`) et `watch_history` ne doivent jamais être lues ni
    écrites pour lui — sinon un id AetherFy qui coïncide avec un fichier
    local lirait/écraserait la progression de CE fichier, et ferait sauter la
    lecture à une position sans rapport (re-buffering à l'ouverture). */
function isOnlineMedia(media: PlayableMedia): boolean {
  return /^https?:\/\//i.test(media.path) || Boolean(media.resolveTrack);
}

/** Vidéo AetherFy lue « en place » (sans `mode`) : sa surface vidéo est hébergée
 *  par la page de lecture, la vue classique ou la fenêtre PiP — jamais par le
 *  lecteur plein écran du Dock. */
export function isAetherFyInlineVideo(media: PlayableMedia | null | undefined): boolean {
  return (
    !!media &&
    !media.mode &&
    media.id >= 0 &&
    media.libraryId === -1 &&
    isOnlineMedia(media)
  );
}

function loadAndBroadcast(
  items: PlayableMedia[],
  index: number,
  background = false,
  nativeOptions?: {
    volume?: number;
    muted?: boolean;
    rate?: number;
    displayMode?: "contain" | "cover" | "stretch" | "original";
  }
): void {
  const media = items[index];
  // 0.9.3 — anti-fuite TV (double sécurité ; le verrou réel est dans loadMedia)
  if (media.id < 0 && !window.location.hash.includes("/tv/watch")) {
    return;
  }
  const generation = ++loadGeneration;
  void emit("player-queue-changed", {
    items,
    currentIndex: index,
    background,
    loadSeq: generation,
  } as unknown as PlaybackQueueState);

  // 0.9.1 : médias TV (ids négatifs) absents de la base → pas de
  // recherche de progression, chargement direct. Idem pour tout média en
  // ligne (AetherFy) : voir isOnlineMedia.
  if (media.id < 0 || isOnlineMedia(media)) {
    void loadMedia(media, generation, { items, index, background }, 0, nativeOptions);
    return;
  }

  const getProgress = media.isPrivate
    ? playerApi.getPrivateProgress
    : playerApi.getProgress;

  getProgress(media.id)
    .then((progress) => {
      if (generation !== loadGeneration) return;
      const resumeAt =
        progress && progress.position_seconds > MIN_RESUMABLE_SECONDS
          ? progress.position_seconds
          : 0;
      void loadMedia(media, generation, undefined, resumeAt, nativeOptions);
    })
    .catch(() => {
      if (generation !== loadGeneration) return;
      void loadMedia(media, generation, undefined, 0, nativeOptions);
    });
}

function syncFullscreen(shouldBeFullscreen: boolean): void {
  if (typeof document === "undefined") return;
  const win = getCurrentWindow();
  if (shouldBeFullscreen) {
    if (document.fullscreenElement) return;
    void win.setAlwaysOnTop(true);
    const target = document.getElementById(FULLSCREEN_TARGET_ID);
    target?.requestFullscreen().catch(() => {});
    return;
  }
  const settle = () => {
    void win.setAlwaysOnTop(false);
    void applyNearMax();
  };
  if (document.fullscreenElement) {
    document.exitFullscreen().then(settle).catch(settle);
    return;
  }
  settle();
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<PlaybackQueueState>(EMPTY_QUEUE);
  const [isPlaying, setIsPlaying] = useState(false);
  const [buffered, setBuffered] = useState(0);
  const [isBuffering, setIsBuffering] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRateState] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [displayMode, setDisplayMode] = useState<
    "contain" | "cover" | "stretch" | "original"
  >("contain");
  const [isDetached, setIsDetached] = useState(() => getWindowLabel() === "player");
  const [lastError, setLastError] = useState<string | null>(null);
  const [immersiveOpen, setImmersiveOpen] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("avm-player-loop") === "1";
    } catch {
      return false;
    }
  });
  const [autoNextEnabled, setAutoNextEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("avm-player-autonext") !== "0";
    } catch {
      return true;
    }
  });
  const [shuffleEnabled, setShuffleEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("avm-player-shuffle") === "1";
    } catch {
      return false;
    }
  });

  // 0.7.9 — masque de route AetherFy : l'overlay immersif ne se rend
  // jamais sur /aetherfy/watch (la page EST le lecteur).
  const [onAfyWatch, setOnAfyWatch] = useState(() =>
    window.location.hash.includes("/aetherfy/watch")
  );
  useEffect(() => {
    const onChange = () =>
      setOnAfyWatch(window.location.hash.includes("/aetherfy/watch"));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const loopRef = useRef(loopEnabled);
  loopRef.current = loopEnabled;
  const autoNextRef = useRef(autoNextEnabled);
  autoNextRef.current = autoNextEnabled;
  const shuffleRef = useRef(shuffleEnabled);
  shuffleRef.current = shuffleEnabled;

  // CORRECTIF (fenêtre "player" PiP) : seule la fenêtre "main" pilote
  // l'avance automatique et la sauvegarde périodique.
  const isPipWindow = useRef(getWindowLabel() === "player").current;

  const currentMedia =
    queue.currentIndex !== null ? queue.items[queue.currentIndex] ?? null : null;

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const currentMediaRef = useRef<PlayableMedia | null>(null);
  currentMediaRef.current = currentMedia;
  const positionRef = useRef(0);
  positionRef.current = position;
  const durationRef = useRef(0);
  durationRef.current = duration;
  const endedHandledRef = useRef<string | null>(null);
  const consecutiveErrorCountRef = useRef(0);
  // 0.7.9 : dernier média dont le passage à « En cours » a déjà été signalé à l'interface.
  const watchStartedNotifiedRef = useRef<number | null>(null);

  const userPausedRef = useRef(false);
  // Glissement de la barre de progression : seeks au fil de l'eau + positions du moteur ignorées
  // tant que le seek n'a pas abouti (voir seekScrubber.ts).
  const scrubberRef = useRef<SeekScrubber | null>(null);
  if (scrubberRef.current === null) {
    scrubberRef.current = new SeekScrubber((seconds) => {
      if (hybridNativeVideo.isActive()) {
        hybridNativeVideo.seek(seconds);
      } else {
        void playerApi.seek(seconds);
      }
    });
  }
  const volumeDebounceRef = useRef<number | null>(null);
  const playbackSettingsRef = useRef({ volume, muted, rate, displayMode });
  playbackSettingsRef.current = { volume, muted, rate, displayMode };

  useEffect(() => {
    hybridNativeVideo.setFallbackHandler((fallbackPath, startSeconds, subtitleStreamId) => {
      const gen = ++loadGeneration;
      void playerApi
        .load(fallbackPath)
        .then(async () => {
          if (gen !== loadGeneration) return;
          if (startSeconds > 0.5) {
            await playerApi.seek(startSeconds);
          }
          if (subtitleStreamId !== undefined && subtitleStreamId !== null) {
            try {
              const tracks = await playerApi.listTracks();
              const candidate =
                tracks.subtitles[subtitleStreamId] ?? tracks.subtitles[0];
              if (candidate) {
                await playerApi.setSubtitleTrack(candidate.id);
              }
            } catch {
              // ignore
            }
          }
        })
        .catch((err) => {
          if (gen !== loadGeneration) return;
          emitLoadError(errorMessage(err, "Erreur libmpv"));
        });
    });
  }, []);

  useEffect(() => {
    playerSettingsApi
      .get()
      .then((saved) => {
        if (!saved) return;
        setVolume(saved.volume);
        setMuted(saved.muted);
        setRateState(saved.rate);
        hybridNativeVideo.setVolume(saved.volume);
        hybridNativeVideo.setMuted(saved.muted);
        hybridNativeVideo.setRate(saved.rate);
        void playerApi.setVolume(saved.volume);
        void playerApi.setMuted(saved.muted);
        void playerApi.setRate(saved.rate);
      })
      .catch(() => {});
  }, []);

  const handleEnded = () => {
    if (isPipWindow) return;
    const media = currentMediaRef.current;
    const mKey = mediaKey(media);
    if (!media || !mKey || endedHandledRef.current === mKey) return;
    // 0.9.4 — un média TV hors de sa route watch est MORT : ni boucle,
    // ni auto-next (ce chemin rechargeait le flux après le stop).
    if (media.id < 0 && !window.location.hash.includes("/tv/watch")) {
      return;
    }
    endedHandledRef.current = mKey;

    // 0.7.9 : fin de lecture → on fige la progression sur la durée pour que le
    // statut « Vu » soit posé à coup sûr (la dernière sauvegarde périodique peut
    // dater de 5 s). Les médias privés (coffre) n'ont pas de statut de visionnage.
    if (media.id >= 0 && !isOnlineMedia(media) && !media.isPrivate && durationRef.current > 0) {
      playerApi
        .saveProgress(media.id, durationRef.current, durationRef.current)
        .then(() => notifyWatchStateChanged())
        .catch(() => {});
    }

    // 0.9.1 : médias TV absents de la base → pas d'historique (idem en ligne).
    if (
      media.id >= 0 &&
      !isOnlineMedia(media) &&
      positionRef.current >= 30 &&
      durationRef.current > 0
    ) {
      void titleApi
        .recordWatch(media.id, positionRef.current, durationRef.current)
        .catch(() => {});
    }

    if (loopRef.current) {
      if (consecutiveErrorCountRef.current > 0) return;
      setPosition(0);
      endedHandledRef.current = null;
      void loadMedia(media, loadGeneration, undefined, 0, playbackSettingsRef.current);
    } else if (autoNextRef.current) {
      if (consecutiveErrorCountRef.current >= 2) {
        return;
      }
      const { items, currentIndex } = queueRef.current;
      if (currentIndex !== null && items.length > 0) {
        let nextIndex: number | null = null;
        if (shuffleRef.current && items.length > 1) {
          do {
            nextIndex = Math.floor(Math.random() * items.length);
          } while (nextIndex === currentIndex);
        } else if (currentIndex < items.length - 1) {
          nextIndex = currentIndex + 1;
        }
        // `background = true` : l'enchaînement automatique ne doit JAMAIS
        // rouvrir la vue immersive (sinon un lecteur musique réduit en
        // mini-barre se réaffiche à chaque morceau). Si la vue est déjà
        // ouverte elle le reste : le drapeau n'empêche que l'ouverture.
        if (nextIndex !== null) {
          loadAndBroadcast(items, nextIndex, true, playbackSettingsRef.current);
        }
      }
    }
  };

  /** 0.4.0 : activité de visionnage (amis) — même rythme que la
  sauvegarde de progression (5 s), jamais de spam SQLite. */
  const publishActivity = () => {
    const media = currentMediaRef.current;
    if (!media || durationRef.current <= 0) return;
    const extra = media as {
      titleId?: number;
      poster?: string;
      categoryKey?: string;
    };
    friendsApi
      .updateActivity({
        title_id: extra.titleId ?? null,
        title_name: media.title ?? null,
        poster: extra.poster ?? null,
        category_key: extra.categoryKey ?? null,
        position_seconds: positionRef.current,
        duration_seconds: durationRef.current,
      })
      .catch(() => {});
  };

  const saveProgressNow = () => {
    const media = currentMediaRef.current;
    // 0.9.1 : médias TV absents de la base → pas de progression.
    if (media && durationRef.current > 0 && media.id >= 0) {
      if (!isOnlineMedia(media)) {
        const saveProgress = media.isPrivate
          ? playerApi.savePrivateProgress
          : playerApi.saveProgress;
        const startedMediaId = media.id;
        saveProgress(media.id, positionRef.current, durationRef.current)
          .then(() => {
            // Premier passage de ce média au-delà de 30 s : il est maintenant
            // « En cours » → on prévient les grilles et listes affichées.
            if (
              !media.isPrivate &&
              positionRef.current >= 30 &&
              watchStartedNotifiedRef.current !== startedMediaId
            ) {
              watchStartedNotifiedRef.current = startedMediaId;
              notifyWatchStateChanged();
            }
          })
          .catch(() => {});
      }
      publishActivity();
    }
  };

  useEffect(() => {
    const unlistenState = listen<PlayerStateEvent>("player-state", (event) => {
      const bufferedSeconds = (event.payload as { buffered_seconds?: number })
        .buffered_seconds;
      if (typeof bufferedSeconds === "number") setBuffered(bufferedSeconds);
      const buffering = (event.payload as { buffering?: boolean | null }).buffering;
      if (typeof buffering === "boolean") setIsBuffering(buffering);

      const { position_seconds, duration_seconds, playing, ended, error } =
        event.payload;
      if (position_seconds !== undefined && position_seconds !== null) {
        // Pendant un seek manuel, la position réelle (ancienne) ramènerait le curseur en arrière.
        if (scrubberRef.current?.acceptPosition(position_seconds) !== false) {
          setPosition(position_seconds);
        }
      }
      if (duration_seconds !== undefined && duration_seconds !== null) {
        setDuration(duration_seconds);
        if (duration_seconds > 0) {
          consecutiveErrorCountRef.current = 0;
        }
      }
      if (playing !== undefined && playing !== null) {
        setIsPlaying(playing);
      }
      if (error) {
        consecutiveErrorCountRef.current += 1;
        setLastError(`Lecture impossible : ${error}`);
      }
      if (ended) {
        if (!error) {
          consecutiveErrorCountRef.current = 0;
        }
        handleEnded();
      } else if (
        !userPausedRef.current &&
        playing === false &&
        durationRef.current > 0 &&
        positionRef.current >= durationRef.current - 1
      ) {
        // Repli : certains flux ne renvoient jamais `ended: true` —
        // ignoré si la pause vient d'un clic utilisateur.
        handleEnded();
      }
    });

    let lastMediaKey: string | null = null;
    let lastLoadSeq: number | undefined = undefined;
    const unlistenQueue = listen<PlaybackQueueState>("player-queue-changed", (event) => {
      const state = event.payload as PlaybackQueueState & {
        background?: boolean;
        loadSeq?: number;
      };
      const rawMedia =
        state.currentIndex !== null ? state.items[state.currentIndex] ?? null : null;
      // 0.9.8 — la fenêtre PiP (label "player") IGNORE les médias TV :
      // (1) son <canvas> caché volerait le canal de surface de la page
      // watch (attach_surface remplace le destinataire des trames !) ;
      // (2) son hash ne contient JAMAIS /tv/watch → ses filets
      // hashchange/TV-POLL tueraient la lecture légitime toutes les 500 ms.
      const state2 =
        isPipWindow && rawMedia !== null && rawMedia.id < 0
          ? ({ ...EMPTY_QUEUE } as PlaybackQueueState & { background?: boolean; loadSeq?: number })
          : state;
      const media =
        state2.currentIndex !== null ? state2.items[state2.currentIndex] ?? null : null;
      const nextKey = mediaKey(media);
      const isNewLoad = state2.loadSeq !== undefined && state2.loadSeq !== lastLoadSeq;
      const isPathFillOnly =
        !isNewLoad &&
        media !== null &&
        lastMediaKey !== null &&
        nextKey !== lastMediaKey &&
        media.resolveTrack !== undefined;
      const mediaChanged = !isPathFillOnly && (nextKey !== lastMediaKey || isNewLoad);
      lastMediaKey = nextKey;
      if (state2.loadSeq !== undefined) {
        lastLoadSeq = state2.loadSeq;
      }
      setQueue(state2);
      if (mediaChanged) {
        setIsPlaying(media !== null);
        setPosition(0);
        setDuration(0);
        setIsBuffering(false);
        setBuffered(0);
        endedHandledRef.current = null;
        userPausedRef.current = false;
        scrubberRef.current?.reset();
        setLastError(null);
        const onAetherFyWatch = window.location.hash.includes("/aetherfy/watch");
        if (media?.mode && !state2.background && !onAetherFyWatch) {
          setImmersiveOpen(true);
        }
        if (media === null) {
          setImmersiveOpen(false);
          syncFullscreen(false);
          friendsApi.clearActivity().catch(() => {});
        }
      }
    });

    const unlistenSettings = listen<PlayerSettingsChangedPayload>(
      "player-settings-changed",
      (event) => {
        setVolume(event.payload.volume);
        setMuted(event.payload.muted);
        setRateState(event.payload.rate);
      }
    );

    const unlistenExtras = listen<{ loop: boolean; autoNext: boolean }>(
      "player-extras-changed",
      (event) => {
        setLoopEnabled(event.payload.loop);
        setAutoNextEnabled(event.payload.autoNext);
      }
    );

    const unlistenClosed = listen("player-window-closed", () => {
      setIsDetached(false);
    });

    return () => {
      void unlistenState.then((fn) => fn());
      void unlistenQueue.then((fn) => fn());
      void unlistenSettings.then((fn) => fn());
      void unlistenExtras.then((fn) => fn());
      void unlistenClosed.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => {
      const target = document.getElementById(FULLSCREEN_TARGET_ID);
      setIsFullscreen(document.fullscreenElement === target);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  // 0.9.3 — filet route (sécurité supplémentaire ; le vrai tueur est le
// verrou loadMedia 0.9.4 + le TV-POLL 0.9.7 ci-dessous).
useEffect(() => {
  if (isPipWindow) return; // 0.9.8 : seule la fenêtre "main" pilote les kills TV
  const onChange = () => {
    if (window.location.hash.includes("/tv/watch")) return;
    const m = currentMediaRef.current;
    if (m && m.id < 0) {
      void playerApi.stop();
      void emit("player-queue-changed", EMPTY_QUEUE satisfies PlaybackQueueState);
    }
  };
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}, []);

  // 0.9.7 — TV-POLL : filet BASÉ SUR L'ÉTAT, pas sur les événements
// (hashchange ne se déclenche JAMAIS avec pushState/HashRouter).
// Toutes les 500 ms uniquement tant qu'un média TV (`id < 0`) est actif :
// si ce média TV survit hors de sa route watch, stop Rust + file vidée.
useEffect(() => {
  if (isPipWindow || !currentMedia || currentMedia.id >= 0) return;
  const t = window.setInterval(() => {
    const m = currentMediaRef.current;
    if (m && m.id < 0 && !window.location.hash.includes("/tv/watch")) {
      console.warn("[AFY-DBG] TV-POLL : média TV hors route → stop");
      void playerApi.stop();
      void emit("player-queue-changed", EMPTY_QUEUE satisfies PlaybackQueueState);
    }
  }, TV_POLL_INTERVAL_MS);
  return () => window.clearInterval(t);
}, [currentMedia?.id]);

  useEffect(() => {
    if (isPipWindow) return;
    if (!currentMedia || !isPlaying) return;
    const interval = window.setInterval(saveProgressNow, PROGRESS_SAVE_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [currentMedia, isPlaying]);

  const hasNext = queue.currentIndex !== null && queue.currentIndex < queue.items.length - 1;
  const hasPrevious = queue.currentIndex !== null && queue.currentIndex > 0;
  // Vue immersive à afficher. Une vidéo AetherFy en ligne est lancée « en place »
  // SANS `mode` (voir AetherFyWatchPage : pas d'ouverture automatique de la
  // vue immersive) ; sans ce repli, le bouton « Ouvrir la vue classique »
  // posait `immersiveOpen` mais AppShell n'affichait aucune vue (`mode` nul) :
  // la page n'affichait que « Lecture dans la vue classique… ». Seule une
  // ouverture VOLONTAIRE (`openImmersive`) fait apparaître cette vue : les
  // ouvertures automatiques exigent toujours `media.mode`.
  const rawMode = currentMedia?.mode;
  const immersiveMode: "audio" | "video" | null =
    rawMode === "audio" || rawMode === "video"
      ? rawMode
      : isAetherFyInlineVideo(currentMedia)
        ? "video"
        : null;

  // Préchargement du média SUIVANT pendant la lecture du média courant : quand il se termine (ou
  // sur « suivant »), son flux est déjà résolu et il démarre sans attendre l'extraction. On laisse
  // une courte fenêtre au média courant pour démarrer sans saturer la bande passante.
  const prefetchedRef = useRef<string | null>(null);
  useEffect(() => {
    if (isPipWindow || !currentMedia) return;
    const settings = loadPrefetchSettings();
    const target = prefetchTarget(queue.items, queue.currentIndex, settings, shuffleEnabled);
    if (target) {
      const key = `${target.audio ? "audio" : "video"}|${target.path}`;
      if (prefetchedRef.current === key) return;
      const delayMs = target.audio ? 1200 : 2200;
      const timer = window.setTimeout(() => {
        prefetchedRef.current = key;
        void playerApi.prefetch(target.path, target.audio).catch(() => {});
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
    // Pistes suivantes issues du catalogue MusicBrainz sans URL résolue : pré-résolution puis préchargement.
    if (!shuffleEnabled && queue.currentIndex !== null && settings.music) {
      const next = queue.items[queue.currentIndex + 1];
      const afterNext = queue.items[queue.currentIndex + 2];
      if (next && !next.path && next.resolveTrack) {
        const key = `resolve|${next.resolveTrack.id}|${next.resolveTrack.title}`;
        if (prefetchedRef.current === key) return;
        const timer = window.setTimeout(() => {
          prefetchedRef.current = key;
          void musicApi
            .resolveTrack(next.resolveTrack!)
            .then((res) => {
              const url = watchUrl("youtube", res.video_id);
              next.path = url;
              next.youtubeId = res.video_id;
              if (!next.thumbnail) {
                next.thumbnail = `https://i.ytimg.com/vi/${res.video_id}/hqdefault.jpg`;
              }
              return playerApi.prefetch(url, true);
            })
            .catch(() => {})
            .finally(() => {
              if (afterNext && !afterNext.path && afterNext.resolveTrack) {
                void musicApi
                  .resolveTrack(afterNext.resolveTrack)
                  .then((res2) => {
                    const url2 = watchUrl("youtube", res2.video_id);
                    afterNext.path = url2;
                    afterNext.youtubeId = res2.video_id;
                    if (!afterNext.thumbnail) {
                      afterNext.thumbnail = `https://i.ytimg.com/vi/${res2.video_id}/hqdefault.jpg`;
                    }
                    return playerApi.prefetch(url2, true);
                  })
                  .catch(() => {});
              }
            });
        }, 1200);
        return () => window.clearTimeout(timer);
      }
    }
  }, [isPipWindow, currentMedia?.id, currentMedia?.path, queue.items, queue.currentIndex, shuffleEnabled]);

  const coreValue = useMemo<PlayerCoreContextValue>(
    () => ({
      currentMedia,
      isPlaying,
      duration,
      isBuffering,
      volume,
      muted,
      rate,
      isFullscreen,
      displayMode,
      setDisplayMode,
      isDetached,
      hasNext,
      hasPrevious,
      lastError,
      dismissError: () => setLastError(null),
      loopEnabled,
      autoNextEnabled,
      shuffleEnabled,
      play: (media) => {
        consecutiveErrorCountRef.current = 0;
        loadAndBroadcast([media], 0, false, playbackSettingsRef.current);
      },
      playQueue: (items, startIndex) => {
        if (items.length === 0) return;
        consecutiveErrorCountRef.current = 0;
        const clampedIndex = Math.min(Math.max(startIndex, 0), items.length - 1);
        loadAndBroadcast(items, clampedIndex, false, playbackSettingsRef.current);
      },
      playQueueBackground: (items, startIndex) => {
        if (items.length === 0) return;
        consecutiveErrorCountRef.current = 0;
        const clampedIndex = Math.min(Math.max(startIndex, 0), items.length - 1);
        loadAndBroadcast(items, clampedIndex, true, playbackSettingsRef.current);
      },
      playNext: () => {
        consecutiveErrorCountRef.current = 0;
        const { items, currentIndex } = queueRef.current;
        if (currentIndex === null || items.length === 0) return;
        if (shuffleRef.current && items.length > 1) {
          let n = currentIndex;
          while (n === currentIndex) {
            n = Math.floor(Math.random() * items.length);
          }
          loadAndBroadcast(items, n, true, playbackSettingsRef.current);
          return;
        }
        if (currentIndex >= items.length - 1) return;
        loadAndBroadcast(items, currentIndex + 1, true, playbackSettingsRef.current);
      },
      playPrevious: () => {
        consecutiveErrorCountRef.current = 0;
        const { items, currentIndex } = queueRef.current;
        if (currentIndex === null) return;
        if (
          positionRef.current > PREVIOUS_RESTART_THRESHOLD_SECONDS ||
          currentIndex === 0
        ) {
          setPosition(0);
          scrubberRef.current?.seek(0, 0);
          return;
        }
        loadAndBroadcast(items, currentIndex - 1, true, playbackSettingsRef.current);
      },
      togglePlay: () => {
        const next = !isPlaying;
        userPausedRef.current = !next;
        setIsPlaying(next);
        if (hybridNativeVideo.isActive()) {
          hybridNativeVideo.setPaused(!next);
        } else {
          void playerApi.setPaused(!next);
        }
      },
      seek: (seconds) => {
        setPosition(seconds);
        // Fichier local : un seek toutes les 120 ms au plus pendant le glissement ; flux en
        // ligne : 300 ms (chaque seek relance une requête réseau).
        const media = currentMediaRef.current;
        scrubberRef.current?.seek(seconds, media && isOnlineMedia(media) ? 300 : 120);
      },
      setVolumeLevel: (level) => {
        setVolume(level);
        hybridNativeVideo.setVolume(level);
        if (volumeDebounceRef.current !== null) {
          window.clearTimeout(volumeDebounceRef.current);
        }
        volumeDebounceRef.current = window.setTimeout(() => {
          void playerApi.setVolume(level);
          const next = { volume: level, muted, rate };
          void emit("player-settings-changed", next);
          void playerSettingsApi.save(next);
        }, 150);
      },
      toggleMuted: () => {
        const muteNext = !muted;
        setMuted(muteNext);
        hybridNativeVideo.setMuted(muteNext);
        void playerApi.setMuted(muteNext);
        const next = { volume, muted: muteNext, rate };
        void emit("player-settings-changed", next);
        void playerSettingsApi.save(next);
      },
      setRate: (value) => {
        setRateState(value);
        hybridNativeVideo.setRate(value);
        void playerApi.setRate(value);
        const next = { volume, muted, rate: value };
        void emit("player-settings-changed", next);
        void playerSettingsApi.save(next);
      },
      toggleLoop: () => {
        const next = !loopEnabled;
        setLoopEnabled(next);
        try {
          localStorage.setItem("avm-player-loop", next ? "1" : "0");
        } catch {}
        void emit("player-extras-changed", { loop: next, autoNext: autoNextEnabled });
      },
      toggleAutoNext: () => {
        const next = !autoNextEnabled;
        setAutoNextEnabled(next);
        try {
          localStorage.setItem("avm-player-autonext", next ? "1" : "0");
        } catch {}
        void emit("player-extras-changed", { loop: loopEnabled, autoNext: next });
      },
      toggleShuffle: () => {
        const next = !shuffleEnabled;
        setShuffleEnabled(next);
        try {
          localStorage.setItem("avm-player-shuffle", next ? "1" : "0");
        } catch {}
      },
      queueNext: (index: number) => {
        const { items, currentIndex } = queueRef.current;
        if (currentIndex === null) return;
        if (index === currentIndex || index < 0 || index >= items.length) return;
        const newItems = [...items];
        const [moved] = newItems.splice(index, 1);
        const currentPos = index < currentIndex ? currentIndex - 1 : currentIndex;
        newItems.splice(currentPos + 1, 0, moved);
        void emit("player-queue-changed", {
          items: newItems,
          currentIndex: currentPos,
        } satisfies PlaybackQueueState);
      },
      toggleFullscreen: () => syncFullscreen(!isFullscreen),
      toggleDetached: () => {
        if (isDetached) {
          windowApi
            .closePlayerWindow()
            .then(() => setIsDetached(false))
            .catch((err) => {
              console.error("[PiP] Échec de la fermeture PiP.", err);
              setLastError(translate("socialTv.playerExtra.pipCloseFailed"));
            });
          return;
        }
        if (hybridNativeVideo.isActive() && currentMediaRef.current) {
          const resumePos = positionRef.current;
          const fallbackPath = currentMediaRef.current.path;
          hybridNativeVideo.unload();
          void playerApi.load(fallbackPath).then(() => {
            if (resumePos > 0.5) void playerApi.seek(resumePos);
          });
        }
        windowApi
          .openPlayerWindow()
          .then(() => {
            setIsDetached(true);
            // Le webview PiP est resté caché jusque-là : on lui renvoie
            // explicitement la file et la position/durée courantes (mpv
            // n'émet la durée qu'à son changement), sans quoi il peut
            // s'ouvrir sur « Aucune lecture en cours ».
            void emit("player-queue-changed", { ...queueRef.current, background: true });
            void emit("player-state", {
              ended: false,
              position_seconds: positionRef.current,
              duration_seconds: durationRef.current,
            });
          })
          .catch((err) => {
            console.error("[PiP] Échec de l'ouverture PiP.", err);
            setLastError(translate("socialTv.playerExtra.pipOpenFailed"));
          });
      },
      stop: () => {
        const media = currentMediaRef.current;
        const mKey = mediaKey(media);
        // 0.9.1 : médias TV absents de la base → pas d'historique.
        if (
          media &&
          media.id >= 0 &&
          !isOnlineMedia(media) &&
          endedHandledRef.current !== mKey &&
          durationRef.current > 0 &&
          positionRef.current >= 30
        ) {
          void titleApi
            .recordWatch(media.id, positionRef.current, durationRef.current)
            .catch(() => {});
        }
        // 0.7.9 : dernier instantané de progression à l'arrêt. Sans lui, la
        // dernière sauvegarde périodique peut dater de 5 s et fausser « En cours /
        // Vu » quand on quitte juste avant ou pendant le générique.
        if (
          media &&
          media.id >= 0 &&
          !isOnlineMedia(media) &&
          !media.isPrivate &&
          endedHandledRef.current !== mKey &&
          durationRef.current > 0
        ) {
          playerApi
            .saveProgress(media.id, positionRef.current, durationRef.current)
            .then(() => notifyWatchStateChanged())
            .catch(() => {});
        }
        endedHandledRef.current = null;
        scrubberRef.current?.reset();
        hybridNativeVideo.unload();
        void playerApi.stop();
        friendsApi.clearActivity().catch(() => {});
        windowApi
          .closePlayerWindow()
          .catch((err) => console.error("[PiP] Échec de la fermeture (stop()).", err));
        setIsDetached(false);
        setImmersiveOpen(false);
        void emit("player-queue-changed", EMPTY_QUEUE satisfies PlaybackQueueState);
      },
      captureScreenshot: () =>
        hybridNativeVideo.isActive()
          ? hybridNativeVideo.captureScreenshot().catch(() => null)
          : playerApi.captureScreenshot().catch(() => null),
      queue,
      immersiveMode,
      // 0.7.9 — masque de route AetherFy.
      immersiveOpen: immersiveOpen && !onAfyWatch,
      openImmersive: () => setImmersiveOpen(true),
      closeAudioView: () => setImmersiveOpen(false),
    }),
    [
      currentMedia,
      isPlaying,
      duration,
      isBuffering,
      volume,
      muted,
      rate,
      isFullscreen,
      displayMode,
      isDetached,
      hasNext,
      hasPrevious,
      lastError,
      loopEnabled,
      autoNextEnabled,
      shuffleEnabled,
      queue,
      immersiveMode,
      immersiveOpen,
      onAfyWatch,
    ]
  );

  const progressValue = useMemo<PlayerProgressValue>(
    () => ({ position, duration, buffered }),
    [position, duration, buffered]
  );

  return (
    <PlayerCoreContext.Provider value={coreValue}>
      <PlayerProgressContext.Provider value={progressValue}>
        {children}
      </PlayerProgressContext.Provider>
    </PlayerCoreContext.Provider>
  );
}

/** Accès à l'état du lecteur SANS re-rendu sur les ticks de progression (`position`/`buffered`). */
export function usePlayerCore(): PlayerCoreContextValue {
  const ctx = useContext(PlayerCoreContext);
  if (!ctx) {
    throw new Error(translate("socialTv.playerExtra.usePlayerContextErr"));
  }
  return ctx;
}

/** Abonnement ciblé uniquement à `position`, `duration` et `buffered`. */
export function usePlayerProgress(): PlayerProgressValue {
  const ctx = useContext(PlayerProgressContext);
  if (!ctx) {
    throw new Error(translate("socialTv.playerExtra.usePlayerContextErr"));
  }
  return ctx;
}

export function usePlayer(): PlayerContextValue {
  const core = usePlayerCore();
  const progress = usePlayerProgress();
  return useMemo(() => ({ ...core, ...progress }), [core, progress]);
}