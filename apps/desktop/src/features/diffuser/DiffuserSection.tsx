import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import QRCode from "react-qr-code";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";

interface DiffuserInfo {
  url: string;
  fallback_url: string;
  custom_url: string | null;
  port: number;
  code: string;
  /** false : l'interface embarquée dans le logiciel est plus ancienne que Diffuser. */
  frontend_ok: boolean | null;
}

interface DiffuserDevice {
  id: string;
  name: string;
  ip: string;
  created_at: number;
  last_seen: number;
  usable: boolean;
}

/** Diagnostic réseau du patch 53 (Windows : Wi-Fi « Public » = pare-feu qui bloque la télé). */
interface NetworkCheck {
  platform: string;
  category: string | null;
  network_name: string | null;
  needs_fix: boolean;
}

/** État de ffmpeg (conversion des formats que le navigateur de la télé ne lit pas). */
interface FfmpegStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  encoders: string[];
  hardware: boolean;
  has_tonemap: boolean;
  can_install: boolean;
}

function megabytes(bytes: number, locale: string): string {
  const unit = locale === "en" ? "MB" : "Mo";
  return `${(bytes / 1_000_000).toFixed(0)} ${unit}`;
}

/**
Conversion vidéo : sans ffmpeg, seuls les fichiers que le navigateur lit tels quels
(MP4 / WebM compatibles) passent. Avec ffmpeg, l'audio (AC3, DTS…) et la vidéo (H.265,
HDR…) sont convertis automatiquement, uniquement quand c'est nécessaire.
*/
function FfmpegCard() {
  const { locale, t } = useI18n();
  const [status, setStatus] = useState<FfmpegStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await invoke<FfmpegStatus>("diffuser_ffmpeg_status"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(() => {
    let off: (() => void) | null = null;
    let cancelled = false;
    void listen<{ downloaded: number; total: number | null }>("diffuser-ffmpeg-progress", (e) => {
      setProgress({ done: e.payload.downloaded, total: e.payload.total });
    }).then((un) => {
      if (cancelled) un();
      else off = un;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  const install = async () => {
    setBusy(true);
    setError(null);
    setProgress({ done: 0, total: null });
    try {
      setStatus(await invoke<FfmpegStatus>("diffuser_ffmpeg_install"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--color-border, #2a2e3d)" }}>
      <h3 style={{ margin: "0 0 6px", fontSize: "1rem" }}>{t("diffuser.ffmpegTitle")}</h3>
      {status === null && !error && <p className="avm-settings-muted">{t("diffuser.ffmpegChecking")}</p>}
      {status?.found && (
        <>
          <p style={{ margin: "0 0 4px" }}>
            {t("diffuser.ffmpegDetected", { version: status.version ?? "" })}
            {status.path ? <span className="avm-settings-muted"> · {status.path}</span> : null}
          </p>
          <p className="avm-settings-muted" style={{ margin: 0 }}>
            {t("diffuser.ffmpegEncoding", {
              encoder: status.encoders.length ? status.encoders[0] : t("diffuser.ffmpegNoEncoder"),
              accel: status.hardware ? t("diffuser.ffmpegHardware") : t("diffuser.ffmpegCpu"),
              tonemap: status.has_tonemap
                ? t("diffuser.ffmpegTonemapYes")
                : t("diffuser.ffmpegTonemapNo"),
            })}
          </p>
          <p className="avm-settings-muted">
            {t("diffuser.ffmpegDesc")}
          </p>
        </>
      )}
      {status && !status.found && (
        <>
          <p style={{ margin: "0 0 6px" }}>
            {t("diffuser.ffmpegMissing")}
          </p>
          {status.can_install ? (
            <p className="avm-settings-muted">
              {t("diffuser.ffmpegInstallNote")}
            </p>
          ) : (
            <p className="avm-settings-muted">
              {t("diffuser.ffmpegOtherOs")}
            </p>
          )}
        </>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {status && !status.found && status.can_install && (
          <Button variant="primary" disabled={busy} onClick={() => void install()}>
            {progress
              ? t("diffuser.ffmpegDownloading", {
                  done: megabytes(progress.done, locale),
                  total: progress.total ? ` / ${megabytes(progress.total, locale)}` : "",
                })
              : t("diffuser.ffmpegInstallBtn")}
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => void check()}>
          {t("diffuser.ffmpegRecheck")}
        </Button>
      </div>
      {error && <p className="avm-settings-error">{error}</p>}
    </div>
  );
}

/** Sur la télé, l'interface est la même mais cette section est réservée au PC. */
function isDiffuserClient(): boolean {
  return document.documentElement.getAttribute("data-diffuser") === "1";
}

function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/**
0.8.x — Paramètres → Diffuser : diffuse l'interface du logiciel vers le navigateur
d'une télé (ou de tout appareil du réseau local). Activable et désactivable à tout
moment ; l'accès se fait avec un code à 6 chiffres affiché ici, sur le PC.
*/
export function DiffuserSection() {
  const { t } = useI18n();
  const since = (timestampSeconds: number): string => {
    const seconds = Math.max(0, Math.round(Date.now() / 1000 - timestampSeconds));
    if (seconds < 60) return t("diffuser.justNow");
    if (seconds < 3600) return t("diffuser.minsAgo", { n: Math.round(seconds / 60) });
    if (seconds < 86400) return t("diffuser.hoursAgo", { n: Math.round(seconds / 3600) });
    return t("diffuser.daysAgo", { n: Math.round(seconds / 86400) });
  };
  const [info, setInfo] = useState<DiffuserInfo | null>(null);
  const [devices, setDevices] = useState<DiffuserDevice[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [net, setNet] = useState<NetworkCheck | null>(null);
  const [fixing, setFixing] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [savingCustomUrl, setSavingCustomUrl] = useState(false);
  const [customUrlSaved, setCustomUrlSaved] = useState(false);
  const [showFallbackIp, setShowFallbackIp] = useState(false);
  const [copiedFallback, setCopiedFallback] = useState(false);
  const [showDeviceIps, setShowDeviceIps] = useState(false);
  const hidden = isDiffuserClient();

  const refresh = useCallback(async () => {
    try {
      const status = await invoke<DiffuserInfo | null>("diffuser_status");
      setInfo(status);
      setDevices(status ? await invoke<DiffuserDevice[]>("diffuser_list_devices") : []);
    } catch {
      setInfo(null);
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    if (hidden) return;
    void refresh();
    invoke<boolean>("diffuser_get_autostart")
      .then(setAutostart)
      .catch(() => setAutostart(false));
    invoke<string | null>("diffuser_get_custom_url")
      .then((u) => setCustomUrl(u ?? ""))
      .catch(() => {});
  }, [hidden, refresh]);

  // Tant que Diffuser tourne : rafraîchit le code (renouvelé après trop d'essais
  // ratés) et la liste des appareils connectés.
  const active = info !== null;
  useEffect(() => {
    if (hidden || !active) return;
    const id = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(id);
  }, [hidden, active, refresh]);

  // Vérifie que le réseau laissera passer la télé (même diagnostic que la télécommande).
  useEffect(() => {
    if (hidden || !active) {
      setNet(null);
      return;
    }
    let cancelled = false;
    invoke<NetworkCheck>("remote_network_check")
      .then((n) => {
        if (!cancelled) setNet(n);
      })
      .catch(() => {
        if (!cancelled) setNet(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hidden, active]);

  if (hidden) return null;

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    setFixed(false);
    try {
      if (on) {
        setInfo(await invoke<DiffuserInfo>("diffuser_start"));
        await refresh();
      } else {
        await invoke("diffuser_stop");
        setInfo(null);
        setDevices([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const changeAutostart = async (enabled: boolean) => {
    setAutostart(enabled);
    try {
      await invoke("diffuser_set_autostart", { enabled });
    } catch (err) {
      setAutostart(!enabled);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const newCode = async () => {
    try {
      setInfo(await invoke<DiffuserInfo>("diffuser_new_code"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const disconnect = async (id: string) => {
    try {
      await invoke("diffuser_disconnect_device", { id });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const copy = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("common.copyImpossible"));
    }
  };

  const copyFallback = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.fallback_url);
      setCopiedFallback(true);
      window.setTimeout(() => setCopiedFallback(false), 1500);
    } catch {
      setError(t("common.copyImpossible"));
    }
  };

  const saveCustomUrl = async (nextValue: string | null) => {
    setSavingCustomUrl(true);
    setCustomUrlSaved(false);
    setError(null);
    try {
      const updated = await invoke<DiffuserInfo | null>("diffuser_set_custom_url", {
        url: nextValue,
      });
      if (updated) setInfo(updated);
      if (nextValue === null) setCustomUrl("");
      setCustomUrlSaved(true);
      window.setTimeout(() => setCustomUrlSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCustomUrl(false);
    }
  };

  const fixNetwork = async () => {
    setFixing(true);
    setFixed(false);
    setError(null);
    try {
      setNet(await invoke<NetworkCheck>("remote_fix_network"));
      setFixed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixing(false);
    }
  };

  return (
    <section className="avm-settings-section">
      <h2>{t("diffuser.title")}</h2>
      <p className="avm-settings-muted">
        {t("diffuser.intro")}
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={info !== null}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        {t("diffuser.enableLabel")}
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
        <input
          type="checkbox"
          checked={autostart}
          onChange={(e) => void changeAutostart(e.target.checked)}
        />
        {t("diffuser.autostartLabel")}
      </label>

      {info && (
        <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
          <div style={{ background: "#fff", padding: 10, borderRadius: 12 }}>
            <QRCode value={showFallbackIp ? info.fallback_url : info.url} size={148} />
          </div>
          <div style={{ minWidth: 220, flex: 1 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, marginBottom: 6, padding: "3px 10px", borderRadius: 999, background: "rgba(34, 197, 94, 0.14)", border: "1px solid rgba(34, 197, 94, 0.35)", color: "#86efac", fontSize: 12, fontWeight: 600 }}>
              <ShieldCheck size={14} />
              <span>{t("diffuser.protectedBadge")}</span>
            </div>
            <p className="avm-settings-muted" style={{ margin: 0 }}>{t("diffuser.addressLabel")}</p>
            <p style={{ margin: "2px 0 8px", fontSize: "1.12rem", wordBreak: "break-all" }}>{info.url}</p>
            <p className="avm-settings-muted" style={{ margin: "0 0 8px", fontSize: "0.82rem" }}>
              {t("diffuser.protectedHint")}
            </p>
            <p className="avm-settings-muted" style={{ margin: 0 }}>{t("diffuser.codeLabel")}</p>
            <p
              style={{
                margin: "2px 0 10px",
                fontSize: "2rem",
                letterSpacing: "0.12em",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatCode(info.code)}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button variant="secondary" onClick={() => void copy()}>
                {copied ? t("diffuser.addressCopied") : t("diffuser.copyAddress")}
              </Button>
              <Button variant="secondary" onClick={() => void newCode()}>
                {t("diffuser.newCode")}
              </Button>
              <Button variant="secondary" onClick={() => setShowFallbackIp((v) => !v)}>
                {showFallbackIp ? <EyeOff size={14} style={{ marginRight: 6 }} /> : <Eye size={14} style={{ marginRight: 6 }} />}
                {showFallbackIp ? t("diffuser.hideFallbackIp") : t("diffuser.showFallbackIp")}
              </Button>
            </div>
            {showFallbackIp && (
              <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="avm-mono" style={{ fontSize: "0.85rem", opacity: 0.85 }}>
                  {info.fallback_url}
                </span>
                <Button variant="secondary" onClick={() => void copyFallback()}>
                  {copiedFallback ? t("diffuser.addressCopied") : t("diffuser.copyFallbackIp")}
                </Button>
              </div>
            )}
            <p className="avm-settings-muted" style={{ margin: "10px 0 0", fontSize: "0.8rem" }}>
              {t("diffuser.androidHttpsHint")}
            </p>
          </div>
        </div>
      )}

      <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
        <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 6 }}>
          {t("diffuser.customUrlLabel")}
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input
            type="text"
            className="avm-settings-input"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder={t("diffuser.customUrlPlaceholder")}
            style={{ flex: "1 1 260px" }}
          />
          <Button
            variant="secondary"
            disabled={savingCustomUrl}
            onClick={() => void saveCustomUrl(customUrl.trim() || null)}
          >
            {t("diffuser.customUrlSave")}
          </Button>
          {customUrl.trim() !== "" && (
            <Button
              variant="secondary"
              disabled={savingCustomUrl}
              onClick={() => void saveCustomUrl(null)}
            >
              {t("diffuser.customUrlReset")}
            </Button>
          )}
        </div>
        {customUrlSaved && (
          <p className="avm-settings-success" style={{ margin: "6px 0 0", fontSize: "0.85rem" }}>
            {t("diffuser.customUrlSaved")}
          </p>
        )}
      </div>

      {info && info.frontend_ok === false && (
        <div
          role="alert"
          style={{
            marginTop: 14,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--color-danger, #e03131)",
          }}
        >
          <strong>{t("diffuser.staleBuildTitle")}</strong>{" "}
          {t("diffuser.staleBuildBody")}
        </div>
      )}

      {info && net?.needs_fix && (
        <div
          role="alert"
          style={{
            marginTop: 14,
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--color-warning, #f59f00)",
          }}
        >
          <p style={{ margin: "0 0 8px" }}>
            <strong>{t("diffuser.netWarnTitle")}</strong>{" "}
            {t("diffuser.netWarnBody", {
              name: net.network_name ? ` « ${net.network_name} »` : "",
            })}
          </p>
          <Button variant="primary" disabled={fixing} onClick={() => void fixNetwork()}>
            {fixing ? t("diffuser.netWarnWaiting") : t("diffuser.netWarnBtn")}
          </Button>
          <p className="avm-settings-muted">
            {t("diffuser.netWarnHint")}
          </p>
        </div>
      )}
      {info && fixed && !net?.needs_fix && (
        <p className="avm-settings-success">{t("diffuser.netFixed")}</p>
      )}
      {info && net?.platform === "windows" && !net?.needs_fix && (
        <div style={{ marginTop: 10 }}>
          <Button variant="secondary" disabled={fixing} onClick={() => void fixNetwork()}>
            {fixing ? t("diffuser.netWarnWaiting") : t("diffuser.recheckFirewallBtn")}
          </Button>
        </div>
      )}

      {info && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 6 }}>
            <h3 style={{ margin: 0, fontSize: "1rem" }}>{t("diffuser.devicesTitle")}</h3>
            {devices.length > 0 && (
              <Button variant="secondary" onClick={() => setShowDeviceIps((v) => !v)}>
                {showDeviceIps ? <EyeOff size={13} style={{ marginRight: 6 }} /> : <Eye size={13} style={{ marginRight: 6 }} />}
                {showDeviceIps ? t("diffuser.hideDeviceIps") : t("diffuser.showDeviceIps")}
              </Button>
            )}
          </div>
          {devices.length === 0 ? (
            <p className="avm-settings-muted">{t("diffuser.noDevices")}</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
              {devices.map((d) => (
                <li key={d.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 180 }}>
                    <strong>{d.name}</strong> · {showDeviceIps ? d.ip : t("diffuser.maskedIp")}
                    <span className="avm-settings-muted">
                      {" "}
                      · {d.usable ? t("diffuser.deviceActive", { when: since(d.last_seen) }) : t("diffuser.deviceInactive")}
                    </span>
                  </span>
                  <Button variant="secondary" onClick={() => void disconnect(d.id)}>
                    {t("diffuser.disconnect")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <FfmpegCard />
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}
