import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button, Modal } from "@aethervault/ui-kit";
import { Download, ExternalLink, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n";
import { getWindowLabel } from "../../window/getWindowLabel";

export interface UpdateAsset {
  name: string;
  url: string;
  size: number | null;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  tag_name: string;
  update_available: boolean;
  release_name: string | null;
  release_notes: string | null;
  published_at: string | null;
  release_url: string;
  website_url: string;
  asset: UpdateAsset | null;
  can_auto_install: boolean;
  source: string;
}

export const GITHUB_RELEASES_URL =
  "https://github.com/spectglak-ui/aethervault-media/releases";
export const OFFICIAL_WEBSITE_URL =
  "https://spectglak-ui.github.io/aethervault-website/#/";
export const APP_UPDATE_OPEN_EVENT = "avm-open-update-modal";
const LS_DISMISSED_VERSION = "avm-update-dismissed-version";

function isDiffuserClient(): boolean {
  return document.documentElement.getAttribute("data-diffuser") === "1";
}

function formatMb(bytes: number, locale: string): string {
  const unit = locale === "en" ? "MB" : "Mo";
  return `${(bytes / 1_000_000).toFixed(1)} ${unit}`;
}

function formatDate(iso: string | null, dateLocale: string): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(dateLocale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function openUpdateModal(result: UpdateCheckResult) {
  window.dispatchEvent(
    new CustomEvent<UpdateCheckResult>(APP_UPDATE_OPEN_EVENT, { detail: result }),
  );
}

/**
 * Pop-up de disponibilité des mises à jour synchronisée avec GitHub Releases
 * (et lien vers le site officiel). Montée dans AppShell sur la fenêtre `main`.
 */
export function UpdateModal() {
  const { locale, dateLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<UpdateCheckResult | null>(null);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<{ downloaded: number; total: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [launchedPath, setLaunchedPath] = useState<string | null>(null);

  const disabled = getWindowLabel() !== "main" || isDiffuserClient();

  useEffect(() => {
    if (disabled) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      invoke<UpdateCheckResult>("app_check_update")
        .then((res) => {
          if (cancelled || !res.update_available) return;
          try {
            if (localStorage.getItem(LS_DISMISSED_VERSION) === res.tag_name) return;
          } catch {
            // Ignore localStorage failures.
          }
          setInfo(res);
          setError(null);
          setLaunchedPath(null);
          setOpen(true);
        })
        .catch(() => {
          // Vérification silencieuse au démarrage : ne pas déranger hors ligne.
        });
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [disabled]);

  useEffect(() => {
    if (disabled) return;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<UpdateCheckResult>).detail;
      if (!detail) return;
      setInfo(detail);
      setError(null);
      setLaunchedPath(null);
      setOpen(true);
    };
    window.addEventListener(APP_UPDATE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(APP_UPDATE_OPEN_EVENT, onOpen);
  }, [disabled]);

  useEffect(() => {
    if (disabled) return;
    let cancelled = false;
    let off: (() => void) | null = null;
    void listen<{ downloaded: number; total: number | null }>("app-update-progress", (e) => {
      if (!cancelled) {
        setProgress({ downloaded: e.payload.downloaded, total: e.payload.total });
      }
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else off = unlisten;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [disabled]);

  const handleLater = useCallback(() => {
    if (installing) return;
    setOpen(false);
  }, [installing]);

  const handleIgnoreVersion = useCallback(() => {
    if (installing || !info) return;
    try {
      localStorage.setItem(LS_DISMISSED_VERSION, info.tag_name);
    } catch {
      // Ignore localStorage failures.
    }
    setOpen(false);
  }, [info, installing]);

  const handleInstall = async () => {
    if (!info?.asset || installing) return;
    setInstalling(true);
    setError(null);
    setLaunchedPath(null);
    setProgress({ downloaded: 0, total: info.asset.size });
    try {
      const path = await invoke<string>("app_install_update", {
        url: info.asset.url,
        fileName: info.asset.name,
      });
      setLaunchedPath(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
      setInstalling(false);
    }
  };

  if (disabled) return null;

  const pct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;
  const dateLabel = info ? formatDate(info.published_at, dateLocale) : null;

  return (
    <Modal
      open={open && info !== null}
      onClose={handleLater}
      title={t("updater.modalTitle")}
      portal
    >
      {info && (
        <div style={{ display: "grid", gap: 14 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid var(--color-border, #2a2e3d)",
              background: "rgba(124, 92, 255, 0.1)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Sparkles size={20} style={{ color: "var(--color-accent, #7c5cff)", flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: 700, fontSize: "1rem" }}>
                  {t("updater.appNameWithVersion", { version: info.latest_version })}
                </div>
                <div style={{ fontSize: "0.85rem", color: "var(--color-text-muted)" }}>
                  {t("updater.currentVersion", { version: info.current_version })}
                  {dateLabel ? ` · ${t("updater.publishedOn", { date: dateLabel })}` : ""}
                </div>
              </div>
            </div>
            {info.release_name && info.release_name !== info.tag_name && (
              <span style={{ fontSize: "0.85rem", color: "var(--color-text-muted)" }}>
                {info.release_name}
              </span>
            )}
          </div>

          {info.release_notes ? (
            <div>
              <div
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 600,
                  marginBottom: 6,
                  color: "var(--color-text-muted)",
                }}
              >
                {t("updater.releaseNotesTitle")}
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--color-border, #2a2e3d)",
                  background: "rgba(0, 0, 0, 0.25)",
                  maxHeight: 200,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontFamily: "inherit",
                  fontSize: "0.85rem",
                  lineHeight: 1.45,
                }}
              >
                {info.release_notes}
              </pre>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: "0.9rem", color: "var(--color-text-muted)" }}>
              {t("updater.fallbackNotes")}
            </p>
          )}

          {progress && (
            <div style={{ display: "grid", gap: 6 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "0.85rem",
                  color: "var(--color-text-muted)",
                }}
              >
                <span>{t("updater.downloading")}</span>
                <span>
                  {formatMb(progress.downloaded, locale)}
                  {progress.total ? ` / ${formatMb(progress.total, locale)}` : ""}
                  {pct !== null ? ` (${pct}%)` : ""}
                </span>
              </div>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  background: "var(--color-border, #2a2e3d)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${pct ?? 35}%`,
                    height: "100%",
                    background: "var(--color-accent, #7c5cff)",
                    transition: "width 0.15s ease",
                  }}
                />
              </div>
            </div>
          )}

          {launchedPath && (
            <p
              role="status"
              style={{
                margin: 0,
                fontSize: "0.9rem",
                color: "var(--color-success, #6ee7a8)",
              }}
            >
              {t("updater.launchedStatus", { name: info.asset?.name ?? "" })}
            </p>
          )}

          {error && (
            <p
              role="alert"
              style={{
                margin: 0,
                fontSize: "0.9rem",
                color: "var(--color-danger, #f28b82)",
              }}
            >
              {error}
            </p>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {info.can_auto_install && info.asset && (
              <Button
                variant="primary"
                disabled={installing}
                onClick={() => void handleInstall()}
              >
                <Download size={16} style={{ marginRight: 6 }} />
                {installing
                  ? t("updater.downloadingBtn")
                  : info.asset.size
                    ? t("updater.installWithSize", { size: formatMb(info.asset.size, locale) })
                    : t("updater.installNow")}
              </Button>
            )}

            <Button
              variant={info.can_auto_install ? "secondary" : "primary"}
              disabled={installing}
              onClick={() => void openUrl(info.release_url)}
            >
              <ExternalLink size={15} style={{ marginRight: 6 }} />
              {t("updater.downloadGithub")}
            </Button>

            <Button
              variant="secondary"
              disabled={installing}
              onClick={() => void openUrl(info.website_url)}
            >
              <ExternalLink size={15} style={{ marginRight: 6 }} />
              {t("updater.officialSite")}
            </Button>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
              paddingTop: 8,
              borderTop: "1px solid var(--color-border, #2a2e3d)",
            }}
          >
            <Button variant="ghost" disabled={installing} onClick={handleIgnoreVersion}>
              {t("updater.ignoreVersion")}
            </Button>
            <Button variant="secondary" disabled={installing} onClick={handleLater}>
              {t("updater.later")}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
