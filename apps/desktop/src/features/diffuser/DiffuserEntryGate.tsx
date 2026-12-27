import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, Monitor, Smartphone, Sparkles, Tv, Zap } from "lucide-react";
import { useI18n } from "../../i18n";
import { applyPersistedTheme } from "../../theme/persistedCustomTheme";
import {
  applyTransparentColors,
  currentTransparentColors,
} from "../../theme/transparentColors";

export type DiffuserDeviceLayout = "tv" | "phone";
export type DiffuserDisplayMode = "clone" | "moderate" | "eco";

const LAYOUT_KEY = "avm-diffuser-device-layout";
const MODE_KEY = "avm-diffuser-display-mode";
const ENTERED_KEY = "avm-diffuser-entered";
const LAYOUT_CHANGED_EVENT = "avm-diffuser-layout-changed";
const MODE_CHANGED_EVENT = "avm-diffuser-mode-changed";
const OPEN_GATE_EVENT = "avm-diffuser-open-gate";

interface DiffuserGlobalBridge {
  getDeviceLayout?: () => DiffuserDeviceLayout;
  setDeviceLayout?: (layout: DiffuserDeviceLayout) => void;
  getDisplayMode?: () => DiffuserDisplayMode;
  setDisplayMode?: (mode: DiffuserDisplayMode) => void;
}

function getBridge(): DiffuserGlobalBridge | undefined {
  return (window as unknown as { __DIFFUSER__?: DiffuserGlobalBridge }).__DIFFUSER__;
}

function isDiffuserClient(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1"
  );
}

function isLikelyMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return window.innerWidth <= 900 || /android|iphone|ipad|ipod|mobile/i.test(ua);
}

function isValidLayout(raw: unknown): raw is DiffuserDeviceLayout {
  return raw === "tv" || raw === "phone";
}

function isValidMode(raw: unknown): raw is DiffuserDisplayMode {
  return raw === "clone" || raw === "moderate" || raw === "eco";
}

function migrateLegacyPhoneMode(): void {
  try {
    if (window.localStorage.getItem(MODE_KEY) === "phone") {
      window.localStorage.setItem(LAYOUT_KEY, "phone");
      window.localStorage.setItem(MODE_KEY, "clone");
    }
  } catch {
    /* ignore */
  }
}

function readStoredLayout(): DiffuserDeviceLayout {
  migrateLegacyPhoneMode();
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (isValidLayout(raw)) return raw;
  } catch {
    /* ignore */
  }
  const fromBridge = getBridge()?.getDeviceLayout?.();
  if (isValidLayout(fromBridge)) {
    return fromBridge;
  }
  return isLikelyMobileDevice() ? "phone" : "tv";
}

function readStoredMode(): DiffuserDisplayMode {
  migrateLegacyPhoneMode();
  try {
    const raw = window.localStorage.getItem(MODE_KEY);
    if (isValidMode(raw)) return raw;
  } catch {
    /* ignore */
  }
  const fromBridge = getBridge()?.getDisplayMode?.();
  if (isValidMode(fromBridge)) {
    return fromBridge;
  }
  return "clone";
}

export function getDiffuserDeviceLayout(): DiffuserDeviceLayout {
  return readStoredLayout();
}

export function getDiffuserDisplayMode(): DiffuserDisplayMode {
  return readStoredMode();
}

export function reopenDiffuserModeGate(): void {
  try {
    window.sessionStorage.removeItem(ENTERED_KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(OPEN_GATE_EVENT));
}

export function useDiffuserDeviceLayout(): DiffuserDeviceLayout {
  const [layout, setLayout] = useState<DiffuserDeviceLayout>(() => readStoredLayout());

  useEffect(() => {
    const sync = () => setLayout(readStoredLayout());
    window.addEventListener(LAYOUT_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(LAYOUT_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return layout;
}

export function useDiffuserDisplayMode(): DiffuserDisplayMode {
  const [mode, setMode] = useState<DiffuserDisplayMode>(() => readStoredMode());

  useEffect(() => {
    const sync = () => setMode(readStoredMode());
    window.addEventListener(MODE_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(MODE_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return mode;
}

function applyAndEnter(layout: DiffuserDeviceLayout, mode: DiffuserDisplayMode): void {
  try {
    window.localStorage.setItem(LAYOUT_KEY, layout);
    window.localStorage.setItem(MODE_KEY, mode);
    document.documentElement.setAttribute("data-diffuser-layout", layout);
    document.documentElement.setAttribute("data-diffuser-mode", mode);
  } catch {
    /* ignore */
  }
  getBridge()?.setDeviceLayout?.(layout);
  getBridge()?.setDisplayMode?.(mode);
  if (mode === "eco") {
    const { colors } = currentTransparentColors();
    applyTransparentColors({ ...colors, panelsOpacity: 1 });
  } else {
    applyPersistedTheme();
  }
  window.dispatchEvent(new Event("avm-home-backdrop-changed"));
  window.dispatchEvent(new Event("avm-theme-changed"));
  window.dispatchEvent(new Event(LAYOUT_CHANGED_EVENT));
  window.dispatchEvent(new Event(MODE_CHANGED_EVENT));
  try {
    window.sessionStorage.setItem(ENTERED_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function DiffuserEntryGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const isDiffuser = isDiffuserClient();
  const [entered, setEntered] = useState<boolean>(() => {
    if (!isDiffuser) return true;
    try {
      return window.sessionStorage.getItem(ENTERED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [selectedLayout, setSelectedLayout] = useState<DiffuserDeviceLayout>(() =>
    readStoredLayout()
  );
  const [selectedMode, setSelectedMode] = useState<DiffuserDisplayMode>(() =>
    readStoredMode()
  );

  useEffect(() => {
    if (!isDiffuser) return;
    document.documentElement.setAttribute("data-diffuser-layout", readStoredLayout());
    document.documentElement.setAttribute("data-diffuser-mode", readStoredMode());
    const onReopen = () => {
      setSelectedLayout(readStoredLayout());
      setSelectedMode(readStoredMode());
      setEntered(false);
    };
    window.addEventListener(OPEN_GATE_EVENT, onReopen);
    return () => window.removeEventListener(OPEN_GATE_EVENT, onReopen);
  }, [isDiffuser]);

  const handleEnter = useCallback(() => {
    applyAndEnter(selectedLayout, selectedMode);
    setEntered(true);
  }, [selectedLayout, selectedMode]);

  useEffect(() => {
    if (!isDiffuser || entered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleEnter();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDiffuser, entered, handleEnter]);

  if (!isDiffuser || entered) {
    return <>{children}</>;
  }

  const layoutOptions: Array<{
    id: DiffuserDeviceLayout;
    title: string;
    desc: string;
    icon: ReactNode;
    accent: string;
  }> = [
    {
      id: "tv",
      title: t("diffuser.modeTvTitle"),
      desc: t("diffuser.modeTvDesc"),
      icon: <Tv size={24} />,
      accent: "#00c2ff",
    },
    {
      id: "phone",
      title: t("diffuser.modePhoneTitle"),
      desc: t("diffuser.modePhoneDesc"),
      icon: <Smartphone size={24} />,
      accent: "#ec4899",
    },
  ];

  const modeOptions: Array<{
    id: DiffuserDisplayMode;
    title: string;
    desc: string;
    icon: ReactNode;
    accent: string;
  }> = [
    {
      id: "clone",
      title: t("diffuser.modeCloneTitle"),
      desc: t("diffuser.modeCloneDesc"),
      icon: <Monitor size={22} />,
      accent: "#7c5cff",
    },
    {
      id: "moderate",
      title: t("diffuser.modeModerateTitle"),
      desc: t("diffuser.modeModerateDesc"),
      icon: <Sparkles size={22} />,
      accent: "#00c2ff",
    },
    {
      id: "eco",
      title: t("diffuser.modeEcoTitle"),
      desc: t("diffuser.modeEcoDesc"),
      icon: <Zap size={22} />,
      accent: "#22c55e",
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="diffuser-entry-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 4000,
        display: "grid",
        placeItems: "center",
        padding: "24px",
        background:
          "radial-gradient(1200px 700px at 50% -10%, #1a1d33 0%, #07080d 62%)",
        color: "#eef0f7",
        overflowY: "auto",
      }}
    >
      <div
        style={{
          width: "min(96vw, 880px)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "20px",
          textAlign: "center",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <span
            style={{
              fontSize: "0.78rem",
              fontWeight: 700,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: "#a78bfa",
            }}
          >
            AetherVault Media · Diffuser
          </span>
          <h1
            id="diffuser-entry-title"
            style={{
              margin: 0,
              fontSize: "clamp(1.45rem, 3vw, 2rem)",
              fontWeight: 800,
              letterSpacing: "-0.02em",
            }}
          >
            {t("diffuser.entryTitle")}
          </h1>
          <p
            style={{
              margin: 0,
              maxWidth: "560px",
              fontSize: "0.95rem",
              color: "#9aa0b4",
              lineHeight: 1.5,
            }}
          >
            {t("diffuser.entrySubtitle")}
          </p>
        </div>

        {/* Section 1 : Appareil / Disposition */}
        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div
            style={{
              fontSize: "0.78rem",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#9aa0b4",
              textAlign: "left",
            }}
          >
            {t("diffuser.layoutSectionTitle")}
          </div>
          <div
            style={{
              width: "100%",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "12px",
            }}
          >
            {layoutOptions.map((opt) => {
              const active = selectedLayout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedLayout(opt.id)}
                  style={{
                    position: "relative",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: "10px",
                    padding: "16px 18px",
                    borderRadius: "16px",
                    border: active
                      ? `2px solid ${opt.accent}`
                      : "2px solid rgba(255,255,255,0.08)",
                    background: active
                      ? "rgba(255,255,255,0.09)"
                      : "rgba(18,20,29,0.92)",
                    color: "#eef0f7",
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <div
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span
                      style={{
                        width: 42,
                        height: 42,
                        borderRadius: "12px",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: `${opt.accent}24`,
                        color: opt.accent,
                      }}
                    >
                      {opt.icon}
                    </span>
                    {active && (
                      <span
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: "999px",
                          background: opt.accent,
                          color: "#fff",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Check size={14} />
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "1.05rem", fontWeight: 700 }}>{opt.title}</div>
                  <div style={{ fontSize: "0.85rem", color: "#9aa0b4", lineHeight: 1.45 }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Section 2 : Apparence & économie de données */}
        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div
            style={{
              fontSize: "0.78rem",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#9aa0b4",
              textAlign: "left",
            }}
          >
            {t("diffuser.appearanceSectionTitle")}
          </div>
          <div
            style={{
              width: "100%",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "12px",
            }}
          >
            {modeOptions.map((opt) => {
              const active = selectedMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedMode(opt.id)}
                  style={{
                    position: "relative",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: "10px",
                    padding: "16px 18px",
                    borderRadius: "16px",
                    border: active
                      ? `2px solid ${opt.accent}`
                      : "2px solid rgba(255,255,255,0.08)",
                    background: active
                      ? "rgba(255,255,255,0.08)"
                      : "rgba(18,20,29,0.92)",
                    color: "#eef0f7",
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <div
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: "12px",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: `${opt.accent}24`,
                        color: opt.accent,
                      }}
                    >
                      {opt.icon}
                    </span>
                    {active && (
                      <span
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: "999px",
                          background: opt.accent,
                          color: "#fff",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Check size={14} />
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "1.02rem", fontWeight: 700 }}>{opt.title}</div>
                  <div style={{ fontSize: "0.84rem", color: "#9aa0b4", lineHeight: 1.45 }}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={handleEnter}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "10px",
            padding: "13px 28px",
            borderRadius: "12px",
            border: "none",
            background: "linear-gradient(135deg, #7c5cff, #00c2ff)",
            color: "#fff",
            fontSize: "1rem",
            fontWeight: 700,
            fontFamily: "inherit",
            cursor: "pointer",
            boxShadow: "0 10px 30px rgba(124, 92, 255, 0.35)",
          }}
        >
          {t("diffuser.entryEnterBtn")}
          <ArrowRight size={18} />
        </button>

        <p style={{ margin: 0, fontSize: "0.82rem", color: "#64748b" }}>
          {t("diffuser.entryHint")}
        </p>
      </div>
    </div>
  );
}
