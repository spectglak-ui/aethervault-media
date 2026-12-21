/**
 * Sons d'interface — moteur de synthèse Web Audio moderne (temps réel, zéro fichier).
 *
 * Chaque micro-interaction (19 identifiants) est synthétisée en direct via Web Audio
 * (transitoires tactiles filtrés, pops organiques, clics verre/céramique et accords
 * harmoniques doux) : latence nulle dès le tout premier clic, aucune requête réseau,
 * et réglage perceptuel unique avec atténuation automatique pendant la lecture vidéo.
 *
 * Réglages (`localStorage` `avm-ui-sounds`) : activés, volume, sons au survol,
 * son d'accueil. Les changements sont diffusés par `avm-ui-sounds-changed` et `storage`.
 */

export type UiSoundId =
  | "tap"
  | "tap-primary"
  | "select"
  | "toggle-on"
  | "toggle-off"
  | "nav"
  | "open"
  | "close"
  | "success"
  | "error"
  | "notify"
  | "favorite"
  | "delete"
  | "unlock"
  | "lock"
  | "welcome"
  | "play"
  | "hover"
  | "copy";

export const UI_SOUND_IDS: UiSoundId[] = [
  "tap", "tap-primary", "select", "toggle-on", "toggle-off", "nav", "open", "close",
  "success", "error", "notify", "favorite", "delete", "unlock", "lock", "welcome",
  "play", "hover", "copy",
];

export function isUiSoundId(value: string | undefined | null): value is UiSoundId {
  return !!value && (UI_SOUND_IDS as string[]).includes(value);
}

export interface UiSoundSettings {
  /** Interrupteur général. */
  enabled: boolean;
  /** 0 → 1 (courbe perceptuelle appliquée à la lecture). */
  volume: number;
  /** Tic très discret au survol des boutons et cartes. */
  hover: boolean;
  /** Petite signature sonore à la connexion. */
  welcome: boolean;
}

const STORAGE_KEY = "avm-ui-sounds";
const CHANGED_EVENT = "avm-ui-sounds-changed";
const DEFAULTS: UiSoundSettings = { enabled: true, volume: 0.6, hover: false, welcome: true };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function getUiSoundSettings(): UiSoundSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<UiSoundSettings>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULTS.enabled,
      volume: typeof parsed.volume === "number" ? clamp01(parsed.volume) : DEFAULTS.volume,
      hover: typeof parsed.hover === "boolean" ? parsed.hover : DEFAULTS.hover,
      welcome: typeof parsed.welcome === "boolean" ? parsed.welcome : DEFAULTS.welcome,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setUiSoundSettings(patch: Partial<UiSoundSettings>): UiSoundSettings {
  const next = { ...getUiSoundSettings(), ...patch, volume: clamp01(patch.volume ?? getUiSoundSettings().volume) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // best-effort : le réglage vaut au moins pour cette session
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
  return next;
}

/** S'abonne aux changements de réglages ; retourne la fonction de désabonnement. */
export function subscribeUiSoundSettings(listener: (settings: UiSoundSettings) => void): () => void {
  const handler = () => listener(getUiSoundSettings());
  window.addEventListener(CHANGED_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(CHANGED_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

// ------------------------------------------------------------------ moteur Web Audio
let context: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let ducked = false;
const lastPlayed = new Map<UiSoundId, number>();

/** Intervalle minimal entre deux lectures du même son (évite les rafales). */
const MIN_GAP_MS: Partial<Record<UiSoundId, number>> = {
  tap: 28, select: 28, hover: 75, nav: 85, copy: 120, open: 150, close: 150, error: 450,
};
const DEFAULT_GAP_MS = 40;

const PURE_PITCH_SOUNDS = new Set<UiSoundId>(["welcome", "unlock", "success", "favorite", "notify"]);

/** Courbe perceptuelle : le curseur 0→100 % suit mieux l'oreille qu'un gain linéaire. */
function masterGain(settings: UiSoundSettings): number {
  if (!settings.enabled) return 0;
  return Math.pow(clamp01(settings.volume), 1.6) * (ducked ? 0.55 : 1);
}

function applyMasterGain() {
  if (master) master.gain.value = masterGain(getUiSoundSettings());
}

function ensureContext(): AudioContext | null {
  if (context) return context;
  const Ctor: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    context = new Ctor({ latencyHint: "interactive" });
  } catch {
    return null;
  }
  master = context.createGain();
  // Limiteur doux en sortie pour garantir l'absence d'écrêtage lors d'actions rapides.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 10;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.08;
  master.connect(limiter);
  limiter.connect(context.destination);

  applyMasterGain();
  window.addEventListener("avm-ui-sounds-changed", applyMasterGain);
  window.addEventListener("storage", applyMasterGain);
  return context;
}

function ensureNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.25));
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buf;
  return buf;
}

interface ToneOpts {
  type?: OscillatorType;
  freqStart: number;
  freqEnd?: number;
  duration: number;
  gain: number;
  attack?: number;
  cutoff?: number;
}

function playTone(ctx: AudioContext, dest: AudioNode, at: number, opts: ToneOpts): void {
  const dur = Math.max(0.008, opts.duration);
  const attack = Math.min(dur * 0.45, Math.max(0.0015, opts.attack ?? 0.002));
  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = opts.type ?? "sine";
  osc.frequency.setValueAtTime(Math.max(20, opts.freqStart), at);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), at + dur);
  }

  env.gain.setValueAtTime(0.0001, at);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, opts.gain), at + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, at + dur);

  if (opts.cutoff) {
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(opts.cutoff, at);
    osc.connect(lp);
    lp.connect(env);
  } else {
    osc.connect(env);
  }

  env.connect(dest);
  osc.start(at);
  osc.stop(at + dur + 0.015);
}

interface NoiseOpts {
  filter?: BiquadFilterType;
  freqStart: number;
  freqEnd?: number;
  q?: number;
  duration: number;
  gain: number;
  attack?: number;
}

function playNoise(ctx: AudioContext, dest: AudioNode, at: number, opts: NoiseOpts): void {
  const dur = Math.max(0.005, opts.duration);
  const attack = Math.min(dur * 0.4, Math.max(0.001, opts.attack ?? 0.0015));
  const src = ctx.createBufferSource();
  src.buffer = ensureNoiseBuffer(ctx);

  const flt = ctx.createBiquadFilter();
  flt.type = opts.filter ?? "bandpass";
  flt.Q.value = opts.q ?? 1.8;
  flt.frequency.setValueAtTime(Math.max(40, opts.freqStart), at);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    flt.frequency.exponentialRampToValueAtTime(Math.max(40, opts.freqEnd), at + dur);
  }

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, at);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, opts.gain), at + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, at + dur);

  src.connect(flt);
  flt.connect(env);
  env.connect(dest);
  src.start(at, Math.random() * 0.05, dur + 0.01);
  src.stop(at + dur + 0.015);
}

// ------------------------------------------------------------------ recettes sonores modernes
type SynthRecipe = (ctx: AudioContext, dest: AudioNode, t: number, detune: number) => void;

const RECIPES: Record<UiSoundId, SynthRecipe> = {
  hover(ctx, dest, t, d) {
    // Souffle soyeux ultra-court (imperceptible en rafale, tactile sur carte)
    playNoise(ctx, dest, t, { filter: "highpass", freqStart: 3800 * d, q: 1.4, duration: 0.011, gain: 0.045, attack: 0.001 });
    playTone(ctx, dest, t, { type: "sine", freqStart: 1750 * d, freqEnd: 1250 * d, duration: 0.014, gain: 0.035, attack: 0.0015 });
  },

  tap(ctx, dest, t, d) {
    // Clic tactile moderne façon interrupteur feutré / verre
    playTone(ctx, dest, t, { type: "sine", freqStart: 330 * d, freqEnd: 105 * d, duration: 0.024, gain: 0.24, attack: 0.0012 });
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 2500 * d, q: 1.9, duration: 0.008, gain: 0.09, attack: 0.001 });
  },

  "tap-primary"(ctx, dest, t, d) {
    // Impact plus ample avec léger éclat cristallin
    playTone(ctx, dest, t, { type: "sine", freqStart: 245 * d, freqEnd: 78 * d, duration: 0.036, gain: 0.30, attack: 0.0015 });
    playTone(ctx, dest, t + 0.003, { type: "triangle", freqStart: 740 * d, freqEnd: 960 * d, duration: 0.034, gain: 0.08, cutoff: 2600 });
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 2900 * d, q: 1.6, duration: 0.010, gain: 0.09 });
  },

  select(ctx, dest, t, d) {
    // Cran net type puce / onglet
    playTone(ctx, dest, t, { type: "sine", freqStart: 540 * d, freqEnd: 370 * d, duration: 0.030, gain: 0.20, attack: 0.0015 });
    playTone(ctx, dest, t, { type: "sine", freqStart: 1480 * d, freqEnd: 1180 * d, duration: 0.018, gain: 0.06, attack: 0.001 });
  },

  "toggle-on"(ctx, dest, t, d) {
    // Pop organique ascendant
    playTone(ctx, dest, t, { type: "sine", freqStart: 410 * d, freqEnd: 880 * d, duration: 0.044, gain: 0.22, attack: 0.002 });
    playTone(ctx, dest, t + 0.012, { type: "triangle", freqStart: 880 * d, freqEnd: 1175 * d, duration: 0.032, gain: 0.07, cutoff: 2800 });
  },

  "toggle-off"(ctx, dest, t, d) {
    // Pop feutré descendant
    playTone(ctx, dest, t, { type: "sine", freqStart: 760 * d, freqEnd: 320 * d, duration: 0.042, gain: 0.20, attack: 0.002, cutoff: 1800 });
  },

  nav(ctx, dest, t, d) {
    // Glissement aérien léger entre les vues
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 850 * d, freqEnd: 2200 * d, q: 2.2, duration: 0.036, gain: 0.08, attack: 0.006 });
    playTone(ctx, dest, t + 0.004, { type: "sine", freqStart: 587 * d, freqEnd: 698 * d, duration: 0.030, gain: 0.11, attack: 0.004 });
  },

  open(ctx, dest, t, d) {
    // Éclosion douce de fenêtre / modale
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 620, freqEnd: 2050, q: 1.9, duration: 0.075, gain: 0.07, attack: 0.012 });
    playTone(ctx, dest, t, { type: "sine", freqStart: 440 * d, freqEnd: 587.33 * d, duration: 0.095, gain: 0.14, attack: 0.008 });
    playTone(ctx, dest, t + 0.022, { type: "sine", freqStart: 659.25 * d, freqEnd: 880 * d, duration: 0.105, gain: 0.11, attack: 0.008 });
  },

  close(ctx, dest, t, d) {
    // Repli discret descendant
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 1800, freqEnd: 520, q: 1.9, duration: 0.068, gain: 0.065, attack: 0.005 });
    playTone(ctx, dest, t, { type: "sine", freqStart: 622 * d, freqEnd: 392 * d, duration: 0.075, gain: 0.13, attack: 0.004, cutoff: 1900 });
  },

  success(ctx, dest, t) {
    // Accord cristallin ascendant (Ré5 → La5 + scintillement Fa#6)
    playTone(ctx, dest, t, { type: "sine", freqStart: 587.33, duration: 0.15, gain: 0.19, attack: 0.004 });
    playTone(ctx, dest, t + 0.055, { type: "sine", freqStart: 880, duration: 0.19, gain: 0.21, attack: 0.004 });
    playTone(ctx, dest, t + 0.055, { type: "triangle", freqStart: 1479.98, duration: 0.17, gain: 0.055, attack: 0.006, cutoff: 2800 });
  },

  error(ctx, dest, t, d) {
    // Double pulsation grave adoucie (jamais stridente)
    playTone(ctx, dest, t, { type: "triangle", freqStart: 215 * d, freqEnd: 148 * d, duration: 0.065, gain: 0.22, attack: 0.003, cutoff: 820 });
    playTone(ctx, dest, t + 0.082, { type: "triangle", freqStart: 178 * d, freqEnd: 116 * d, duration: 0.090, gain: 0.20, attack: 0.003, cutoff: 720 });
  },

  notify(ctx, dest, t) {
    // Double goutte de verre limpide
    playTone(ctx, dest, t, { type: "sine", freqStart: 880, duration: 0.12, gain: 0.17, attack: 0.003 });
    playTone(ctx, dest, t + 0.068, { type: "sine", freqStart: 1174.66, duration: 0.15, gain: 0.18, attack: 0.003 });
  },

  favorite(ctx, dest, t) {
    // Éclat vif à trois notes montantes
    playTone(ctx, dest, t, { type: "sine", freqStart: 659.25, duration: 0.075, gain: 0.16, attack: 0.002 });
    playTone(ctx, dest, t + 0.038, { type: "sine", freqStart: 880, duration: 0.085, gain: 0.17, attack: 0.002 });
    playTone(ctx, dest, t + 0.076, { type: "sine", freqStart: 1318.51, duration: 0.13, gain: 0.15, attack: 0.003 });
  },

  delete(ctx, dest, t, d) {
    // Effacement doux vers le grave
    playTone(ctx, dest, t, { type: "sine", freqStart: 230 * d, freqEnd: 74 * d, duration: 0.070, gain: 0.22, attack: 0.002 });
    playNoise(ctx, dest, t + 0.004, { filter: "bandpass", freqStart: 1450 * d, freqEnd: 380 * d, q: 1.5, duration: 0.055, gain: 0.085 });
  },

  copy(ctx, dest, t, d) {
    // Double clic rapide de confirmation presse-papiers
    playTone(ctx, dest, t, { type: "sine", freqStart: 1080 * d, freqEnd: 780 * d, duration: 0.022, gain: 0.15, attack: 0.0015 });
    playTone(ctx, dest, t + 0.038, { type: "sine", freqStart: 1480 * d, freqEnd: 1120 * d, duration: 0.028, gain: 0.17, attack: 0.0015 });
  },

  lock(ctx, dest, t, d) {
    // Loquet mécanique + verrouillage lourd du coffre
    playTone(ctx, dest, t, { type: "triangle", freqStart: 920 * d, freqEnd: 410 * d, duration: 0.024, gain: 0.14, attack: 0.0015, cutoff: 2400 });
    playTone(ctx, dest, t + 0.032, { type: "sine", freqStart: 188 * d, freqEnd: 62 * d, duration: 0.075, gain: 0.27, attack: 0.002 });
    playNoise(ctx, dest, t + 0.032, { filter: "lowpass", freqStart: 1200, q: 1, duration: 0.018, gain: 0.08 });
  },

  unlock(ctx, dest, t) {
    // Déclic puis ouverture harmonique chaleureuse du coffre
    playTone(ctx, dest, t, { type: "sine", freqStart: 620, freqEnd: 440, duration: 0.022, gain: 0.14, attack: 0.0015 });
    playTone(ctx, dest, t + 0.036, { type: "sine", freqStart: 587.33, duration: 0.14, gain: 0.17, attack: 0.004 });
    playTone(ctx, dest, t + 0.076, { type: "sine", freqStart: 880, duration: 0.16, gain: 0.18, attack: 0.004 });
    playTone(ctx, dest, t + 0.116, { type: "sine", freqStart: 1479.98, duration: 0.15, gain: 0.11, attack: 0.005 });
  },

  play(ctx, dest, t, d) {
    // Ouverture douce de projection cinéma (quinte veloutée)
    playNoise(ctx, dest, t, { filter: "bandpass", freqStart: 420, freqEnd: 1100, q: 1.6, duration: 0.055, gain: 0.05, attack: 0.012 });
    playTone(ctx, dest, t, { type: "sine", freqStart: 293.66 * d, duration: 0.105, gain: 0.18, attack: 0.006 });
    playTone(ctx, dest, t + 0.018, { type: "sine", freqStart: 440 * d, duration: 0.105, gain: 0.13, attack: 0.008 });
  },

  welcome(ctx, dest, t) {
    // Signature sonore AetherVault : arpège velouté en Dsus2/add9
    const notes: [number, number, number, number][] = [
      [293.66, 0.0, 0.34, 0.15],
      [440.0, 0.055, 0.32, 0.14],
      [659.25, 0.11, 0.34, 0.13],
      [739.99, 0.165, 0.32, 0.11],
      [880.0, 0.22, 0.36, 0.14],
    ];
    for (const [freq, offset, dur, gain] of notes) {
      playTone(ctx, dest, t + offset, { type: "sine", freqStart: freq, duration: dur, gain, attack: 0.014 });
    }
    playTone(ctx, dest, t, { type: "triangle", freqStart: 146.83, duration: 0.38, gain: 0.08, attack: 0.02, cutoff: 700 });
  },
};

function renderCue(ctx: AudioContext, id: UiSoundId, volumeScale: number): void {
  if (!master) return;
  const cueGain = ctx.createGain();
  cueGain.gain.value = clamp01(volumeScale);
  cueGain.connect(master);
  const detune = PURE_PITCH_SOUNDS.has(id) ? 1 : 1 + (Math.random() - 0.5) * 0.03;
  RECIPES[id](ctx, cueGain, ctx.currentTime + 0.004, detune);
}

/**
 * « Arme » le moteur : à appeler au premier geste de l'utilisateur (les
 * navigateurs interdisent de démarrer l'audio avant).
 */
export function armUiSounds(): void {
  const ctx = ensureContext();
  if (!ctx) return;
  ensureNoiseBuffer(ctx);
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
}

/** Baisse le volume des sons d'interface (ex. pendant la lecture d'une vidéo). */
export function setUiSoundsDucked(value: boolean): void {
  ducked = value;
  applyMasterGain();
}

export function playUiSound(id: UiSoundId, options: { volume?: number } = {}): void {
  const settings = getUiSoundSettings();
  if (!settings.enabled || settings.volume <= 0) return;
  if (id === "hover" && !settings.hover) return;
  if (id === "welcome" && !settings.welcome) return;

  const now = performance.now();
  const gap = MIN_GAP_MS[id] ?? DEFAULT_GAP_MS;
  if (now - (lastPlayed.get(id) ?? -Infinity) < gap) return;
  lastPlayed.set(id, now);

  const ctx = ensureContext();
  if (!ctx || !master) return;

  const vol = options.volume ?? 1;
  if (ctx.state === "running") {
    renderCue(ctx, id, vol);
    return;
  }

  const asked = performance.now();
  const maxLate = PURE_PITCH_SOUNDS.has(id) ? 1500 : 280;
  void ctx
    .resume()
    .then(() => {
      if (ctx.state === "running" && performance.now() - asked < maxLate) {
        renderCue(ctx, id, vol);
      }
    })
    .catch(() => {});
}

/**
 * À appeler UNE fois au démarrage de l'application : arme le moteur au tout
 * premier geste, y compris sur l'écran de connexion (avant que l'AppShell, qui
 * porte les écouteurs de sons, soit monté) — la signature de connexion en a besoin.
 */
export function installUiSoundArming(): void {
  const arm = () => {
    armUiSounds();
    window.removeEventListener("pointerdown", arm, true);
    window.removeEventListener("keydown", arm, true);
  };
  window.addEventListener("pointerdown", arm, true);
  window.addEventListener("keydown", arm, true);
}
