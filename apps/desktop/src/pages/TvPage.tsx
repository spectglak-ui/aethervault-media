import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Tv, Plus, Link2, Trash2, Download } from "lucide-react";
import { tvApi, IPTV_FR_URL, type TvChannel } from "../features/tv/api";
import { TvStreamGuard } from "../features/tv/TvStreamGuard";
import { ModernPageHeader } from "../components/ModernPageHeader";
import { useI18n } from "../i18n";
import "./modern-tv.css";

export function TvPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [channels, setChannels] = useState<TvChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [group, setGroup] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setChannels(await tvApi.listChannels());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const s = new Set<string>();
    channels.forEach((c) => c.group_name && s.add(c.group_name));
    return [...s].sort();
  }, [channels]);

  const shown = useMemo(
    () => (group ? channels.filter((c) => c.group_name === group) : channels),
    [channels, group]
  );

  const doImport = async (source: string) => {
    setImporting(true);
    setMsg(null);
    try {
      const n = await tvApi.importM3u(source, "fr");
      setMsg(t("socialTv.tv.importedCount", { count: n }));
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t("socialTv.tv.importErr"));
    } finally {
      setImporting(false);
    }
  };

  const importPrompt = async () => {
    const src = window.prompt(t("socialTv.tv.promptM3u"), IPTV_FR_URL);
    if (src?.trim()) await doImport(src.trim());
  };

  const addManual = async () => {
    const name = window.prompt(t("socialTv.tv.promptChannelName"));
    if (!name?.trim()) return;
    const url = window.prompt(t("socialTv.tv.promptStreamUrl"));
    if (!url?.trim()) return;
    try {
      await tvApi.addChannel({ name: name.trim(), url: url.trim() });
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t("socialTv.tv.addErr"));
    }
  };

  return (
    <div style={{ padding: "8px 24px 48px" }}>
      <ModernPageHeader
        icon={<Tv size={26} />}
        tint="56, 189, 248"
        kicker={t("socialTv.tv.kicker")}
        title={t("socialTv.tv.title")}
        description={t("socialTv.tv.description")}
        actions={
            <div className="afy-page-head__actions">
              <TvStreamGuard />
              <button
                type="button"
                className="afy-btn-primary"
                disabled={importing}
                onClick={() => void doImport(IPTV_FR_URL)}
                title={t("socialTv.tv.officialFrTitle")}
              >
                <Download size={14} />{" "}
                {importing ? t("socialTv.tv.importing") : t("socialTv.tv.officialFrBtn")}
              </button>
              <button type="button" className="afy-btn-secondary" onClick={() => void importPrompt()}>
                <Link2 size={14} /> {t("socialTv.tv.importM3uBtn")}
              </button>
              <button type="button" className="afy-btn-secondary" onClick={() => void addManual()}>
                <Plus size={14} /> {t("socialTv.tv.addChannelBtn")}
              </button>
            </div>
        }
      />
      {msg && (
        <div style={{ margin: "10px 0", fontSize: 13, color: "#93a8af" }}>{msg}</div>
      )}
      {groups.length > 0 && (
        <div className="afy-chips" style={{ padding: "12px 0" }}>
          <button
            type="button"
            className={`afy-chip${group === null ? " afy-chip--active" : ""}`}
            onClick={() => setGroup(null)}
          >
            {t("socialTv.tv.allFilter", { count: channels.length })}
          </button>
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              className={`afy-chip${group === g ? " afy-chip--active" : ""}`}
              onClick={() => setGroup(g)}
            >
              {g}
            </button>
          ))}
        </div>
      )}
      {loading && <div className="afy-loader">{t("socialTv.tv.loadingChannels")}</div>}
      {!loading && channels.length === 0 && (
        <div className="afy-empty">
          <Tv size={40} className="afy-empty__icon" />
          <div className="afy-empty__title">{t("socialTv.tv.emptyTitle")}</div>
          <div>
            {t("socialTv.tv.emptyDesc")}
          </div>
        </div>
      )}
      {!loading && shown.length > 0 && (
        <div className="afy-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
          {shown.map((c) => (
            <div key={c.id} className="afy-removable">
              <button
                type="button"
                className="afy-sub-card"
                style={{ cursor: "pointer", width: "100%" }}
                onClick={() => navigate(`/tv/watch/${c.id}`)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 12,
                      background: "rgba(255,255,255,.06)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      overflow: "hidden",
                      flexShrink: 0,
                    }}
                  >
                    {c.logo_url ? (
                      <img
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
                        }}
                        src={c.logo_url}
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "contain" }}
                      />
                    ) : (
                      <Tv size={22} style={{ color: "#93a8af" }} />
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        color: "#eaf3f4",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {c.name}
                    </div>
                    <div style={{ fontSize: 11, color: "#93a8af", marginTop: 2 }}>
                      {c.group_name ?? t("socialTv.tv.uncategorized")}
                    </div>
                  </div>
                </div>
              </button>
              <button
                type="button"
                className="afy-remove-btn"
                title={t("socialTv.tv.deleteChannelTitle")}
                onClick={() => {
                  if (window.confirm(t("socialTv.tv.deleteChannelConfirm", { name: c.name }))) {
                    void tvApi.removeChannel(c.id).then(() => load());
                  }
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}