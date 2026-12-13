import type { DeepString } from "../../types";
import type { settingsFullFr } from "../fr/settingsFull";

export const settingsFullEn = {
  kicker: "Configuration",
  profileAvatar: {
    title: "Profile picture",
    description: "Customize the active account's avatar (login screen and top bar).",
    alt: "Current avatar",
    choose: "Choose image",
    remove: "Remove",
    saveErr: "Unable to save.",
    deleteErr: "Unable to remove.",
  },
  quickAccess: {
    title: "Quick access",
    label: "Sign in with one click, without password",
    description:
      "When enabled, clicking a profile on the login screen opens the session directly without asking for a password. The Private Vault is never affected: it always requires its own passphrase, regardless of this setting.",
    saveErr: "Unable to save this setting.",
  },
  homeBackdrop: {
    title: "Home page backdrop",
    description: "Custom image in the background of Home, dimmed to keep cards readable.",
    builtinsAria: "Built-in backdrops",
    defaultLabel: "Default",
    alt: "Current backdrop",
    choose: "Choose image",
    remove: "Remove",
    saveErr: "Unable to save.",
    deleteErr: "Unable to remove.",
    changeErr: "Unable to switch.",
  },
  animatedBackdrop: {
    title: "Animated backdrop",
    description:
      "Replaces the image backdrop with a looping video across the entire app (not just Home). Pick a built-in backdrop below, or add your own videos in your personal library — a selected library video takes priority over everything else.",
    builtinsAria: "Built-in animated backdrops",
    remove: "Remove",
    enableLabel: "Use animated backdrop (replaces image backdrop everywhere while enabled)",
    customPriority:
      "A video from your personal library is selected: it takes priority over built-in backdrops and the legacy personal video.",
    legacyNote: "Legacy personal video (from before the backdrop library).",
    deleteErr: "Unable to remove.",
    saveErr: "Unable to save this setting.",
    changeErr: "Unable to switch.",
    libTitle: "Personal library",
    libDesc:
      "Add your own background videos: hover a thumbnail to preview, click to activate — it takes priority over built-in backdrops.",
    libFilterName: "Video",
    libAddBtn: "Add videos…",
    libResetBtn: "Restore default backdrops",
    libEmpty: "No personal videos yet.",
    libActive: "Active backdrop",
  },
  skip: {
    title: "Playback — intro & credits",
    label: "Automatically skip intros and end credits",
    description:
      "When enabled, detected or manually marked \"intro\" and \"outro\" segments are automatically skipped during playback.",
  },
  autoScan: {
    title: "Libraries — auto scan",
    label: "Automatically scan new files (Movies, Series, Anime, Documentaries)",
    description:
      "When a video file appears in a library folder, the app waits for copying to finish, then runs a full scan: title matching, poster and info, episode thumbnails. At startup, a catch-up scan covers files added while the app was closed. On a network drive, new files are not always reported: the \"Scan\" button remains available.",
  },
  prefetch: {
    title: "Playback — prefetching",
    videoLabel: "Prefetch next video (Movies, Series, AetherFy Video)",
    musicLabel: "Prefetch next track (AetherFy Music)",
    description:
      "During playback, the next item in the queue is prepared in the background to start immediately when the current one ends. For online streams, the playback URL is resolved ahead of time; for local files, the beginning is pre-read into OS cache. Inactive in shuffle mode.",
  },
  security: {
    title: "Security",
    vaultTitle: "Security — Private vault",
    permissionNotice: "Reserved for a profile with global settings management permission.",
    loadErr: "Unable to load.",
    loading: "Loading…",
    notInitialized: "The private vault is not configured yet.",
    configureVault: "Configure vault",
    minLengthErr: "The secret must contain at least 4 characters.",
    mismatchErr: "Both fields do not match.",
    changeErr: "Error while updating.",
    description: "Change the secret (PIN or password) for the private vault. The vault must be unlocked.",
    lockedNotice: "The vault is locked. Unlock it first to change the secret.",
    pin: "PIN",
    password: "Password",
    newPin: "New PIN",
    newPassword: "New password",
    confirm: "Confirm",
    confirmPlaceholder: "Type it again",
    updated: "Vault secret updated.",
    saving: "Saving…",
    submit: "Update secret",
  },
  audio: {
    title: "Audio",
    off: "Off",
    light: "Light",
    medium: "Medium",
    strong: "Strong",
    spatialOffHint: "Original stereo.",
    spatialLightHint: "Softens left/right separation (crossfeed): very natural, no coloration.",
    spatialMediumHint: "Widens the stage slightly, then blends channels naturally.",
    spatialStrongHint: "Wide soundstage, strongest effect — try it on your tracks.",
    cinemaOffHint: "Original sound.",
    cinemaLightHint: "Slightly deeper bass and subtle room reverb.",
    cinemaMediumHint: "Pronounced bass, clear vocals, and noticeable room reverb.",
    cinemaStrongHint: "Large theater: powerful bass and strong reverberation.",
    spatialLegend: "Audio spatialization (headphone virtualization)",
    cinemaLegend: "Cinema ambiance (room acoustics)",
    spatialDescPart: "{level} spatialization",
    cinemaDescPart: "{level} cinema ambiance",
    compareBtn: "Compare (A/B)",
    stopCompareBtn: "Stop comparison",
    phaseA: "A — bypass",
    phaseB: "B — {desc}",
    playToCompare: "Start playback to compare.",
    description:
      "Applies to all playback (files, AetherFy, TV); immediate effect on current media. Comparison alternates every {secs}s between bypass and your settings; a slight volume step on switch is normal. Cinema ambiance simulates a theater (bass, voices, reverb): tune by ear, \"Light\" is the safest starting point.",
    saveErr: "Unable to save this setting.",
  },
  experimental: {
    title: "Experimental player",
    description: "Opens a second playback window (native mpv engine) for internal testing.",
    button: "Open experimental player",
  },
  tmdb: {
    title: "Online metadata (TMDB)",
    description:
      "Automatically enriches titles (synopsis, genres, cast, posters) via TMDB, like Jellyfin. Your key stays on this machine.",
    apiKeyLabel: "TMDB API key (v3)",
    apiKeyPlaceholder: "Paste your API key",
    languageLabel: "Metadata language",
    autoEnrichLabel: "Enrich automatically after each scan",
    saved: "TMDB settings saved.",
    saveErr: "Unable to save.",
    saving: "Saving…",
    save: "Save",
  },
  theme: {
    title: "Theme colors",
    description:
      "Customize each color of the active theme and save it as your personal custom theme.",
    defaultLabel: "Default",
    exportBtn: "Export",
    importBtn: "Import",
    applyErr: "Unable to apply.",
    importedPreset: "imported",
  },
  typography: {
    title: "Typography",
    description:
      "Customize the fonts used across the application. Changes apply immediately and are saved.",
    displayLabel: "Titles & hero",
    displayHint: "Large page titles, detail headers, hero",
    uiLabel: "Interface",
    uiHint: "Buttons, badges, tabs, navigation",
    bodyLabel: "Body text",
    bodyHint: "Descriptions, synopses, lists",
    monoLabel: "Technical",
    monoHint: "Timecodes, durations, resolutions",
    systemDefault: "System (default)",
  },
  hidePrivate: {
    title: "Visibility — Private category",
    label: "Hide the Private category from the Home page",
    description:
      "The Private category remains accessible from the sidebar; this option only removes its tile from Home.",
  },
  categoryBackdrop: {
    title: "Category page backdrops",
    label: "Hide backdrop generated from category banners",
    description:
      "When enabled, Movies, Series, Anime, and Documentaries pages no longer display the background generated from their banner or first thumbnail: only the global app backdrop remains visible.",
  },
  uiSounds: {
    title: "Interface sounds",
    description:
      "Subtle, gentle sounds accompany your actions: clicks, switches, navigation, windows opening, confirmations. They are automatically ducked during playback.",
    enableLabel: "Enable interface sounds",
    volume: "Volume",
    volumeAria: "Interface sounds volume",
    welcomeLabel: "Audio chime on sign-in",
    hoverLabel: "Very subtle tick when hovering buttons and posters",
    testGroupAria: "Preview sounds",
    sounds: {
      tapPrimary: "Click",
      toggleOn: "Switch",
      nav: "Navigation",
      open: "Open",
      success: "Success",
      error: "Error",
      notify: "Notification",
      favorite: "Favorite",
      unlock: "Unlock",
      welcome: "Welcome",
    },
  },
  heroTrailer: {
    title: "Home hero trailers",
    description:
      "Replaces the featured title banner on Home with its trailer, looped and muted — a button lets you unmute it. If no trailer is found, the regular banner stays visible. Requires Internet access: the video is streamed from YouTube.",
    enableLabel: "Show trailer instead of banner",
  },
  transparentTheme: {
    title: "Transparent theme — interface colors",
    inactiveNote: "These settings apply to the Transparent theme. The current theme is \"{preset}\".",
    useBtn: "Use Transparent theme",
    description:
      "Pick a preset ambiance or tune each color: the interface updates live. Opacity controls how much of the backdrop shows through panels.",
    palettesAria: "Ambiances",
    accentLabel: "Accent",
    accentAria: "Accent color",
    swatchesAria: "Suggested accents",
    accentSwatchAria: "Accent {hex}",
    backgroundLabel: "App background",
    panelsLabel: "Panels and cards",
    sidebarLabel: "Sidebar",
    textLabel: "Text",
    colorAria: "Color: {label}",
    opacityAria: "Opacity: {label}",
    lowContrastWarn:
      "Text and panel colors are very close: readability may suffer. Lighten the text or darken the panels.",
    resetBtn: "Restore original colors",
  },
  renderQuality: {
    title: "Render quality (local playback)",
    description:
      "Video rendering is software-based (libmpv → canvas). Choose the quality vs. smoothness balance for the player.",
    fluidTitle: "720p upscaled — lightweight",
    fluidDesc:
      "Internal render ≈720p then GPU upscaled to screen: lower CPU usage, useful on modest hardware or for 4K.",
    nativeTitle: "1080p native — maximum quality",
    nativeDesc:
      "Internal render at 1080p: sharpest picture, stable playback. If the machine cannot keep up, the app automatically lowers the render resolution.",
  },
  accountSecurity: {
    title: "My account — protection",
    description:
      "Protect access to your account with a password or PIN code (4 to 8 digits). A recovery code is provided to regain access if forgotten. The Private Vault uses its own separate secret.",
  },
  nav: {
    searchPlaceholder: "Filter a setting…",
    clearSearch: "Clear filter",
    noSearchMatch: "No settings match this search.",
    categories: {
      general: {
        title: "General & Profile",
        desc: "Language, avatar, quick sign-in, and home visibility.",
      },
      appearance: {
        title: "Appearance & Themes",
        desc: "Colors, transparency, typography, animated backdrops, and trailers.",
      },
      playback: {
        title: "Playback & Audio",
        desc: "Render quality, prefetching, spatial audio, and UI sounds.",
      },
      libraries: {
        title: "Libraries & Metadata",
        desc: "Automatic folder scanning and TMDB metadata.",
      },
      network: {
        title: "Cast & Remote",
        desc: "TV casting (Diffuser), mobile remote, ffmpeg, and IP address protection.",
      },
      security: {
        title: "Security & System",
        desc: "Account protection, private vault, updates, and diagnostics.",
      },
    },
  },
} as const satisfies DeepString<typeof settingsFullFr>;
