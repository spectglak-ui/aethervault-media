import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useNavigate } from "react-router-dom";
import { Check, Copy, Download, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";
import { getWindowLabel } from "../../window/getWindowLabel";

export interface RuntimeToolStatus {
  id: "ytdlp" | "libmpv" | string;
  name: string;
  installed: boolean;
  current_version: string | null;
  current_path: string | null;
  latest_version: string | null;
  latest_tag: string | null;
  asset_name: string | null;
  asset_size: number | null;
  download_url: string | null;
  update_available: boolean;
  can_auto_install: boolean;
  pending_restart: boolean;
  staged_version: string | null;
  install_method: "direct" | "7z" | "brew" | "package_manager" | "manual" | string;
  manual_command: string | null;
  release_url: string;
  note: string | null;
}

export interface RuntimeUpdatesStatus {
  os: string;
  arch: string;
  platform_label: string;
  bin_dir: string;
  ytdlp: RuntimeToolStatus;
  libmpv: RuntimeToolStatus;
  ffmpeg: RuntimeToolStatus;
}

interface RuntimeProgress {
  tool: string;
  phase: "downloading" | "extracting" | string;
  downloaded: number;
  total: number | null;
}

const LS_AUTO_CHECK = "avm-runtime-auto-check";
const LS_AUTO_INSTALL = "avm-runtime-auto-install";
const LS_LAST_CHECK = "avm-runtime-last-check";
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const STATUS_EVENT = "avm-runtime-updates-status";

function isDiffuserClient(): boolean {
  return document.documentElement.getAttribute("data-diffuser") === "1";
}

function readBoolPref(key: string, defaultValue = true): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultValue;
    return raw !== "0";
  } catch {
    return defaultValue;
  }
}

function writeBoolPref(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // ignore
  }
}

function formatSize(bytes: number | null, locale: string): string | null {
  if (!bytes || bytes <= 0) return null;
  const unit = locale === "en" ? "MB" : "Mo";
  return `${(bytes / 1_000_000).toFixed(1)} ${unit}`;
}

function broadcastStatus(status: RuntimeUpdatesStatus): void {
  try {
    localStorage.setItem(LS_LAST_CHECK, String(Date.now()));
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent<RuntimeUpdatesStatus>(STATUS_EVENT, { detail: status }));
}

export function RuntimeUpdatesSection() {
  const { locale, t } = useI18n();
  const isDiffuser = isDiffuserClient();
  const [status, setStatus] = useState<RuntimeUpdatesStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [updatingTool, setUpdatingTool] = useState<string | null>(null);
  const [progress, setProgress] = useState<RuntimeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [autoCheck, setAutoCheck] = useState(() => readBoolPref(LS_AUTO_CHECK, true));
  const [autoInstall, setAutoInstall] = useState(() => readBoolPref(LS_AUTO_INSTALL, true));

  const checkNow = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      const res = await invoke<RuntimeUpdatesStatus>("runtime_check_updates");
      setStatus(res);
      broadcastStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (isDiffuser) return;
    void checkNow();
    const onExternal = (e: Event) => {
      const detail = (e as CustomEvent<RuntimeUpdatesStatus>).detail;
      if (detail) setStatus(detail);
    };
    window.addEventListener(STATUS_EVENT, onExternal);
    return () => window.removeEventListener(STATUS_EVENT, onExternal);
  }, [checkNow, isDiffuser]);

  useEffect(() => {
    if (isDiffuser) return;
    let cancelled = false;
    let off: (() => void) | null = null;
    void listen<RuntimeProgress>("runtime-update-progress", (e) => {
      if (!cancelled) setProgress(e.payload);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else off = unlisten;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [isDiffuser]);

  if (isDiffuser) return null;

  const updateOne = async (toolId: string) => {
    setUpdatingTool(toolId);
    setProgress(null);
    setError(null);
    try {
      const res = await invoke<RuntimeUpdatesStatus>("runtime_update_tool", { tool: toolId });
      setStatus(res);
      broadcastStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingTool(null);
      setProgress(null);
    }
  };

  const updateAll = async () => {
    if (!status) return;
    const targets: string[] = [];
    if (status.ytdlp.update_available && status.ytdlp.can_auto_install) targets.push("ytdlp");
    if (status.libmpv.update_available && status.libmpv.can_auto_install && !status.libmpv.pending_restart) {
      targets.push("libmpv");
    }
    if (status.ffmpeg.update_available && status.ffmpeg.can_auto_install) {
      targets.push("ffmpeg");
    }
    for (const target of targets) {
      await updateOne(target);
    }
  };

  const copyCommand = async (id: string, command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      // ignore
    }
  };

  const hasAnyAutoUpdate = Boolean(
    status &&
      ((status.ytdlp.update_available && status.ytdlp.can_auto_install) ||
        (status.libmpv.update_available && status.libmpv.can_auto_install && !status.libmpv.pending_restart) ||
        (status.ffmpeg.update_available && status.ffmpeg.can_auto_install))
  );

  const tools = status ? [status.ytdlp, status.libmpv, status.ffmpeg] : [];

  return (
    <section className="avm-settings-section">
      <h2>{t("settings.system.runtimeTitle")}</h2>
      <p className="avm-settings-hint" style={{ marginTop: 4 }}>
        {t("settings.system.runtimeSubtitle", {
          platform: status?.platform_label ?? "...",
        })}
      </p>

      <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
        <label className="avm-settings-toggle">
          <input
            type="checkbox"
            checked={autoCheck}
            onChange={(e) => {
              const next = e.target.checked;
              setAutoCheck(next);
              writeBoolPref(LS_AUTO_CHECK, next);
            }}
          />
          <span>{t("settings.system.runtimeAutoCheckLabel")}</span>
        </label>
        <label className="avm-settings-toggle">
          <input
            type="checkbox"
            checked={autoInstall}
            onChange={(e) => {
              const next = e.target.checked;
              setAutoInstall(next);
              writeBoolPref(LS_AUTO_INSTALL, next);
            }}
          />
          <span>{t("settings.system.runtimeAutoInstallLabel")}</span>
        </label>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 12 }}>
        <Button
          variant="secondary"
          disabled={checking || updatingTool !== null}
          onClick={() => void checkNow()}
        >
          <RefreshCw size={14} style={{ marginRight: 6 }} />
          {checking ? t("settings.system.checkingUpdates") : t("settings.system.runtimeCheckBtn")}
        </Button>
        {hasAnyAutoUpdate && (
          <Button
            variant="primary"
            disabled={checking || updatingTool !== null}
            onClick={() => void updateAll()}
          >
            <Download size={14} style={{ marginRight: 6 }} />
            {t("settings.system.runtimeUpdateAllBtn")}
          </Button>
        )}
      </div>

      {tools.length > 0 && (
        <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
          {tools.map((tool) => {
            const isUpdating = updatingTool === tool.id;
            const sizeLabel = formatSize(tool.asset_size, locale);
            const activeProgress = isUpdating && progress?.tool === tool.id ? progress : null;
            const pct =
              activeProgress?.total && activeProgress.total > 0
                ? Math.min(100, Math.round((activeProgress.downloaded / activeProgress.total) * 100))
                : null;

            let badgeLabel = t("settings.system.runtimeUpToDateBadge");
            let badgeBg = "rgba(16, 185, 129, 0.14)";
            let badgeColor = "#6ee7b7";
            if (tool.pending_restart) {
              badgeLabel = t("settings.system.runtimePendingRestartBadge");
              badgeBg = "rgba(56, 189, 248, 0.16)";
              badgeColor = "#7dd3fc";
            } else if (tool.update_available || !tool.installed) {
              badgeLabel = t("settings.system.runtimeUpdateBadge");
              badgeBg = "rgba(245, 158, 11, 0.16)";
              badgeColor = "#fcd34d";
            }

            return (
              <div
                key={tool.id}
                style={{
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "1px solid var(--color-border, rgba(255,255,255,0.1))",
                  background: "rgba(255, 255, 255, 0.03)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "0.95rem" }}>{tool.name}</strong>
                    <span
                      style={{
                        padding: "2px 8px",
                        borderRadius: 999,
                        fontSize: "0.75rem",
                        fontWeight: 600,
                        background: badgeBg,
                        color: badgeColor,
                      }}
                    >
                      {badgeLabel}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    {tool.pending_restart && (
                      <Button
                        variant="primary"
                        onClick={() => void invoke("runtime_restart_app")}
                      >
                        <RotateCcw size={14} style={{ marginRight: 6 }} />
                        {t("settings.system.runtimeRestartBtn")}
                      </Button>
                    )}
                    {tool.can_auto_install && (tool.update_available || !tool.installed) && !tool.pending_restart && (
                      <Button
                        variant="primary"
                        disabled={updatingTool !== null}
                        onClick={() => void updateOne(tool.id)}
                      >
                        <Download size={14} style={{ marginRight: 6 }} />
                        {isUpdating
                          ? activeProgress?.phase === "extracting"
                            ? t("settings.system.runtimeExtracting")
                            : pct !== null
                              ? `${t("settings.system.runtimeDownloading")} ${pct}%`
                              : t("settings.system.runtimeUpdatingBtn")
                          : `${tool.installed ? t("settings.system.runtimeUpdateToolBtn") : t("settings.system.runtimeInstallToolBtn")}${sizeLabel ? ` (${sizeLabel})` : ""}`}
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => void openUrl(tool.release_url)}>
                      <ExternalLink size={14} />
                    </Button>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: "0.84rem", opacity: 0.9 }}>
                  <span>
                    {tool.current_version
                      ? t("settings.system.runtimeInstalledVer", { version: tool.current_version })
                      : t("settings.system.runtimeNotInstalled")}
                  </span>
                  {tool.latest_version && (
                    <span>
                      {t("settings.system.runtimeLatestVer", { version: tool.latest_version })}
                    </span>
                  )}
                </div>

                {tool.current_path && (
                  <div className="avm-mono" style={{ fontSize: "0.76rem", opacity: 0.65, wordBreak: "break-all" }}>
                    {t("settings.system.runtimePathLabel")} : {tool.current_path}
                  </div>
                )}

                {tool.pending_restart && (
                  <p style={{ margin: 0, fontSize: "0.83rem", color: "#7dd3fc" }}>
                    {t("settings.system.runtimePendingRestartHint", {
                      version: tool.staged_version ?? tool.latest_version ?? "",
                      dir: status?.bin_dir ?? "",
                    })}
                  </p>
                )}

                {tool.manual_command && (tool.update_available || !tool.installed) && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 2 }}>
                    <code
                      className="avm-mono"
                      style={{
                        fontSize: "0.78rem",
                        padding: "4px 8px",
                        borderRadius: 6,
                        background: "rgba(0,0,0,0.35)",
                        flex: "1 1 220px",
                        wordBreak: "break-all",
                      }}
                    >
                      {tool.manual_command}
                    </code>
                    <Button
                      variant="secondary"
                      onClick={() => void copyCommand(tool.id, tool.manual_command!)}
                    >
                      {copiedId === tool.id ? <Check size={13} /> : <Copy size={13} />}
                      <span style={{ marginLeft: 5 }}>
                        {copiedId === tool.id
                          ? t("settings.system.runtimeCopiedCmdBtn")
                          : t("settings.system.runtimeCopyCmdBtn")}
                      </span>
                    </Button>
                  </div>
                )}

                {tool.note && (
                  <p className="avm-settings-hint" style={{ margin: 0, fontSize: "0.8rem" }}>
                    {tool.note}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <p className="avm-settings-error" role="alert" style={{ margin: "10px 0 0" }}>
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Vérificateur silencieux au démarrage (fenêtre `main` uniquement) :
 * contrôle `yt-dlp` et `libmpv` toutes les 12 h, applique les mises à jour
 * compatibles si activé, puis affiche un bandeau discret uniquement lorsqu'une
 * action utilisateur reste utile (redémarrage Windows pour libmpv ou MAJ manuelle).
 */
export function RuntimeUpdateWatcher() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [banner, setBanner] = useState<RuntimeUpdatesStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const disabled = getWindowLabel() !== "main" || isDiffuserClient();

  useEffect(() => {
    if (disabled || !readBoolPref(LS_AUTO_CHECK, true)) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const lastRaw = localStorage.getItem(LS_LAST_CHECK);
          const lastMs = lastRaw ? Number(lastRaw) : 0;
          const stale = !Number.isFinite(lastMs) || Date.now() - lastMs > CHECK_INTERVAL_MS;
          if (!stale) return;

          let current = await invoke<RuntimeUpdatesStatus>("runtime_check_updates");
          if (cancelled) return;
          broadcastStatus(current);

          if (readBoolPref(LS_AUTO_INSTALL, true)) {
            if (current.ytdlp.update_available && current.ytdlp.can_auto_install) {
              current = await invoke<RuntimeUpdatesStatus>("runtime_update_tool", { tool: "ytdlp" });
              if (cancelled) return;
              broadcastStatus(current);
            }
            if (
              current.libmpv.update_available &&
              current.libmpv.can_auto_install &&
              !current.libmpv.pending_restart &&
              current.libmpv.install_method === "7z"
            ) {
              current = await invoke<RuntimeUpdatesStatus>("runtime_update_tool", { tool: "libmpv" });
              if (cancelled) return;
              broadcastStatus(current);
            }
            if (
              current.ffmpeg.update_available &&
              current.ffmpeg.can_auto_install &&
              current.ffmpeg.installed
            ) {
              current = await invoke<RuntimeUpdatesStatus>("runtime_update_tool", { tool: "ffmpeg" });
              if (cancelled) return;
              broadcastStatus(current);
            }
          }

          const needsAttention =
            current.libmpv.pending_restart ||
            current.ytdlp.update_available ||
            current.libmpv.update_available ||
            (current.ffmpeg.installed && current.ffmpeg.update_available);
          if (needsAttention) {
            setBanner(current);
          }
        } catch {
          // Vérification silencieuse : pas d'erreur affichée hors ligne.
        }
      })();
    }, 4500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [disabled]);

  if (disabled || dismissed || !banner) return null;

  const pendingTools: string[] = [];
  if (banner.ytdlp.update_available) pendingTools.push(banner.ytdlp.name);
  if (banner.libmpv.update_available && !banner.libmpv.pending_restart) {
    pendingTools.push(banner.libmpv.name);
  }
  if (banner.ffmpeg.installed && banner.ffmpeg.update_available) {
    pendingTools.push("ffmpeg");
  }

  return (
    <div
      role="status"
      style={{
        position: "fixed",
        right: 18,
        bottom: 84,
        zIndex: 90,
        maxWidth: 380,
        padding: "12px 14px",
        borderRadius: 14,
        border: "1px solid color-mix(in srgb, var(--color-accent, #7c5cff) 45%, transparent)",
        background: "rgba(18, 20, 30, 0.94)",
        backdropFilter: "blur(16px)",
        boxShadow: "0 12px 30px rgba(0,0,0,0.45)",
        display: "grid",
        gap: 8,
      }}
    >
      <div style={{ fontWeight: 700, fontSize: "0.88rem" }}>
        {t("settings.system.runtimeBannerTitle")}
      </div>
      <div style={{ fontSize: "0.82rem", opacity: 0.9 }}>
        {banner.libmpv.pending_restart
          ? t("settings.system.runtimeBannerRestart", {
              version: banner.libmpv.staged_version ?? banner.libmpv.latest_version ?? "",
            })
          : t("settings.system.runtimeBannerUpdates", { tools: pendingTools.join(" & ") })}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {banner.libmpv.pending_restart ? (
          <Button variant="primary" onClick={() => void invoke("runtime_restart_app")}>
            <RotateCcw size={13} style={{ marginRight: 5 }} />
            {t("settings.system.runtimeRestartBtn")}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              setDismissed(true);
              navigate("/settings");
            }}
          >
            {t("settings.system.runtimeBannerOpenSettings")}
          </Button>
        )}
        <Button variant="ghost" onClick={() => setDismissed(true)}>
          {t("settings.system.runtimeBannerDismiss")}
        </Button>
      </div>
    </div>
  );
}
