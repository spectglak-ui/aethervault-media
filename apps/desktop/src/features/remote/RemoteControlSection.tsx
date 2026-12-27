import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import QRCode from "react-qr-code";
import { Eye, EyeOff, Globe, Lock, ShieldCheck } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";

interface RemoteInfo {
  url: string;
  fallback_url: string;
  custom_url: string | null;
  tunnel_url: string | null;
  token: string;
  port: number;
}

interface TunnelStatus {
  kind: string;
  active: boolean;
  url: string | null;
  binary_found: boolean;
  binary_path: string | null;
  can_install: boolean;
}

interface RemoteTarget {
  id: string;
  label: string;
  kind: "pc" | "diffuser";
  detail: string | null;
}

interface TargetsSnapshot {
  active: string;
  targets: RemoteTarget[];
  remote_active: boolean;
}

interface DiffuserRemoteState {
  remote: RemoteInfo | null;
  targets: TargetsSnapshot;
  current_device_id: string;
}

/** Diagnostic réseau de la télécommande. */
interface NetworkCheck {
  platform: string;
  category: string | null;
  network_name: string | null;
  needs_fix: boolean;
}

function isDiffuserClient(): boolean {
  return document.documentElement.getAttribute("data-diffuser") === "1";
}

const DEFAULT_TARGETS: TargetsSnapshot = {
  active: "pc",
  targets: [{ id: "pc", label: "PC (source)", kind: "pc", detail: null }],
  remote_active: false,
};

/**
 * Paramètres → Télécommande mobile.
 *
 * Active le serveur local HTTP + WebSocket embarqué dans Rust
 * et affiche le QR code d'appairage.
 *
 * Quand Diffuser est actif, permet aussi de basculer la cible pilotée
 * entre le PC (source) et le(s) appareil(s) Diffuser connecté(s).
 * Dans le navigateur Diffuser, affiche l'état, le QR code et la bascule
 * (activation du serveur et pare-feu Windows restent sur le PC).
 */
export function RemoteControlSection() {
  const { t } = useI18n();
  const isDiffuser = isDiffuserClient();
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [targets, setTargets] = useState<TargetsSnapshot>(DEFAULT_TARGETS);
  const [currentDeviceId, setCurrentDeviceId] = useState<string | null>(null);
  const [switchingTarget, setSwitchingTarget] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [net, setNet] = useState<NetworkCheck | null>(null);
  const [networkCheckFailed, setNetworkCheckFailed] = useState(false);

  const [fixing, setFixing] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [savingCustomUrl, setSavingCustomUrl] = useState(false);
  const [customUrlSaved, setCustomUrlSaved] = useState(false);
  const [showFallbackIp, setShowFallbackIp] = useState(false);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelProgress, setTunnelProgress] = useState<{ downloaded: number; total: number | null } | null>(null);
  const [copiedFallback, setCopiedFallback] = useState(false);

  const loadDiffuserRemoteState = useCallback(async () => {
    try {
      const res = await fetch("/_diffuser/remote/state", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as DiffuserRemoteState;
      setInfo(data.remote);
      setTargets(data.targets);
      setCurrentDeviceId(data.current_device_id);
    } catch {
      /* Diffuser ou session indisponible */
    }
  }, []);

  useEffect(() => {
    if (isDiffuser) {
      void loadDiffuserRemoteState();
    } else {
      invoke<RemoteInfo | null>("remote_status")
        .then(setInfo)
        .catch(() => setInfo(null));
      invoke<TargetsSnapshot>("remote_get_targets")
        .then(setTargets)
        .catch(() => setTargets(DEFAULT_TARGETS));
      invoke<string | null>("remote_get_custom_url")
        .then((u) => setCustomUrl(u ?? ""))
        .catch(() => {});
      invoke<TunnelStatus>("remote_tunnel_status")
        .then(setTunnel)
        .catch(() => {});
    }

    let cancelled = false;
    let offTarget: (() => void) | null = null;
    let offProgress: (() => void) | null = null;
    void listen<TargetsSnapshot>("remote-target-changed", (e) => {
      if (cancelled) return;
      setTargets(e.payload);
      if (isDiffuser) {
        void loadDiffuserRemoteState();
      }
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else offTarget = unlisten;
    });
    if (!isDiffuser) {
      void listen<{ downloaded: number; total: number | null }>("tunnel-install-progress", (e) => {
        if (!cancelled) setTunnelProgress(e.payload);
      }).then((unlisten) => {
        if (cancelled) unlisten();
        else offProgress = unlisten;
      });
    }

    return () => {
      cancelled = true;
      offTarget?.();
      offProgress?.();
    };
  }, [isDiffuser, loadDiffuserRemoteState]);

  const active = info !== null;

  // Diagnostic réseau dès que le serveur de télécommande est actif (PC uniquement).
  useEffect(() => {
    if (isDiffuser || !active) {
      setNet(null);
      setNetworkCheckFailed(false);
      setFixed(false);
      return;
    }

    let cancelled = false;

    setNet(null);
    setNetworkCheckFailed(false);
    setFixed(false);

    invoke<NetworkCheck>("remote_network_check")
      .then((result) => {
        if (!cancelled) {
          setNet(result);
          setNetworkCheckFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNet(null);
          setNetworkCheckFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isDiffuser, active]);

  // Un profil privé est considéré confirmé uniquement si
  // Windows a effectivement retourné cette catégorie.
  const networkIsPrivate =
    net?.platform === "windows" &&
    net.category === "Private" &&
    !net.needs_fix;

  const toggle = async (on: boolean) => {
    if (isDiffuser) return;
    setBusy(true);
    setError(null);
    setFixed(false);

    try {
      if (on) {
        const started = await invoke<RemoteInfo>("remote_start");
        setInfo(started);
        localStorage.setItem("avm-remote-enabled", "1");
        window.dispatchEvent(new Event("avm-remote-enabled-changed"));
      } else {
        await invoke("remote_stop");
        setInfo(null);
        setTunnel((prev) => (prev ? { ...prev, active: false, url: null } : null));
        localStorage.setItem("avm-remote-enabled", "0");
        window.dispatchEvent(new Event("avm-remote-enabled-changed"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectTarget = async (targetId: string) => {
    setSwitchingTarget(true);
    setError(null);
    try {
      if (isDiffuser) {
        const res = await fetch("/_diffuser/remote/target", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ target: targetId }),
        });
        const data = (await res.json()) as Partial<DiffuserRemoteState> & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Erreur ${res.status}`);
        }
        if (data.targets) setTargets(data.targets);
        if (data.remote !== undefined) setInfo(data.remote);
      } else {
        const next = await invoke<TargetsSnapshot>("remote_set_target", { target: targetId });
        setTargets(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingTarget(false);
    }
  };

  // Correction du profil réseau et création de la règle pare-feu.
  const fixNetwork = async () => {
    if (isDiffuser) return;
    setFixing(true);
    setFixed(false);
    setError(null);

    try {
      const result = await invoke<NetworkCheck>("remote_fix_network");

      setNet(result);
      setNetworkCheckFailed(false);

      // Ne jamais annoncer une réussite sans confirmation du profil privé.
      if (
        result.platform !== "windows" ||
        result.category !== "Private" ||
        result.needs_fix
      ) {
        setFixed(false);
        setError(t("remote.netPrivateNotConfirmed"));
        return;
      }

      setFixed(true);
    } catch (err) {
      setFixed(false);
      setNetworkCheckFailed(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixing(false);
    }
  };

  const copy = async () => {
    if (!info) return;

    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("remote.copyError"));
    }
  };

  const copyFallback = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.fallback_url);
      setCopiedFallback(true);
      window.setTimeout(() => setCopiedFallback(false), 1500);
    } catch {
      setError(t("remote.copyError"));
    }
  };

  const saveCustomUrl = async (nextValue: string | null) => {
    if (isDiffuser) return;
    setSavingCustomUrl(true);
    setCustomUrlSaved(false);
    setError(null);
    try {
      const updated = await invoke<RemoteInfo | null>("remote_set_custom_url", {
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

  const startTunnel = async () => {
    if (isDiffuser) return;
    setTunnelBusy(true);
    setTunnelProgress(null);
    setError(null);
    try {
      const st = await invoke<TunnelStatus>("remote_tunnel_start");
      setTunnel(st);
      const updated = await invoke<RemoteInfo | null>("remote_status");
      setInfo(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTunnelBusy(false);
      setTunnelProgress(null);
    }
  };

  const stopTunnel = async () => {
    if (isDiffuser) return;
    setTunnelBusy(true);
    setError(null);
    try {
      await invoke("remote_tunnel_stop");
      setTunnel((prev) => (prev ? { ...prev, active: false, url: null } : null));
      const updated = await invoke<RemoteInfo | null>("remote_status");
      setInfo(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTunnelBusy(false);
    }
  };

  const diffuserTargets = targets.targets.filter((item) => item.kind === "diffuser");
  const activeTarget =
    targets.targets.find((item) => item.id === targets.active) ?? targets.targets[0];
  const formatTargetLabel = (item: RemoteTarget) => {
    const selfTag =
      isDiffuser && currentDeviceId && item.id === currentDeviceId
        ? t("remote.thisDeviceTag")
        : "";
    return `${item.label}${selfTag}`;
  };

  return (
    <section className="avm-settings-section">
      <h2>{t("remote.title")}</h2>

      <p className="avm-settings-muted">
        {t("remote.intro")}
      </p>

      {isDiffuser ? (
        info ? (
          <p className="avm-settings-success" style={{ margin: "0 0 8px" }}>
            {t("remote.activeOnPc")}
          </p>
        ) : (
          <p className="avm-settings-muted" style={{ margin: "0 0 8px" }}>
            {t("remote.disabledOnPc")}
          </p>
        )
      ) : (
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={info !== null}
            disabled={busy}
            onChange={(e) => void toggle(e.target.checked)}
          />
          {t("remote.enableLabel")}
        </label>
      )}

      {/* Bascule de cible entre le PC (source) et le(s) appareil(s) Diffuser */}
      <div
        style={{
          marginTop: 14,
          padding: "12px 14px",
          borderRadius: 12,
          border: "1px solid var(--color-border, #2a2e3d)",
          background: "rgba(255,255,255,.025)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <strong style={{ display: "block", fontSize: "0.95rem" }}>
              {t("remote.targetLabel", { target: formatTargetLabel(activeTarget) })}
            </strong>
            <span className="avm-settings-muted" style={{ fontSize: "0.85rem" }}>
              {diffuserTargets.length === 0
                ? t("remote.noDiffuserHint")
                : diffuserTargets.length === 1
                  ? t("remote.singleDiffuserHint")
                  : t("remote.multiDiffuserHint", { count: diffuserTargets.length })}
            </span>
          </div>

          {diffuserTargets.length === 1 && (
            <Button
              variant="secondary"
              disabled={switchingTarget}
              onClick={() => {
                const other = activeTarget.kind === "diffuser" ? targets.targets[0] : diffuserTargets[0];
                void selectTarget(other.id);
              }}
            >
              {activeTarget.kind === "diffuser"
                ? t("remote.passToPc")
                : t("remote.passToDevice", { target: formatTargetLabel(diffuserTargets[0]) })}
            </Button>
          )}
        </div>

        {diffuserTargets.length > 1 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            {targets.targets.map((item) => {
              const selected = item.id === activeTarget.id;
              return (
                <Button
                  key={item.id}
                  variant={selected ? "primary" : "secondary"}
                  disabled={switchingTarget || selected}
                  onClick={() => void selectTarget(item.id)}
                >
                  {formatTargetLabel(item)}
                </Button>
              );
            })}
          </div>
        )}
      </div>

      {info && (
        <div
          style={{
            display: "flex",
            gap: 18,
            alignItems: "center",
            flexWrap: "wrap",
            marginTop: 14,
          }}
        >
          <div style={{ background: "#fff", padding: 10, borderRadius: 12 }}>
            <QRCode value={showFallbackIp && !isDiffuser ? info.fallback_url : info.url} size={148} />
          </div>

          <div style={{ minWidth: 220, flex: 1 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 10px", borderRadius: 999, background: "rgba(34, 197, 94, 0.14)", border: "1px solid rgba(34, 197, 94, 0.35)", color: "#86efac", fontSize: 12, fontWeight: 600 }}>
                <ShieldCheck size={14} />
                <span>{t("remote.protectedBadge")}</span>
              </div>
              {info.tunnel_url && (
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 10px", borderRadius: 999, background: "rgba(56, 189, 248, 0.14)", border: "1px solid rgba(56, 189, 248, 0.38)", color: "#7dd3fc", fontSize: 12, fontWeight: 600 }}>
                  <Lock size={13} />
                  <span>{t("remote.tunnelActiveBadge")}</span>
                </div>
              )}
            </div>

            <p className="avm-settings-muted" style={{ wordBreak: "break-all", margin: "4px 0" }}>
              {info.url.replace(/([?&]token=)[^&]+/, "$1••••••••")}
            </p>
            <p className="avm-settings-muted" style={{ fontSize: "0.82rem", margin: "0 0 10px" }}>
              {info.tunnel_url ? t("remote.tunnelActiveHint") : t("remote.protectedHint")}
            </p>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button variant="secondary" onClick={() => void copy()}>
                {copied ? t("remote.linkCopied") : t("remote.copyLink")}
              </Button>
              {!isDiffuser && (
                <Button variant="secondary" onClick={() => setShowFallbackIp((v) => !v)}>
                  {showFallbackIp ? <EyeOff size={14} style={{ marginRight: 6 }} /> : <Eye size={14} style={{ marginRight: 6 }} />}
                  {showFallbackIp ? t("remote.hideFallbackIp") : t("remote.showFallbackIp")}
                </Button>
              )}
            </div>

            {showFallbackIp && !isDiffuser && (
              <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="avm-mono" style={{ fontSize: "0.85rem", opacity: 0.85 }}>
                  {info.fallback_url.replace(/([?&]token=)[^&]+/, "$1••••••••")}
                </span>
                <Button variant="secondary" onClick={() => void copyFallback()}>
                  {copiedFallback ? t("remote.linkCopied") : t("remote.copyFallbackIp")}
                </Button>
              </div>
            )}

            <p className="avm-settings-muted">
              {t("remote.portMeta", { port: info.port })}
              {!isDiffuser && t("remote.portMetaFirewall")}
            </p>
            {!isDiffuser && (
              <p className="avm-settings-muted" style={{ fontSize: "0.8rem", margin: "6px 0 0" }}>
                {t("remote.androidHttpsHint")}
              </p>
            )}
          </div>
        </div>
      )}

      {!isDiffuser && (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
          <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 6 }}>
            {t("remote.customUrlLabel")}
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              className="avm-settings-input"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder={t("remote.customUrlPlaceholder")}
              style={{ flex: "1 1 260px" }}
            />
            <Button
              variant="secondary"
              disabled={savingCustomUrl}
              onClick={() => void saveCustomUrl(customUrl.trim() || null)}
            >
              {t("remote.customUrlSave")}
            </Button>
            {customUrl.trim() !== "" && (
              <Button
                variant="secondary"
                disabled={savingCustomUrl}
                onClick={() => void saveCustomUrl(null)}
              >
                {t("remote.customUrlReset")}
              </Button>
            )}
          </div>
          {customUrlSaved && (
            <p className="avm-settings-success" style={{ margin: "6px 0 0", fontSize: "0.85rem" }}>
              {t("remote.customUrlSaved")}
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
            {tunnel?.active ? (
              <Button variant="secondary" disabled={tunnelBusy} onClick={() => void stopTunnel()}>
                <Globe size={14} style={{ marginRight: 6 }} />
                {t("remote.stopTunnelBtn")}
              </Button>
            ) : (
              <Button variant="primary" disabled={!info || tunnelBusy} onClick={() => void startTunnel()}>
                <Globe size={14} style={{ marginRight: 6 }} />
                {tunnelBusy
                  ? tunnelProgress && tunnelProgress.total
                    ? t("remote.tunnelDownloading", {
                        pct: `${Math.min(100, Math.round((tunnelProgress.downloaded / tunnelProgress.total) * 100))}%`,
                      })
                    : t("remote.tunnelStarting")
                  : t("remote.generateTunnelBtn")}
              </Button>
            )}
            {tunnel?.active && tunnel.url && (
              <span className="avm-mono" style={{ fontSize: "0.84rem", color: "#7dd3fc", wordBreak: "break-all" }}>
                {tunnel.url}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Diagnostic impossible : erreur d'exécution PowerShell ou Tauri. */}
      {info && networkCheckFailed && (
        <p role="alert" className="avm-settings-error">
          {t("remote.netFailed")}
        </p>
      )}

      {/* Diagnostic disponible, mais catégorie réseau inconnue. */}
      {info &&
        net?.platform === "windows" &&
        net.category === null && (
          <p role="status" className="avm-settings-error">
            {t("remote.netUnknown")}
          </p>
        )}

      {/* Réseau public : proposer une correction. */}
      {info && net?.platform === "windows" && net.needs_fix && (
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
            <strong>{t("remote.netPublicTitle")}</strong>{" "}
            {t("remote.netPublicBody", {
              name: net.network_name ? ` « ${net.network_name} »` : "",
            })}
          </p>

          <Button
            variant="primary"
            disabled={fixing}
            onClick={() => void fixNetwork()}
          >
            {fixing ? t("remote.netPublicWaiting") : t("remote.netPublicBtn")}
          </Button>

          <p className="avm-settings-muted">
            {t("remote.netPublicHint")}
          </p>
        </div>
      )}

      {/* Profil privé confirmé avant toute correction. */}
      {info &&
        networkIsPrivate &&
        !fixed && (
          <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <p role="status" className="avm-settings-success" style={{ margin: 0 }}>
              {t("remote.netPrivateConfirmed")}
            </p>
            {!isDiffuser && (
              <Button variant="secondary" disabled={fixing} onClick={() => void fixNetwork()}>
                {fixing ? t("remote.netPublicWaiting") : t("remote.recheckFirewallBtn")}
              </Button>
            )}
          </div>
        )}

      {/* Profil privé confirmé après la correction UAC. */}
      {info &&
        fixed &&
        networkIsPrivate && (
          <p role="status" className="avm-settings-success">
            {t("remote.netPrivateFixed")}
          </p>
        )}

      {/* Réseau géré par un domaine Windows. */}
      {info &&
        net?.platform === "windows" &&
        net.category === "DomainAuthenticated" && (
          <p role="status" className="avm-settings-muted">
            {t("remote.netDomain")}
          </p>
        )}

      {/* Autres plateformes : pas de diagnostic Windows. */}
      {info && net?.platform === "other" && (
        <p role="status" className="avm-settings-muted">
          {t("remote.netOther")}
        </p>
      )}

      {error && (
        <p className="avm-settings-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}