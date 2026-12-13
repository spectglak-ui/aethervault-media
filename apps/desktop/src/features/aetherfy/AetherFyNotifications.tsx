import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Bell, X } from "lucide-react";
import { AVM_POPOVER_VARIANTS } from "../../components/motionTransitions";
import type { VaultTubeVideo } from "../vaulttube/api";
import { AFY_DATA_EVENT, loadVideoFeed } from "./aetherfyCache";
import { useI18n } from "../../i18n";

const SEEN_KEY = "afy_notif_seen_ts";
const UNSEEN_KEY = "afy_notif_unseen";

/**
 * Cloche AetherFy : liste les 5 vidéos les plus récentes des chaînes suivies
 * en s'appuyant sur le cache SWR `loadVideoFeed()` (aucune rafale IPC).
 */
export function AetherFyNotifications({ onClose }: { onClose: () => void }) {
  const { t, dateLocale } = useI18n();
  const navigate = useNavigate();
  const [items, setItems] = useState<VaultTubeVideo[]>([]);
  const [loading, setLoading] = useState(true);
  const [unseen, setUnseen] = useState(0);

  const load = useCallback(async (force = false) => {
    try {
      const feed = await loadVideoFeed(force);
      const flat = [...feed.videos].sort((a, b) => (b.added_at ?? 0) - (a.added_at ?? 0));
      setItems(flat.slice(0, 5));
      const seen = Number(localStorage.getItem(SEEN_KEY) ?? 0);
      const n = flat.filter((v) => (v.added_at ?? 0) > seen).length;
      setUnseen(n);
      // Consulter la cloche marque les notifications actuelles comme vues.
      try {
        localStorage.setItem(SEEN_KEY, String(Math.floor(Date.now() / 1000)));
        localStorage.setItem(UNSEEN_KEY, "0");
      } catch {
        /* ignore */
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const onData = () => void load(true);
    window.addEventListener(AFY_DATA_EVENT, onData);
    return () => window.removeEventListener(AFY_DATA_EVENT, onData);
  }, [load]);

  const open = (v: VaultTubeVideo) => {
    try {
      localStorage.setItem(SEEN_KEY, String(Math.floor(Date.now() / 1000)));
      localStorage.setItem(UNSEEN_KEY, "0");
    } catch {
      /* ignore */
    }
    onClose();
    navigate(`/aetherfy/watch/${v.youtube_id}`, { state: { video: v } });
  };

  return (
    <motion.div
      className="afy-panel"
      variants={AVM_POPOVER_VARIANTS}
      initial="initial"
      animate="animate"
      exit="exit"
    >
      <div className="afy-panel__head">
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Bell size={16} style={{ color: "#ff9f1c" }} /> {t("aetherfy.notifications.title")}
          {unseen > 0 && (
            <span className="afy-panel__badge">
              {t("aetherfy.notifications.unseenCount", { count: unseen })}
            </span>
          )}
        </span>
        <button
          type="button"
          className="afy-playlist__icon-btn"
          onClick={onClose}
          title={t("aetherfy.notifications.close")}
        >
          <X size={16} />
        </button>
      </div>
      {loading && items.length === 0 ? (
        <div className="afy-comments__loading">{t("aetherfy.notifications.loading")}</div>
      ) : items.length === 0 ? (
        <div className="afy-comments__empty">{t("aetherfy.notifications.empty")}</div>
      ) : (
        items.map((v) => (
          <button
            key={`${v.source}-${v.youtube_id}`}
            type="button"
            className="afy-notif-item"
            onClick={() => open(v)}
          >
            {v.thumbnail_url && <img className="afy-notif-item__thumb" src={v.thumbnail_url} alt="" />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="afy-notif-item__title">{v.title}</div>
              <div className="afy-notif-item__meta">
                {t("aetherfy.notifications.addedMeta", {
                  channel: v.channel ?? t("aetherfy.notifications.channelFallback"),
                  date: new Date((v.added_at ?? 0) * 1000).toLocaleDateString(dateLocale),
                })}
              </div>
            </div>
          </button>
        ))
      )}
    </motion.div>
  );
}
