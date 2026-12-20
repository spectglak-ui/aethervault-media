import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, Monitor, Sparkles, Zap } from "lucide-react";
import { useI18n } from "../../i18n";
import { applyPersistedTheme } from "../../theme/persistedCustomTheme";
import {
  applyTransparentColors,
  currentTransparentColors,
} from "../../theme/transparentColors";

export type DiffuserDisplayMode = "clone" | "moderate" | "eco";

const MODE_KEY = "avm-diffuser-display-mode";
const ENTERED_KEY = "avm-diffuser-entered";

interface DiffuserGlobalBridge {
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

function readStoredMode(): DiffuserDisplayMode {
  const fromBridge = getBridge()?.getDisplayMode?.();
  if (fromBridge === "clone" || fromBridge === "moderate" || fromBridge === "eco") {
    return fromBridge;
  }
  try {
    const raw = window.localStorage.getItem(MODE_KEY);
    if (raw === "clone" || raw === "moderate" || raw === "eco") return raw;
  } catch {
    /* ignore */
  }
  return "clone";
}

function applyModeAndEnter(mode: DiffuserDisplayMode): void {
  getBridge()?.setDisplayMode?.(mode);
  if (mode === "eco") {
    const { colors } = currentTransparentColors();
    applyTransparentColors({ ...colors, panelsOpacity: 1 });
  } else {
    applyPersistedTheme();
  }
  window.dispatchEvent(new Event("avm-home-backdrop-changed"));
  window.dispatchEvent(new Event("avm-theme-changed"));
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
  const [selected, setSelected] = useState<DiffuserDisplayMode>(() => readStoredMode());

  const handleEnter = useCallback(
    (modeToUse: DiffuserDisplayMode) => {
      applyModeAndEnter(modeToUse);
      setEntered(true);
    },
    []
  );

  useEffect(() => {
    if (!isDiffuser || entered) return;
    const order: DiffuserDisplayMode[] = ["clone", "moderate", "eco"];
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((prev) => {
          const next = order[(order.indexOf(prev) + 1) % order.length];
          return next;
        });
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((prev) => {
          const next = order[(order.indexOf(prev) - 1 + order.length) % order.length];
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        handleEnter(selected);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDiffuser, entered, selected, handleEnter]);

  if (!isDiffuser || entered) {
    return <>{children}</>;
  }

  const options: Array<{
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
      icon: <Monitor size={24} />,
      accent: "#7c5cff",
    },
    {
      id: "moderate",
      title: t("diffuser.modeModerateTitle"),
      desc: t("diffuser.modeModerateDesc"),
      icon: <Sparkles size={24} />,
      accent: "#00c2ff",
    },
    {
      id: "eco",
      title: t("diffuser.modeEcoTitle"),
      desc: t("diffuser.modeEcoDesc"),
      icon: <Zap size={24} />,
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
          width: "min(96vw, 860px)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "24px",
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
              fontSize: "clamp(1.5rem, 3vw, 2.1rem)",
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

        <div
          style={{
            width: "100%",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
            gap: "14px",
          }}
        >
          {options.map((opt) => {
            const active = selected === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelected(opt.id)}
                onDoubleClick={() => handleEnter(opt.id)}
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  gap: "12px",
                  padding: "20px",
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
                  transition: "border-color 140ms ease, background 140ms ease, transform 140ms ease",
                  boxShadow: active
                    ? `0 12px 32px rgba(0, 0, 0, 0.45)`
                    : "none",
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
                      width: 44,
                      height: 44,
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
                <div style={{ fontSize: "1.08rem", fontWeight: 700 }}>{opt.title}</div>
                <div style={{ fontSize: "0.86rem", color: "#9aa0b4", lineHeight: 1.45 }}>
                  {opt.desc}
                </div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => handleEnter(selected)}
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
