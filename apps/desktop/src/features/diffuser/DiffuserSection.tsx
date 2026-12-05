import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import QRCode from "react-qr-code";
import { Button } from "@aethervault/ui-kit";

interface DiffuserInfo {
  url: string;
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

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(0)} Mo`;
}

/**
Conversion vidéo : sans ffmpeg, seuls les fichiers que le navigateur lit tels quels
(MP4 / WebM compatibles) passent. Avec ffmpeg, l'audio (AC3, DTS…) et la vidéo (H.265,
HDR…) sont convertis automatiquement, uniquement quand c'est nécessaire.
*/
function FfmpegCard() {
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
      <h3 style={{ margin: "0 0 6px", fontSize: "1rem" }}>Conversion vidéo (ffmpeg)</h3>
      {status === null && !error && <p className="avm-settings-muted">Vérification…</p>}
      {status?.found && (
        <>
          <p style={{ margin: "0 0 4px" }}>
            ✓ ffmpeg {status.version ?? ""} détecté
            {status.path ? <span className="avm-settings-muted"> · {status.path}</span> : null}
          </p>
          <p className="avm-settings-muted" style={{ margin: 0 }}>
            Encodage : {status.encoders.length ? status.encoders[0] : "aucun encodeur H.264"}
            {status.hardware ? " (accélération matérielle)" : " (sur le processeur)"} · conversion HDR vers SDR :{" "}
            {status.has_tonemap ? "disponible" : "indisponible dans cette version de ffmpeg"}
          </p>
          <p className="avm-settings-muted">
            Les films sont convertis uniquement quand le navigateur de la télé ne sait pas les lire : audio AC3/DTS
            converti en AAC, vidéo H.265/HDR convertie en H.264.
          </p>
        </>
      )}
      {status && !status.found && (
        <>
          <p style={{ margin: "0 0 6px" }}>
            ffmpeg n'est pas installé : la télé lit seulement les fichiers qu'elle comprend directement (beaucoup de
            films MKV n'auront ni son ni image).
          </p>
          {status.can_install ? (
            <p className="avm-settings-muted">
              L'installation télécharge ffmpeg (environ 150 Mo, version GPL de BtbN) dans le dossier de données du
              logiciel.
            </p>
          ) : (
            <p className="avm-settings-muted">
              Installez ffmpeg avec votre gestionnaire de paquets (<code>apt install ffmpeg</code>,{" "}
              <code>brew install ffmpeg</code>…), puis revérifiez.
            </p>
          )}
        </>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {status && !status.found && status.can_install && (
          <Button variant="primary" disabled={busy} onClick={() => void install()}>
            {progress
              ? `Téléchargement… ${megabytes(progress.done)}${progress.total ? ` / ${megabytes(progress.total)}` : ""}`
              : "Installer ffmpeg"}
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => void check()}>
          Revérifier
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

function since(timestampSeconds: number): string {
  const seconds = Math.max(0, Math.round(Date.now() / 1000 - timestampSeconds));
  if (seconds < 60) return "à l'instant";
  if (seconds < 3600) return `il y a ${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `il y a ${Math.round(seconds / 3600)} h`;
  return `il y a ${Math.round(seconds / 86400)} j`;
}

/**
0.8.x — Paramètres → Diffuser : diffuse l'interface du logiciel vers le navigateur
d'une télé (ou de tout appareil du réseau local). Activable et désactivable à tout
moment ; l'accès se fait avec un code à 6 chiffres affiché ici, sur le PC.
*/
export function DiffuserSection() {
  const [info, setInfo] = useState<DiffuserInfo | null>(null);
  const [devices, setDevices] = useState<DiffuserDevice[]>([]);
  const [autostart, setAutostart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [net, setNet] = useState<NetworkCheck | null>(null);
  const [fixing, setFixing] = useState(false);
  const [fixed, setFixed] = useState(false);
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
      setError("Copie impossible.");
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
      <h2>Diffuser</h2>
      <p className="avm-settings-muted">
        Affichez AetherVault Media sur votre télé : ouvrez l'adresse ci-dessous dans le navigateur
        de la télé (même réseau que ce PC) et saisissez le code. L'interface est identique à celle
        du logiciel, avec votre thème et votre profil actif. Le coffre privé n'est jamais diffusé.
        La télécommande de la télé (flèches, OK, Retour) suffit pour naviguer. Lecture directe des
        fichiers que le navigateur sait lire, et conversion automatique (remux / transcodage via
        ffmpeg) pour les autres formats (MKV, H.265/HDR, audio AC3/DTS…).
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={info !== null}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Activer Diffuser
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
        <input
          type="checkbox"
          checked={autostart}
          onChange={(e) => void changeAutostart(e.target.checked)}
        />
        Activer automatiquement au lancement du logiciel
      </label>

      {info && (
        <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
          <div style={{ background: "#fff", padding: 10, borderRadius: 12 }}>
            <QRCode value={info.url} size={148} />
          </div>
          <div style={{ minWidth: 220, flex: 1 }}>
            <p className="avm-settings-muted" style={{ margin: 0 }}>Adresse à saisir sur la télé</p>
            <p style={{ margin: "2px 0 8px", fontSize: "1.15rem", wordBreak: "break-all" }}>{info.url}</p>
            <p className="avm-settings-muted" style={{ margin: 0 }}>Code d'appairage</p>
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
                {copied ? "Adresse copiée ✓" : "Copier l'adresse"}
              </Button>
              <Button variant="secondary" onClick={() => void newCode()}>
                Nouveau code
              </Button>
            </div>
          </div>
        </div>
      )}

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
          <strong>L'interface embarquée dans ce logiciel est plus ancienne que Diffuser.</strong>{" "}
          La télé afficherait un écran de connexion inutilisable. Reconstruisez l'interface (
          <code>pnpm build</code>), puis relancez le logiciel.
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
            <strong>La télé risque de ne pas pouvoir charger la page.</strong> Votre réseau
            {net.network_name ? ` « ${net.network_name} »` : ""} est classé « Public » : le
            pare-feu Windows bloque alors les connexions entrantes. S'il s'agit de votre réseau
            personnel, passez-le en « Privé ».
          </p>
          <Button variant="primary" disabled={fixing} onClick={() => void fixNetwork()}>
            {fixing ? "En attente de l'autorisation Windows…" : "Passer ce réseau en privé"}
          </Button>
          <p className="avm-settings-muted">
            Windows demandera une autorisation administrateur. À ne faire que sur un réseau de
            confiance (domicile), jamais sur un Wi-Fi public.
          </p>
        </div>
      )}
      {info && fixed && !net?.needs_fix && (
        <p className="avm-settings-success">Réseau passé en privé ✓ — rechargez la page sur la télé.</p>
      )}

      {info && (
        <div style={{ marginTop: 16 }}>
          <h3 style={{ margin: "0 0 6px", fontSize: "1rem" }}>Appareils connectés</h3>
          {devices.length === 0 ? (
            <p className="avm-settings-muted">Aucun appareil appairé pour le moment.</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
              {devices.map((d) => (
                <li key={d.id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 180 }}>
                    <strong>{d.name}</strong> · {d.ip}
                    <span className="avm-settings-muted">
                      {" "}
                      · {d.usable ? `actif ${since(d.last_seen)}` : "inactif (un autre profil est actif sur le PC)"}
                    </span>
                  </span>
                  <Button variant="secondary" onClick={() => void disconnect(d.id)}>
                    Déconnecter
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
