import { emit } from "@tauri-apps/api/event";
import Hls from "hls.js";
import type { PlayerStateEvent, PlayerTrack } from "@aethervault/shared-types";
import {
  playerApi,
  type ClientCaps,
  type LocalAudioTrack,
  type LocalPrepareResponse,
  type LocalSubtitleTrack,
} from "../features/player/api";
import {
  equalizerApi,
  subscribeEqualizerState,
  type EqualizerFilterConfig,
} from "../features/playerSettings/equalizerApi";

const FIT_MODES: Record<"contain" | "cover" | "stretch" | "original", string> = {
  contain: "contain",
  cover: "cover",
  stretch: "fill",
  original: "none",
};

const SHADER_CSS: Record<string, string> = {
  off: "none",
  sharp: "url(#avm-post-sharp)",
  vivid: "url(#avm-post-vivid)",
  anime: "url(#avm-post-anime)",
};

const EQ_FREQUENCIES = [62, 115, 250, 450, 630, 1250, 2700, 5300, 7500, 13000];

type HybridStatePayload = Partial<PlayerStateEvent> & {
  buffered_seconds?: number;
  buffering?: boolean;
};

function emitState(partial: HybridStatePayload): void {
  void emit("player-state", {
    ended: false,
    ...partial,
  });
}

type FallbackHandler = (
  path: string,
  startSeconds: number,
  subtitleId?: number | null
) => void;

/**
 * Contrôleur hybride 100 % GPU (Piste B) :
 * - Lit les vidéos locales directement en `<video>` HTML5 GPU (ou via remux
 *   HLS sans ré-encodage vidéo `-c:v copy` pour MKV/AC3/DTS/multi-audio) ;
 * - Conserve les sous-titres WebVTT, le choix de piste audio, les shaders GPU
 *   (filtres SVG), l'égaliseur 10 bandes WebAudio et les captures PNG ;
 * - Bascule automatiquement et sans coupure vers `libmpv` (`hwdec=auto-copy-safe`)
 *   si le codec l'exige, si un sous-titre image (PGS/VobSub) est sélectionné,
 *   ou si une erreur de décodage navigateur survient.
 */
class HybridNativeVideoController {
  private video: HTMLVideoElement;
  private active = false;
  private mode: "direct" | "hls" = "direct";
  private path = "";
  private session: string | null = null;
  private offset = 0;
  private duration = 0;
  private audioTracks: LocalAudioTrack[] = [];
  private audioRank: number | null = null;
  private subtitleTracks: LocalSubtitleTrack[] = [];
  private selectedSubtitleId: number | null = null;
  private hls: Hls | null = null;
  private wantPlay = false;
  private pendingSeek: number | null = null;
  private loadToken = 0;
  private restartTimer: number | null = null;
  private diagTimer: number | null = null;
  private lastTick = 0;
  private lastBuffered = 0;
  private hlsRetries = { network: 0, media: 0 };
  private cachedCaps: ClientCaps | null = null;
  private activeListeners = new Set<(active: boolean) => void>();
  private fallbackHandler: FallbackHandler | null = null;

  // Égaliseur WebAudio (connecté paresseusement dès qu'un profil EQ est actif).
  private audioCtx: AudioContext | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private bassFilter: BiquadFilterNode | null = null;
  private clarityFilter: BiquadFilterNode | null = null;
  private lastEqConfig: EqualizerFilterConfig | null = null;
  private eqSubscribed = false;

  constructor() {
    const v = document.createElement("video");
    v.setAttribute("playsinline", "");
    v.preload = "auto";
    v.controls = false;
    v.crossOrigin = "anonymous";
    v.style.cssText =
      "width:100%;height:100%;display:block;background:#000;object-fit:contain;";
    this.video = v;
    this.bindVideoEvents();
  }

  private bindVideoEvents(): void {
    const v = this.video;

    v.addEventListener("loadedmetadata", () => {
      if (!this.active) return;
      this.reportDuration();
      if (this.pendingSeek !== null) {
        try {
          v.currentTime = this.pendingSeek;
        } catch {
          // ignore if not ready yet
        }
        this.pendingSeek = null;
      }
    });

    v.addEventListener("durationchange", () => {
      if (this.active && this.mode === "direct") this.reportDuration();
    });

    v.addEventListener("timeupdate", () => {
      if (!this.active) return;
      const now = performance.now();
      if (now - this.lastTick < 200) return;
      this.lastTick = now;
      const payload: HybridStatePayload = {
        position_seconds: this.position(),
      };
      const b = this.bufferedEnd();
      if (b !== this.lastBuffered) {
        this.lastBuffered = b;
        payload.buffered_seconds = b;
      }
      emitState(payload);
    });

    v.addEventListener("progress", () => {
      if (!this.active) return;
      const b = this.bufferedEnd();
      if (b !== this.lastBuffered) {
        this.lastBuffered = b;
        emitState({ buffered_seconds: b });
      }
    });

    v.addEventListener("play", () => {
      if (this.active) emitState({ playing: true });
    });

    v.addEventListener("pause", () => {
      if (this.active && !v.ended) emitState({ playing: false });
    });

    v.addEventListener("waiting", () => {
      if (this.active) emitState({ buffering: true });
    });

    v.addEventListener("playing", () => {
      if (this.active) emitState({ buffering: false, playing: true });
    });

    v.addEventListener("canplay", () => {
      if (this.active) emitState({ buffering: false });
    });

    v.addEventListener("seeked", () => {
      if (this.active) emitState({ position_seconds: this.position() });
    });

    v.addEventListener("ended", () => {
      if (!this.active) return;
      emitState({
        ended: true,
        playing: false,
        position_seconds: this.duration > 0 ? this.duration : this.position(),
      });
    });

    v.addEventListener("error", () => {
      if (!this.active || this.hls) return;
      const pos = this.position();
      const targetPath = this.path;
      console.warn(
        "[hybrid-gpu] Erreur élément <video>, repli automatique vers libmpv"
      );
      this.triggerFallback(targetPath, pos);
    });
  }

  private setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.activeListeners.forEach((cb) => cb(next));
  }

  public isActive(): boolean {
    return this.active;
  }

  public subscribe(cb: (active: boolean) => void): () => void {
    this.activeListeners.add(cb);
    return () => {
      this.activeListeners.delete(cb);
    };
  }

  public setFallbackHandler(handler: FallbackHandler): void {
    this.fallbackHandler = handler;
  }

  private triggerFallback(
    path: string,
    startSeconds: number,
    subtitleId?: number | null
  ): void {
    this.unload();
    this.fallbackHandler?.(path, startSeconds, subtitleId);
  }

  public position(): number {
    return this.offset + (this.video.currentTime || 0);
  }

  private reportDuration(): void {
    if (this.duration > 0) {
      emitState({ duration_seconds: this.duration });
      return;
    }
    if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
      emitState({ duration_seconds: this.video.duration });
    }
  }

  private bufferedEnd(): number {
    try {
      const t = this.video.currentTime;
      const b = this.video.buffered;
      for (let i = 0; i < b.length; i++) {
        if (t >= b.start(i) - 0.25 && t <= b.end(i) + 0.25) {
          return this.offset + b.end(i);
        }
      }
    } catch {
      // ignore
    }
    return 0;
  }

  private seekableEnd(): number {
    try {
      const s = this.video.seekable;
      return s.length > 0 ? s.end(s.length - 1) : 0;
    } catch {
      return 0;
    }
  }

  public detectCaps(): ClientCaps {
    if (this.cachedCaps) return this.cachedCaps;
    const supported = (mime: string): boolean => {
      try {
        if (window.MediaSource && typeof window.MediaSource.isTypeSupported === "function") {
          if (window.MediaSource.isTypeSupported(mime)) return true;
        }
      } catch {
        // ignore
      }
      const r = this.video.canPlayType(mime);
      return r === "probably" || r === "maybe";
    };
    let hdr = false;
    try {
      hdr = Boolean(window.matchMedia?.("(dynamic-range: high)").matches);
    } catch {
      hdr = false;
    }
    const dpr = window.devicePixelRatio || 1;
    const maxH = Math.round(
      Math.max(window.screen?.width || 1920, window.screen?.height || 1080) * dpr
    );
    this.cachedCaps = {
      h264: supported('video/mp4; codecs="avc1.640028"'),
      hevc:
        supported('video/mp4; codecs="hvc1.1.6.L120.B0"') ||
        supported('video/mp4; codecs="hev1.1.6.L120.B0"'),
      hevc10:
        supported('video/mp4; codecs="hvc1.2.4.L150.B0"') ||
        supported('video/mp4; codecs="hev1.2.4.L150.B0"'),
      av1: supported('video/mp4; codecs="av01.0.08M.08"'),
      vp9: supported('video/mp4; codecs="vp09.00.10.08"'),
      aac: supported('audio/mp4; codecs="mp4a.40.2"'),
      ac3: supported('audio/mp4; codecs="ac-3"'),
      eac3: supported('audio/mp4; codecs="ec-3"'),
      opus: supported('audio/mp4; codecs="opus"'),
      mp3:
        supported('audio/mp4; codecs="mp4a.6B"') ||
        supported('audio/mp4; codecs="mp4a.69"') ||
        supported('audio/mp4; codecs="mp3"'),
      flac:
        supported('audio/mp4; codecs="fLaC"') ||
        supported('audio/mp4; codecs="flac"'),
      alac: supported('audio/mp4; codecs="alac"'),
      hdr,
      max_height: Math.max(720, Math.min(2160, maxH)),
    };
    return this.cachedCaps;
  }

  private ensureEqSubscription(): void {
    if (this.eqSubscribed) return;
    this.eqSubscribed = true;
    void equalizerApi
      .getState()
      .then((s) => this.applyEqualizerConfig(s.config))
      .catch(() => {});
    subscribeEqualizerState((payload) => {
      this.applyEqualizerConfig(payload.config);
    });
  }

  public applyEqualizerConfig(config: EqualizerFilterConfig): void {
    this.lastEqConfig = config;
    const anyActiveGain =
      config.enabled &&
      (config.bands.some((g) => Math.abs(g) > 0.05) ||
        config.bass_boost > 0 ||
        config.clarity > 0);
    if (!this.audioCtx) {
      if (!anyActiveGain) return;
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(this.video);
        const bass = ctx.createBiquadFilter();
        bass.type = "lowshelf";
        bass.frequency.value = 85;
        const clarity = ctx.createBiquadFilter();
        clarity.type = "highshelf";
        clarity.frequency.value = 4200;

        const bands = EQ_FREQUENCIES.map((freq) => {
          const f = ctx.createBiquadFilter();
          f.type = "peaking";
          f.frequency.value = freq;
          f.Q.value = 1.4;
          f.gain.value = 0;
          return f;
        });

        let prev: AudioNode = source;
        for (const f of bands) {
          prev.connect(f);
          prev = f;
        }
        prev.connect(bass);
        bass.connect(clarity);
        clarity.connect(ctx.destination);

        this.audioCtx = ctx;
        this.eqFilters = bands;
        this.bassFilter = bass;
        this.clarityFilter = clarity;
      } catch (err) {
        console.warn("[hybrid-gpu] WebAudio EQ indisponible :", err);
        return;
      }
    }

    const enabled = config.enabled;
    this.eqFilters.forEach((f, idx) => {
      f.gain.value = enabled ? config.bands[idx] ?? 0 : 0;
    });
    if (this.bassFilter) {
      this.bassFilter.gain.value = enabled ? config.bass_boost * 0.7 : 0;
    }
    if (this.clarityFilter) {
      this.clarityFilter.gain.value = enabled ? config.clarity * 0.5 : 0;
    }
  }

  private tryPlay(): void {
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => {});
    }
    void this.video.play().catch((err) => {
      if (err && err.name === "NotAllowedError") {
        emitState({ playing: false });
      }
    });
  }

  private destroyHls(): void {
    if (this.hls) {
      try {
        this.hls.destroy();
      } catch {
        // ignore
      }
      this.hls = null;
    }
  }

  private stopDiagnostics(): void {
    if (this.diagTimer !== null) {
      window.clearInterval(this.diagTimer);
      this.diagTimer = null;
    }
  }

  private startDiagnostics(myToken: number): void {
    this.stopDiagnostics();
    this.diagTimer = window.setInterval(() => {
      if (!this.active || myToken !== this.loadToken || this.video.paused) return;
      if (this.video.currentTime < 1.5) return;
      const vidWithStats = this.video as HTMLVideoElement & {
        webkitAudioDecodedByteCount?: number;
      };
      if (
        !this.video.muted &&
        this.video.volume > 0 &&
        this.audioTracks.length > 0 &&
        this.video.currentTime >= 2.5 &&
        typeof vidWithStats.webkitAudioDecodedByteCount === "number" &&
        vidWithStats.webkitAudioDecodedByteCount === 0
      ) {
        console.warn("[hybrid-gpu] Piste audio muette, repli vers libmpv");
        this.stopDiagnostics();
        this.triggerFallback(this.path, this.position());
        return;
      }
      if (this.video.readyState >= 2 && this.video.videoWidth === 0) {
        console.warn("[hybrid-gpu] Aucune image vidéo décodée, repli vers libmpv");
        this.stopDiagnostics();
        this.triggerFallback(this.path, this.position());
      }
    }, 1200);
  }

  private resetElement(): void {
    this.destroyHls();
    try {
      this.video.pause();
    } catch {
      // ignore
    }
    this.clearSubtitleTracks();
    this.video.removeAttribute("src");
    try {
      this.video.load();
    } catch {
      // ignore
    }
  }

  private stopSession(id: string | null): void {
    if (!id) return;
    void playerApi.stopLocalSession(id).catch(() => {});
  }

  private clearSubtitleTracks(): void {
    const existing = this.video.querySelectorAll("track");
    existing.forEach((el) => el.remove());
  }

  private applySubtitleElement(track: LocalSubtitleTrack | null): void {
    this.clearSubtitleTracks();
    if (!track || !track.vttUrl) return;
    const el = document.createElement("track");
    el.kind = "subtitles";
    el.label = track.title ?? track.lang ?? `Track ${track.id}`;
    if (track.lang) el.srclang = track.lang;
    el.src = track.vttUrl;
    el.default = true;
    this.video.appendChild(el);
    requestAnimationFrame(() => {
      for (let i = 0; i < this.video.textTracks.length; i++) {
        this.video.textTracks[i].mode = "showing";
      }
    });
  }

  private applyResponse(
    resp: LocalPrepareResponse,
    requestedStart: number,
    myToken: number
  ): void {
    if (myToken !== this.loadToken || !resp.url || !resp.mode) return;
    this.mode = resp.mode;
    this.session = resp.session;
    this.offset = resp.offset || 0;
    if (resp.duration > 0) this.duration = resp.duration;
    this.audioTracks = resp.audio || [];
    this.audioRank = this.audioTracks.find((t) => t.selected)?.id ?? null;
    this.subtitleTracks = resp.subtitles || [];
    this.hlsRetries = { network: 0, media: 0 };

    this.reportDuration();
    const localStart = requestedStart - this.offset;
    this.pendingSeek = null;

    if (this.selectedSubtitleId !== null) {
      const match =
        this.subtitleTracks.find((s) => s.id === this.selectedSubtitleId) ?? null;
      this.applySubtitleElement(match);
    }

    if (this.mode === "direct") {
      this.pendingSeek = localStart > 0.3 ? localStart : null;
      this.video.src = resp.url;
      try {
        this.video.load();
      } catch {
        // ignore
      }
      if (this.wantPlay) this.tryPlay();
    } else if (Hls.isSupported()) {
      const hls = new Hls({
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        maxBufferSize: 160 * 1000 * 1000,
        backBufferLength: 20,
        maxBufferHole: 0.5,
        startFragPrefetch: true,
        startPosition: localStart > 0.3 ? localStart : -1,
        enableWorker: true,
        manifestLoadingMaxRetry: 3,
        manifestLoadingTimeOut: 40000,
        levelLoadingTimeOut: 25000,
        fragLoadingMaxRetry: 4,
        fragLoadingTimeOut: 25000,
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (myToken !== this.loadToken || !data?.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.hlsRetries.network < 3) {
          this.hlsRetries.network += 1;
          window.setTimeout(() => {
            if (this.hls && myToken === this.loadToken) this.hls.startLoad();
          }, 600);
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.hlsRetries.media < 2) {
          this.hlsRetries.media += 1;
          this.hls?.recoverMediaError();
        } else {
          console.warn(
            "[hybrid-gpu] Erreur fatale HLS, repli vers libmpv :",
            data.details
          );
          this.triggerFallback(this.path, this.position());
        }
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (myToken === this.loadToken && this.wantPlay) this.tryPlay();
      });
      hls.loadSource(resp.url);
      hls.attachMedia(this.video);
      this.hls = hls;
    } else {
      this.video.src = resp.url;
      if (this.wantPlay) this.tryPlay();
    }
    this.startDiagnostics(myToken);
  }

  public async loadLocal(
    path: string,
    startSeconds = 0,
    options?: {
      volume?: number;
      muted?: boolean;
      rate?: number;
      displayMode?: "contain" | "cover" | "stretch" | "original";
      postShader?: string;
    }
  ): Promise<"native" | "mpv"> {
    this.unload();
    const myToken = ++this.loadToken;
    this.path = path;
    this.wantPlay = true;
    this.ensureEqSubscription();

    if (options?.volume !== undefined) {
      this.video.volume = Math.min(1, Math.max(0, options.volume));
    }
    if (options?.muted !== undefined) {
      this.video.muted = options.muted;
    }
    if (options?.rate !== undefined) {
      this.video.playbackRate = Math.min(4, Math.max(0.25, options.rate));
    }
    if (options?.displayMode) {
      this.setDisplayMode(options.displayMode);
    }
    if (options?.postShader) {
      this.setPostShader(options.postShader);
    }

    let resp: LocalPrepareResponse;
    try {
      resp = await playerApi.prepareLocal(
        path,
        this.detectCaps(),
        startSeconds > 0.5 ? startSeconds : 0,
        null,
        null
      );
    } catch (err) {
      console.warn("[hybrid-gpu] prepareLocal échoué, repli libmpv :", err);
      return "mpv";
    }

    if (myToken !== this.loadToken) {
      this.stopSession(resp.session);
      return "native";
    }

    if (resp.engine !== "native" || !resp.url) {
      console.info(
        "[hybrid-gpu] Repli vers libmpv :",
        resp.reasons.join(" ; ") || "codec/conteneur"
      );
      return "mpv";
    }

    // Coupe toute éventuelle lecture mpv en cours avant de monter `<video>`.
    void playerApi.unload().catch(() => {});
    this.setActive(true);
    emitState({ buffering: true, playing: true });
    console.info(
      `[hybrid-gpu] Lecture GPU active (${resp.mode ?? "direct"}) :`,
      resp.reasons.join(" ; ") || "natif"
    );
    this.applyResponse(resp, startSeconds, myToken);
    if (this.lastEqConfig) {
      this.applyEqualizerConfig(this.lastEqConfig);
    }
    return "native";
  }

  public unload(): void {
    this.loadToken += 1;
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.stopDiagnostics();
    this.stopSession(this.session);
    this.session = null;
    this.wantPlay = false;
    this.path = "";
    this.offset = 0;
    this.duration = 0;
    this.audioTracks = [];
    this.audioRank = null;
    this.subtitleTracks = [];
    this.selectedSubtitleId = null;
    this.pendingSeek = null;
    this.lastBuffered = 0;
    this.resetElement();
    this.setActive(false);
  }

  public setPaused(paused: boolean): void {
    if (!this.active) return;
    this.wantPlay = !paused;
    if (paused) {
      try {
        this.video.pause();
      } catch {
        // ignore
      }
    } else {
      this.tryPlay();
    }
  }

  public seek(seconds: number): void {
    if (!this.active) return;
    let target = Math.max(0, Number(seconds) || 0);
    if (this.duration > 0) target = Math.min(target, this.duration);

    if (this.mode === "direct") {
      if (this.video.readyState === 0) {
        this.pendingSeek = target;
        return;
      }
      try {
        this.video.currentTime = target;
      } catch {
        this.pendingSeek = target;
      }
      emitState({ position_seconds: target });
      return;
    }

    const local = target - this.offset;
    if (local >= 0 && local <= this.seekableEnd() - 0.6) {
      try {
        this.video.currentTime = local;
      } catch {
        // ignore
      }
      emitState({ position_seconds: target });
      return;
    }

    emitState({ position_seconds: target, buffering: true });
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
    }
    const myToken = this.loadToken;
    const targetPath = this.path;
    const audioRank = this.audioRank;
    const prevSession = this.session;
    this.session = null;
    this.destroyHls();
    this.restartTimer = window.setTimeout(() => {
      if (myToken !== this.loadToken || !this.active) return;
      void playerApi
        .prepareLocal(targetPath, this.detectCaps(), target, audioRank, prevSession)
        .then((resp) => {
          if (myToken !== this.loadToken) {
            this.stopSession(resp.session);
            return;
          }
          if (resp.engine !== "native" || !resp.url) {
            this.triggerFallback(targetPath, target);
            return;
          }
          this.applyResponse(resp, target, myToken);
        })
        .catch(() => {
          if (myToken === this.loadToken) this.triggerFallback(targetPath, target);
        });
    }, 220);
  }

  public setVolume(volume: number): void {
    this.video.volume = Math.min(1, Math.max(0, Number(volume) || 0));
  }

  public setMuted(muted: boolean): void {
    this.video.muted = Boolean(muted);
  }

  public setRate(rate: number): void {
    this.video.playbackRate = Math.min(4, Math.max(0.25, Number(rate) || 1));
  }

  public setDisplayMode(mode: "contain" | "cover" | "stretch" | "original"): void {
    this.video.style.objectFit = FIT_MODES[mode] ?? "contain";
  }

  public setPostShader(preset: string): void {
    this.video.style.filter = SHADER_CSS[preset] ?? "none";
  }

  public listTracks(): { audio: PlayerTrack[]; subtitles: PlayerTrack[] } {
    const audio: PlayerTrack[] = this.audioTracks.map((a) => {
      const parts: string[] = [];
      if (a.codec) parts.push(a.codec.toUpperCase());
      if (a.channels) {
        parts.push(a.channels > 2 ? `${a.channels - 1}.1` : a.channels === 1 ? "mono" : "stéréo");
      }
      return {
        id: a.id,
        lang: a.lang,
        title: a.title || parts.join(" ") || null,
        selected: a.id === this.audioRank,
      };
    });
    const subtitles: PlayerTrack[] = this.subtitleTracks.map((s) => ({
      id: s.id,
      lang: s.lang,
      title: s.title,
      selected: s.id === this.selectedSubtitleId,
    }));
    return { audio, subtitles };
  }

  public async setAudioTrack(trackId: number): Promise<void> {
    if (!this.active) return;
    if (trackId === this.audioRank) return;
    if (!this.audioTracks.some((t) => t.id === trackId)) return;
    const pos = this.position();
    const myToken = ++this.loadToken;
    const prevSession = this.session;
    this.session = null;
    this.pendingSeek = null;
    this.lastBuffered = 0;
    this.wantPlay = !this.video.paused || this.wantPlay;
    try {
      if (!this.video.paused) this.video.pause();
    } catch {
      // ignore
    }
    this.destroyHls();
    emitState({ buffering: true });
    try {
      const resp = await playerApi.prepareLocal(
        this.path,
        this.detectCaps(),
        pos,
        trackId,
        prevSession
      );
      if (myToken !== this.loadToken) {
        this.stopSession(resp.session);
        return;
      }
      if (resp.engine !== "native" || !resp.url) {
        this.triggerFallback(this.path, pos);
        return;
      }
      this.applyResponse(resp, pos, myToken);
    } catch {
      if (myToken === this.loadToken) this.triggerFallback(this.path, pos);
    }
  }

  public setSubtitleTrack(trackId: number | null): void {
    if (!this.active) return;
    if (trackId === null) {
      this.selectedSubtitleId = null;
      this.clearSubtitleTracks();
      return;
    }
    const rank = this.subtitleTracks.findIndex((s) => s.id === trackId);
    if (rank < 0) return;
    const track = this.subtitleTracks[rank];
    if (!track.text || !track.vttUrl) {
      // Sous-titre graphique (PGS / VobSub) : repli instantané vers libmpv à la position courante.
      this.triggerFallback(this.path, this.position(), rank);
      return;
    }
    this.selectedSubtitleId = trackId;
    this.applySubtitleElement(track);
  }

  public async captureScreenshot(): Promise<string | null> {
    if (!this.active) return null;
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (!w || !h) return null;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(this.video, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png")
    );
    if (!blob) return null;
    const buf = await blob.arrayBuffer();
    return playerApi.saveScreenshotPng(Array.from(new Uint8Array(buf)));
  }

  public attach(host: HTMLElement): () => void {
    host.appendChild(this.video);
    if (this.active && this.wantPlay && this.video.src && this.video.paused) {
      this.tryPlay();
    }
    return () => {
      if (this.video.parentNode === host) {
        host.removeChild(this.video);
      }
    };
  }
}

export const hybridNativeVideo = new HybridNativeVideoController();
