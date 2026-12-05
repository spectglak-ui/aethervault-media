import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import QRCode from "react-qr-code";
import { Button } from "@aethervault/ui-kit";

interface RemoteInfo {
  url: string;
  token: string;
  port: number;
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
    }

    let cancelled = false;
    let off: (() => void) | null = null;
    void listen<TargetsSnapshot>("remote-target-changed", (e) => {
      if (cancelled) return;
      setTargets(e.payload);
      if (isDiffuser) {
        void loadDiffuserRemoteState();
      }
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else off = unlisten;
    });

    return () => {
      cancelled = true;
      off?.();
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
      } else {
        await invoke("remote_stop");
        setInfo(null);
        localStorage.setItem("avm-remote-enabled", "0");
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
        setError(
          "Windows n'a pas confirmé le passage du réseau en profil privé. " +
          "La correction n'est pas considérée comme réussie."
        );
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
      setError("Copie impossible dans ce navigateur (copiez le lien manuellement).");
    }
  };

  const diffuserTargets = targets.targets.filter((t) => t.kind === "diffuser");
  const activeTarget =
    targets.targets.find((t) => t.id === targets.active) ?? targets.targets[0];
  const formatTargetLabel = (t: RemoteTarget) => {
    const selfTag = isDiffuser && currentDeviceId && t.id === currentDeviceId ? " (cet appareil)" : "";
    const ipTag = t.detail ? ` · ${t.detail}` : "";
    return `${t.label}${selfTag}${ipTag}`;
  };

  return (
    <section className="avm-settings-section">
      <h2>Télécommande mobile</h2>

      <p className="avm-settings-muted">
        Transforme votre téléphone en télécommande : même réseau Wi-Fi que ce PC,
        scannez le QR code (ou ouvrez le lien), puis pilotez la lecture,
        la navigation et la recherche. La page est installable sur l'écran
        d'accueil du téléphone (PWA).
      </p>

      {isDiffuser ? (
        info ? (
          <p className="avm-settings-success" style={{ margin: "0 0 8px" }}>
            Télécommande mobile active sur le PC.
          </p>
        ) : (
          <p className="avm-settings-muted" style={{ margin: "0 0 8px" }}>
            La télécommande mobile est actuellement désactivée sur le PC. Activez-la depuis
            Paramètres → Télécommande mobile sur le logiciel PC pour afficher le QR code.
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
          Activer la télécommande mobile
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
              Appareil piloté : {formatTargetLabel(activeTarget)}
            </strong>
            <span className="avm-settings-muted" style={{ fontSize: "0.85rem" }}>
              {diffuserTargets.length === 0
                ? "Aucun appareil Diffuser actif pour le moment — la télécommande pilote le PC (source)."
                : diffuserTargets.length === 1
                  ? "Un appareil Diffuser est actif : basculez en un clic entre le PC et l'appareil de diffusion."
                  : `${diffuserTargets.length} appareils Diffuser actifs : choisissez exactement lequel la télécommande pilote.`}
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
                ? "Passer sur PC (source)"
                : `Passer sur ${formatTargetLabel(diffuserTargets[0])}`}
            </Button>
          )}
        </div>

        {diffuserTargets.length > 1 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            {targets.targets.map((t) => {
              const selected = t.id === activeTarget.id;
              return (
                <Button
                  key={t.id}
                  variant={selected ? "primary" : "secondary"}
                  disabled={switchingTarget || selected}
                  onClick={() => void selectTarget(t.id)}
                >
                  {formatTargetLabel(t)}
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
            <QRCode value={info.url} size={148} />
          </div>

          <div style={{ minWidth: 220, flex: 1 }}>
            <p
              className="avm-settings-muted"
              style={{ wordBreak: "break-all" }}
            >
              {info.url}
            </p>

            <Button variant="secondary" onClick={() => void copy()}>
              {copied ? "Lien copié ✓" : "Copier le lien"}
            </Button>

            <p className="avm-settings-muted">
              Port {info.port} · token d'appairage intégré au lien.
              {!isDiffuser &&
                " Si Windows demande une autorisation pare-feu, acceptez-la sur votre réseau privé."}
            </p>
          </div>
        </div>
      )}

      {/* Diagnostic impossible : erreur d'exécution PowerShell ou Tauri. */}
      {info && networkCheckFailed && (
        <p role="alert" className="avm-settings-error">
          Le diagnostic réseau Windows n'a pas pu être exécuté.
          Impossible de confirmer la configuration du pare-feu.
        </p>
      )}

      {/* Diagnostic disponible, mais catégorie réseau inconnue. */}
      {info &&
        net?.platform === "windows" &&
        net.category === null && (
          <p role="status" className="avm-settings-error">
            Profil réseau inconnu. Windows n'a pas permis d'identifier
            le réseau utilisé par la télécommande.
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
            <strong>
              Le téléphone risque de ne pas pouvoir charger la page.
            </strong>{" "}
            Votre réseau
            {net.network_name ? ` « ${net.network_name} »` : ""}
            est classé « Public ». Le pare-feu Windows peut alors
            bloquer les connexions entrantes.
            S'il s'agit de votre réseau personnel de confiance,
            vous pouvez le passer en « Privé ».
          </p>

          <Button
            variant="primary"
            disabled={fixing}
            onClick={() => void fixNetwork()}
          >
            {fixing
              ? "En attente de l'autorisation Windows…"
              : "Passer ce réseau en privé"}
          </Button>

          <p className="avm-settings-muted">
            Windows demandera une autorisation administrateur.
            À ne faire que sur un réseau de confiance (domicile),
            jamais sur un Wi-Fi public.
          </p>
        </div>
      )}

      {/* Profil privé confirmé avant toute correction. */}
      {info &&
        networkIsPrivate &&
        !fixed && (
          <p role="status" className="avm-settings-success">
            Windows confirme que ce réseau est classé « Privé ».
          </p>
        )}

      {/* Profil privé confirmé après la correction UAC. */}
      {info &&
        fixed &&
        networkIsPrivate && (
          <p role="status" className="avm-settings-success">
            Profil réseau privé confirmé et règle pare-feu configurée.
            Rescannez le QR code sur votre téléphone.
          </p>
        )}

      {/* Réseau géré par un domaine Windows. */}
      {info &&
        net?.platform === "windows" &&
        net.category === "DomainAuthenticated" && (
          <p role="status" className="avm-settings-muted">
            Ce réseau utilise le profil Domaine.
            Sa configuration de sécurité peut être gérée par
            l'administrateur réseau. Aucune modification automatique
            ne sera effectuée.
          </p>
        )}

      {/* Autres plateformes : pas de diagnostic Windows. */}
      {info && net?.platform === "other" && (
        <p role="status" className="avm-settings-muted">
          Le diagnostic automatique du pare-feu Windows n'est pas
          disponible sur cette plateforme.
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