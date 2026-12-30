import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  Cpu,
  Download,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { tvApi, IPTV_FR_URL, type TvChannel, type TvSource } from "../features/tv/api";
import { TvStreamGuard } from "../features/tv/TvStreamGuard";
import { ModernPageHeader } from "../components/ModernPageHeader";
import { useI18n } from "../i18n";
import "./modern-tv.css";

const LS_LAST_TV_AUTOSYNC = "avm-tv-last-autosync";
const TV_AUTOSYNC_INTERVAL_MS = 12 * 60 * 60 * 1000;

function isDiffuserClient(): boolean {
  return document.documentElement.getAttribute("data-diffuser") === "1";
}

export function TvPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const isDiffuser = isDiffuserClient();
  const [channels, setChannels] = useState<TvChannel[]>([]);
  const [sources, setSources] = useState<TvSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [group, setGroup] = useState<string | null>(null);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [importing, setImporting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthMap, setHealthMap] = useState<Record<number, "alive" | "dead">>({});
  const [msg, setMsg] = useState<string | null>(null);

  const [openForm, setOpenForm] = useState<"m3u" | "manual" | null>(null);
  const [m3uInput, setM3uInput] = useState(IPTV_FR_URL);
  const [manualName, setManualName] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [manualGroup, setManualGroup] = useState("");
  const autoSyncedRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [chList, srcList] = await Promise.all([
        tvApi.listChannels(),
        tvApi.listSources().catch(() => [] as TvSource[]),
      ]);
      setChannels(chList);
      setSources(srcList);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Synchronisation automatique des listes M3U enregistrées (toutes les 12h max).
  useEffect(() => {
    if (isDiffuser || autoSyncedRef.current || sources.length === 0) return;
    autoSyncedRef.current = true;
    try {
      const lastRaw = localStorage.getItem(LS_LAST_TV_AUTOSYNC);
      const lastMs = lastRaw ? Number(lastRaw) : 0;
      if (Number.isFinite(lastMs) && Date.now() - lastMs < TV_AUTOSYNC_INTERVAL_MS) {
        return;
      }
      localStorage.setItem(LS_LAST_TV_AUTOSYNC, String(Date.now()));
    } catch {
      return;
    }
    void tvApi
      .syncSources()
      .then((rep) => {
        if (rep.channels_added > 0 || rep.channels_updated > 0) {
          void load();
        }
      })
      .catch(() => {});
  }, [isDiffuser, sources.length, load]);

  const favoriteCount = useMemo(
    () => channels.filter((c) => c.is_favorite).length,
    [channels]
  );

  const groups = useMemo(() => {
    const s = new Set<string>();
    channels.forEach((c) => c.group_name && s.add(c.group_name));
    return [...s].sort();
  }, [channels]);

  const shown = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter((c) => {
      if (onlyFavorites && !c.is_favorite) return false;
      if (group && c.group_name !== group) return false;
      if (q) {
        const hay = `${c.name} ${c.group_name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [channels, group, onlyFavorites, searchQuery]);

  const deadIds = useMemo(
    () =>
      Object.entries(healthMap)
        .filter(([, st]) => st === "dead")
        .map(([id]) => Number(id)),
    [healthMap]
  );

  const doImport = async (source: string) => {
    setImporting(true);
    setMsg(null);
    try {
      const n = await tvApi.importM3u(source, "fr");
      setMsg(t("socialTv.tv.importedCount", { count: n }));
      setOpenForm(null);
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t("socialTv.tv.importErr"));
    } finally {
      setImporting(false);
    }
  };

  const handleImportSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = m3uInput.trim();
    if (cleaned) void doImport(cleaned);
  };

  const handleManualSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const name = manualName.trim();
    const url = manualUrl.trim();
    if (!name || !url) return;
    setMsg(null);
    try {
      await tvApi.addChannel({
        name,
        url,
        groupName: manualGroup.trim() || null,
      });
      setManualName("");
      setManualUrl("");
      setManualGroup("");
      setOpenForm(null);
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("socialTv.tv.addErr"));
    }
  };

  const handleSyncSources = async () => {
    setSyncing(true);
    setMsg(null);
    try {
      const rep = await tvApi.syncSources();
      try {
        localStorage.setItem(LS_LAST_TV_AUTOSYNC, String(Date.now()));
      } catch {
        // ignore
      }
      const base = t("socialTv.tv.syncSourcesReport", {
        checked: rep.sources_checked,
        added: rep.channels_added,
        updated: rep.channels_updated,
      });
      setMsg(
        rep.failed_sources.length > 0
          ? `${base} ${t("socialTv.tv.syncSourcesFail", { sources: rep.failed_sources.join(", ") })}`
          : base
      );
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("socialTv.tv.importErr"));
    } finally {
      setSyncing(false);
    }
  };

  const handleCheckStreams = async () => {
    if (shown.length === 0) return;
    setCheckingHealth(true);
    setMsg(null);
    try {
      const ids = shown.map((c) => c.id);
      const rep = await tvApi.checkChannels(ids);
      setHealthMap((prev) => {
        const next = { ...prev };
        for (const id of rep.alive_ids) next[id] = "alive";
        for (const id of rep.dead_ids) next[id] = "dead";
        return next;
      });
      setMsg(
        t("socialTv.tv.checkStreamsReport", {
          alive: rep.alive_ids.length,
          dead: rep.dead_ids.length,
          total: rep.checked,
        })
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : t("socialTv.tv.importErr"));
    } finally {
      setCheckingHealth(false);
    }
  };

  const handlePruneDead = async () => {
    if (deadIds.length === 0) return;
    const count = await tvApi.pruneChannels(deadIds);
    setHealthMap((prev) => {
      const next = { ...prev };
      for (const id of deadIds) delete next[id];
      return next;
    });
    setMsg(t("socialTv.tv.prunedReport", { count }));
    await load();
  };

  const toggleFavorite = async (id: number) => {
    try {
      const next = await tvApi.toggleFavorite(id);
      setChannels((prev) =>
        prev.map((c) => (c.id === id ? { ...c, is_favorite: next } : c))
      );
    } catch {
      // ignore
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
          <div className="afy-page-head__actions" style={{ flexWrap: "wrap" }}>
            <TvStreamGuard />
            {!isDiffuser && (
              <>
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
                <button
                  type="button"
                  className="afy-btn-secondary"
                  onClick={() => setOpenForm((cur) => (cur === "m3u" ? null : "m3u"))}
                >
                  <Link2 size={14} /> {t("socialTv.tv.importM3uBtn")}
                </button>
                <button
                  type="button"
                  className="afy-btn-secondary"
                  onClick={() => setOpenForm((cur) => (cur === "manual" ? null : "manual"))}
                >
                  <Plus size={14} /> {t("socialTv.tv.addChannelBtn")}
                </button>
                {sources.length > 0 && (
                  <button
                    type="button"
                    className="afy-btn-secondary"
                    disabled={syncing}
                    onClick={() => void handleSyncSources()}
                  >
                    <RefreshCw size={14} />{" "}
                    {syncing ? t("socialTv.tv.syncingSourcesBtn") : t("socialTv.tv.syncSourcesBtn")}
                  </button>
                )}
                {channels.length > 0 && (
                  <button
                    type="button"
                    className="afy-btn-secondary"
                    disabled={checkingHealth}
                    onClick={() => void handleCheckStreams()}
                  >
                    <Activity size={14} />{" "}
                    {checkingHealth ? t("socialTv.tv.checkingStreamsBtn") : t("socialTv.tv.checkStreamsBtn")}
                  </button>
                )}
                {deadIds.length > 0 && (
                  <button
                    type="button"
                    className="afy-btn-secondary"
                    style={{ borderColor: "rgba(244,63,94,.45)", color: "#fda4af" }}
                    onClick={() => void handlePruneDead()}
                  >
                    <Trash2 size={14} /> {t("socialTv.tv.pruneDeadBtn", { count: deadIds.length })}
                  </button>
                )}
                <button
                  type="button"
                  className="afy-btn-secondary"
                  onClick={() => navigate("/settings")}
                >
                  <Cpu size={14} /> {t("socialTv.tv.runtimeLinkBtn")}
                </button>
              </>
            )}
          </div>
        }
      />

      {openForm === "m3u" && !isDiffuser && (
        <form
          onSubmit={handleImportSubmit}
          style={{
            marginTop: 12,
            padding: 14,
            borderRadius: 14,
            border: "1px solid rgba(56,189,248,.28)",
            background: "rgba(15,23,42,.55)",
            display: "flex",
            gap: 10,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <input
            type="text"
            className="avm-settings-input"
            value={m3uInput}
            onChange={(e) => setM3uInput(e.target.value)}
            placeholder={t("socialTv.tv.m3uFormLabel")}
            style={{ flex: "1 1 320px" }}
          />
          <button type="submit" className="afy-btn-primary" disabled={importing}>
            {importing ? t("socialTv.tv.importing") : t("socialTv.tv.saveBtn")}
          </button>
          <button type="button" className="afy-btn-secondary" onClick={() => setOpenForm(null)}>
            {t("socialTv.tv.cancelBtn")}
          </button>
        </form>
      )}

      {openForm === "manual" && !isDiffuser && (
        <form
          onSubmit={(e) => void handleManualSubmit(e)}
          style={{
            marginTop: 12,
            padding: 14,
            borderRadius: 14,
            border: "1px solid rgba(56,189,248,.28)",
            background: "rgba(15,23,42,.55)",
            display: "flex",
            gap: 10,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <input
            type="text"
            className="avm-settings-input"
            value={manualName}
            onChange={(e) => setManualName(e.target.value)}
            placeholder={t("socialTv.tv.promptChannelName")}
            style={{ flex: "1 1 180px" }}
          />
          <input
            type="text"
            className="avm-settings-input"
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            placeholder={t("socialTv.tv.promptStreamUrl")}
            style={{ flex: "2 1 280px" }}
          />
          <input
            type="text"
            className="avm-settings-input"
            value={manualGroup}
            onChange={(e) => setManualGroup(e.target.value)}
            placeholder={t("socialTv.tv.channelFormGroupPlaceholder")}
            style={{ flex: "1 1 160px" }}
          />
          <button type="submit" className="afy-btn-primary">
            {t("socialTv.tv.saveBtn")}
          </button>
          <button type="button" className="afy-btn-secondary" onClick={() => setOpenForm(null)}>
            {t("socialTv.tv.cancelBtn")}
          </button>
        </form>
      )}

      {msg && (
        <div style={{ margin: "10px 0", fontSize: 13, color: "#bae6fd" }}>{msg}</div>
      )}

      {!isDiffuser && sources.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: "pointer", fontSize: 12, color: "#93a8af", fontWeight: 600 }}>
            {t("socialTv.tv.sourcesTitle", { count: sources.length })}
          </summary>
          <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
            {sources.map((src) => (
              <div
                key={src.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(255,255,255,0.03)",
                  border: "1px solid rgba(255,255,255,0.08)",
                  fontSize: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ color: "#eaf3f4" }}>{src.name}</strong>{" "}
                  <span style={{ color: "#93a8af" }}>
                    · {t("socialTv.tv.sourceChannelsCount", { count: src.channel_count })}
                  </span>
                  <div className="avm-mono" style={{ opacity: 0.6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {src.source}
                  </div>
                </div>
                <button
                  type="button"
                  className="afy-remove-btn"
                  style={{ position: "static", opacity: 1 }}
                  title={t("socialTv.tv.removeSourceTitle")}
                  onClick={() => void tvApi.removeSource(src.id).then(() => load())}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </details>
      )}

      {channels.length > 0 && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", paddingTop: 12 }}>
          <div
            style={{
              position: "relative",
              flex: "1 1 240px",
              maxWidth: 340,
            }}
          >
            <Search
              size={14}
              style={{
                position: "absolute",
                left: 11,
                top: "50%",
                transform: "translateY(-50%)",
                opacity: 0.55,
                pointerEvents: "none",
              }}
            />
            <input
              type="text"
              className="avm-settings-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("socialTv.tv.searchPlaceholder")}
              style={{ width: "100%", paddingLeft: 32, paddingRight: searchQuery ? 28 : 12 }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                style={{
                  position: "absolute",
                  right: 8,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "none",
                  border: "none",
                  color: "#93a8af",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="afy-chips" style={{ padding: 0 }}>
            <button
              type="button"
              className={`afy-chip${group === null && !onlyFavorites ? " afy-chip--active" : ""}`}
              onClick={() => {
                setGroup(null);
                setOnlyFavorites(false);
              }}
            >
              {t("socialTv.tv.allFilter", { count: channels.length })}
            </button>
            {favoriteCount > 0 && (
              <button
                type="button"
                className={`afy-chip${onlyFavorites ? " afy-chip--active" : ""}`}
                onClick={() => {
                  setOnlyFavorites((v) => !v);
                  setGroup(null);
                }}
              >
                ★ {t("socialTv.tv.favoritesFilter", { count: favoriteCount })}
              </button>
            )}
            {groups.map((g) => (
              <button
                key={g}
                type="button"
                className={`afy-chip${group === g ? " afy-chip--active" : ""}`}
                onClick={() => {
                  setGroup(g);
                  setOnlyFavorites(false);
                }}
              >
                {g}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && <div className="afy-loader">{t("socialTv.tv.loadingChannels")}</div>}
      {!loading && channels.length === 0 && (
        <div className="afy-empty">
          <Tv size={40} className="afy-empty__icon" />
          <div className="afy-empty__title">{t("socialTv.tv.emptyTitle")}</div>
          <div>{t("socialTv.tv.emptyDesc")}</div>
        </div>
      )}
      {!loading && shown.length > 0 && (
        <div
          className="afy-grid"
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", marginTop: 14 }}
        >
          {shown.map((c) => {
            const st = healthMap[c.id];
            return (
              <div key={c.id} className="afy-removable">
                <button
                  type="button"
                  className="afy-sub-card"
                  style={{
                    cursor: "pointer",
                    width: "100%",
                    opacity: st === "dead" ? 0.55 : 1,
                  }}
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
                      <div style={{ fontSize: 11, color: "#93a8af", marginTop: 2, display: "flex", gap: 6, alignItems: "center" }}>
                        <span>{c.group_name ?? t("socialTv.tv.uncategorized")}</span>
                        {st === "alive" && (
                          <span style={{ color: "#34d399", fontWeight: 600 }}>
                            • {t("socialTv.tv.statusOnline")}
                          </span>
                        )}
                        {st === "dead" && (
                          <span style={{ color: "#fb7185", fontWeight: 600 }}>
                            • {t("socialTv.tv.statusOffline")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </button>
                {!isDiffuser && (
                  <>
                    <button
                      type="button"
                      className="afy-remove-btn"
                      style={{
                        right: 38,
                        opacity: c.is_favorite ? 1 : undefined,
                        color: c.is_favorite ? "#fbbf24" : undefined,
                      }}
                      title={
                        c.is_favorite
                          ? t("socialTv.tv.removeFavoriteTitle")
                          : t("socialTv.tv.addFavoriteTitle")
                      }
                      onClick={() => void toggleFavorite(c.id)}
                    >
                      <Star size={14} fill={c.is_favorite ? "currentColor" : "none"} />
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
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
