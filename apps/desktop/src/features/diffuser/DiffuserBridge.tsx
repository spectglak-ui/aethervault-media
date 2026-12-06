import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Seules les préférences d'interface du logiciel sont relayées vers la télé. */
function collectInterfacePrefs(): Record<string, string> {
  const prefs: Record<string, string> = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (!key) continue;
    const lower = key.toLowerCase();
    if (!(lower.startsWith("avm-") || lower.startsWith("avm.") || lower.startsWith("aethervault:"))) continue;
    const value = window.localStorage.getItem(key);
    if (value !== null) prefs[key] = value;
  }
  return prefs;
}

/**
0.8.x — Diffuser : tant que le serveur tourne, envoie au Rust les préférences
d'interface du PC (thème, barre latérale, sons…) pour que la télé affiche la même
interface. Montée une seule fois dans la fenêtre principale ; inactive sur la télé.
*/
export function DiffuserBridge() {
  useEffect(() => {
    if (document.documentElement.getAttribute("data-diffuser") === "1") return;
    let last = "";
    let stopped = false;
    const tick = async () => {
      try {
        const status = await invoke<unknown>("diffuser_status");
        if (stopped) return;
        if (!status) {
          last = ""; // le prochain démarrage repart d'un serveur vide
          return;
        }
        const raw = JSON.stringify(collectInterfacePrefs());
        if (raw !== last) {
          await invoke("diffuser_sync_prefs", { prefs: raw });
          last = raw;
        }
      } catch {
        /* Diffuser inactif ou indisponible : rien à relayer */
      }
    };
    void tick();
    const onLocaleChanged = () => void tick();
    window.addEventListener("avm-locale-changed", onLocaleChanged);
    const id = window.setInterval(() => void tick(), 10000);
    return () => {
      stopped = true;
      window.removeEventListener("avm-locale-changed", onLocaleChanged);
      window.clearInterval(id);
    };
  }, []);
  return null;
}
