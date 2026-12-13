import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button, Modal } from "@aethervault/ui-kit";
import { ArrowRight, Download, ExternalLink, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n";
import { getWindowLabel } from "../../window/getWindowLabel";
import "./updateModal.css";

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
      setProgress(null);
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
      size="md"
      portal
    >
      {info && (
        <div className="avm-update">
          <div className="avm-update__banner">
            <div className="avm-update__hero">
              <div className="avm-update__icon" aria-hidden="true">
                <Sparkles size={20} />
              </div>
              <div>
                <div className="avm-update__title">
                  {t("updater.appNameWithVersion", { version: info.latest_version })}
                </div>
                <div className="avm-update__meta">
                  {info.release_name && info.release_name !== info.tag_name
                    ? `${info.release_name}${dateLabel ? ` · ${t("updater.publishedOn", { date: dateLabel })}` : ""}`
                    : dateLabel
                      ? t("updater.publishedOn", { date: dateLabel })
                      : t("updater.currentVersion", { version: info.current_version })}
                </div>
              </div>
            </div>
            <div className="avm-update__versions">
              <span>v{info.current_version}</span>
              <ArrowRight size={13} />
              <span>v{info.latest_version}</span>
            </div>
          </div>

          {info.release_notes ? (
            <div>
              <div className="avm-update__notes-label">
                {t("updater.releaseNotesTitle")}
              </div>
              <pre className="avm-update__notes">
                {info.release_notes}
              </pre>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: "0.9rem", color: "var(--color-text-muted)" }}>
              {t("updater.fallbackNotes")}
            </p>
          )}

          {progress && (
            <div className="avm-update__progress">
              <div className="avm-update__progress-row">
                <span>{t("updater.downloading")}</span>
                <span>
                  {formatMb(progress.downloaded, locale)}
                  {progress.total ? ` / ${formatMb(progress.total, locale)}` : ""}
                  {pct !== null ? ` (${pct}%)` : ""}
                </span>
              </div>
              <div className="avm-update__progress-track">
                <div
                  className="avm-update__progress-fill"
                  style={{ width: `${pct ?? 35}%` }}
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

          <div className="avm-update__actions">
            {info.can_auto_install && info.asset && (
              <Button
                variant="primary"
                disabled={installing}
                onClick={() => void handleInstall()}
              >
                <Download size={16} />
                <span>
                  {installing
                    ? t("updater.downloadingBtn")
                    : info.asset.size
                      ? t("updater.installWithSize", { size: formatMb(info.asset.size, locale) })
                      : t("updater.installNow")}
                </span>
              </Button>
            )}

            <div className="avm-update__actions-secondary">
              <Button
                variant={info.can_auto_install ? "secondary" : "primary"}
                disabled={installing}
                onClick={() => void openUrl(info.release_url)}
              >
                <ExternalLink size={15} />
                <span>{t("updater.downloadGithub")}</span>
              </Button>

              <Button
                variant="secondary"
                disabled={installing}
                onClick={() => void openUrl(info.website_url)}
              >
                <ExternalLink size={15} />
                <span>{t("updater.officialSite")}</span>
              </Button>
            </div>
          </div>

          <div className="avm-update__footer">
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
