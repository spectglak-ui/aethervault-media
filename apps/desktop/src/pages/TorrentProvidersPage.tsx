import { useCallback, useEffect, useState, type FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Link2,
  Magnet,
  Pencil,
  PlugZap,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import { Button, EmptyState, Modal } from "@aethervault/ui-kit";
import { ModernPageHeader, PAGE_TINTS } from "../components/ModernPageHeader";
import { TorrentProvidersWikiModal } from "../features/torrentProviders/TorrentProvidersWikiModal";
import {
  torrentProvidersApi,
  type TorrentApiConfig,
  type TorrentApiInput,
  type TorrentApiKind,
  type TorrentApiTestResult,
  type TorrentDownloadJob,
  type TorrentSearchResult,
} from "../features/torrentProviders/api";
import { useI18n } from "../i18n";
import "../features/torrentProviders/torrentProviders.css";

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return "—";
  }
  const units = ["o", "Ko", "Mo", "Go", "To"];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val.toFixed(u >= 2 ? 2 : 0)} ${units[u]}`;
}

function emptyApiDraft(): TorrentApiInput {
  return {
    id: null,
    name: "",
    kind: "decypharr",
    base_url: "http://127.0.0.1:8282",
    api_key: "",
    username: "",
    password: "",
    category: "aethervault",
    webdav_url: "",
    docs_url: "",
    enabled: true,
    is_default: false,
  };
}

export function TorrentProvidersPage() {
  const { t } = useI18n();
  const [apis, setApis] = useState<TorrentApiConfig[]>([]);
  const [downloadDir, setDownloadDir] = useState("");
  const [selectedApiId, setSelectedApiId] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<TorrentSearchResult[] | null>(null);

  const [downloads, setDownloads] = useState<TorrentDownloadJob[]>([]);
  const [testResults, setTestResults] = useState<Record<string, TorrentApiTestResult>>({});
  const [testingId, setTestingId] = useState<string | null>(null);

  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [draft, setDraft] = useState<TorrentApiInput>(emptyApiDraft);
  const [savingApi, setSavingApi] = useState(false);
  const [apiModalError, setApiModalError] = useState<string | null>(null);

  const [directModalOpen, setDirectModalOpen] = useState(false);
  const [directTitle, setDirectTitle] = useState("");
  const [directLink, setDirectLink] = useState("");
  const [directError, setDirectError] = useState<string | null>(null);
  const [wikiOpen, setWikiOpen] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [apiList, dir, jobs] = await Promise.all([
        torrentProvidersApi.listApis(),
        torrentProvidersApi.getDownloadDir(),
        torrentProvidersApi.listDownloads(),
      ]);
      setApis(apiList);
      setDownloadDir(dir);
      setDownloads(jobs);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadAll();
    let cancelled = false;
    let off: (() => void) | null = null;
    void listen<TorrentDownloadJob>("torrent:download-progress", (e) => {
      if (cancelled) return;
      const incoming = e.payload;
      setDownloads((prev) => {
        const idx = prev.findIndex((item) => item.id === incoming.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = incoming;
          return next;
        }
        return [incoming, ...prev];
      });
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else off = unlisten;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [loadAll]);

  const chooseDownloadDir = async () => {
    setGlobalError(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        defaultPath: downloadDir || undefined,
        title: t("torrentProviders.pickFolderTitle"),
      });
      if (typeof picked === "string" && picked.trim()) {
        const saved = await torrentProvidersApi.setDownloadDir(picked);
        setDownloadDir(saved);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const openAddModal = () => {
    setDraft(emptyApiDraft());
    setApiModalError(null);
    setApiModalOpen(true);
  };

  const openEditModal = (api: TorrentApiConfig) => {
    setDraft({
      id: api.id,
      name: api.name,
      kind: api.kind,
      base_url: api.base_url,
      api_key: api.api_key,
      username: api.username,
      password: api.password,
      category: api.category,
      webdav_url: api.webdav_url,
      docs_url: api.docs_url,
      enabled: api.enabled,
      is_default: api.is_default,
    });
    setApiModalError(null);
    setApiModalOpen(true);
  };

  const submitApi = async (e: FormEvent) => {
    e.preventDefault();
    setSavingApi(true);
    setApiModalError(null);
    try {
      const next = await torrentProvidersApi.upsertApi(draft);
      setApis(next);
      setApiModalOpen(false);
    } catch (err) {
      setApiModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingApi(false);
    }
  };

  const toggleApiEnabled = async (api: TorrentApiConfig) => {
    try {
      const next = await torrentProvidersApi.upsertApi({
        ...api,
        enabled: !api.enabled,
      });
      setApis(next);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteApi = async (id: string) => {
    try {
      const next = await torrentProvidersApi.deleteApi(id);
      setApis(next);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRestoreDecypharr = async () => {
    try {
      const next = await torrentProvidersApi.restoreDefaultDecypharr();
      setApis(next);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestApi = async (id: string) => {
    setTestingId(id);
    try {
      const res = await torrentProvidersApi.testApi(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          status_code: null,
          message: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const runSearch = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setSearching(true);
    setSearchError(null);
    try {
      const items = await torrentProvidersApi.search(
        query,
        selectedApiId === "all" ? null : selectedApiId
      );
      setResults(items);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const startDownloadFromResult = async (item: TorrentSearchResult) => {
    setGlobalError(null);
    try {
      await torrentProvidersApi.startDownload({
        title: item.title,
        api_id: item.api_id,
        dest_dir: downloadDir,
        download_url: item.download_url,
        magnet_url: item.magnet_url,
        torrent_url: item.torrent_url,
        info_hash: item.info_hash,
        file_name: item.file_name,
      });
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  };

  const submitDirectDownload = async (e: FormEvent) => {
    e.preventDefault();
    const raw = directLink.trim();
    if (!raw) {
      setDirectError(t("torrentProviders.directLinkRequired"));
      return;
    }
    setDirectError(null);
    const isHttpFile = /^https?:\/\//i.test(raw) && !raw.endsWith(".torrent");
    const isMagnet = raw.startsWith("magnet:");
    try {
      await torrentProvidersApi.startDownload({
        title: directTitle.trim() || "Media Torrent",
        api_id: selectedApiId === "all" ? null : selectedApiId,
        dest_dir: downloadDir,
        download_url: isHttpFile ? raw : null,
        magnet_url: isMagnet ? raw : null,
        torrent_url: !isMagnet && !isHttpFile ? raw : null,
        info_hash: null,
        file_name: directTitle.trim() || null,
      });
      setDirectModalOpen(false);
      setDirectTitle("");
      setDirectLink("");
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : String(err));
    }
  };

  const kindLabel = (kind: TorrentApiKind) => {
    if (kind === "decypharr") return "Decypharr";
    if (kind === "torznab") return "Torznab";
    return "REST JSON";
  };

  const hasDefaultDecypharr = apis.some((a) => a.id === "default-decypharr");

  return (
    <div className="avm-tp-page">
      <ModernPageHeader
        icon={<Magnet size={26} />}
        tint={PAGE_TINTS.torrentProviders}
        kicker={t("torrentProviders.kicker")}
        title={t("torrentProviders.title")}
        description={t("torrentProviders.subtitle")}
        actions={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="secondary" onClick={() => setWikiOpen(true)}>
              <BookOpen size={15} style={{ marginRight: 6 }} />
              {t("torrentProviders.wikiBtn")}
            </Button>
            <Button variant="secondary" onClick={() => setDirectModalOpen(true)}>
              <Link2 size={15} style={{ marginRight: 6 }} />
              {t("torrentProviders.directBtn")}
            </Button>
            <Button variant="primary" onClick={openAddModal}>
              <Plus size={15} style={{ marginRight: 6 }} />
              {t("torrentProviders.addApiBtn")}
            </Button>
          </div>
        }
      />

      {globalError && (
        <p className="avm-settings-error" role="alert" style={{ margin: 0 }}>
          {globalError}
        </p>
      )}

      {/* Section 1 : APIs Torrent configurées */}
      <section className="avm-tp-section">
        <div className="avm-tp-section__head">
          <h2 className="avm-tp-section__title">
            <PlugZap size={18} />
            {t("torrentProviders.apisTitle")} ({apis.length})
          </h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="ghost" onClick={() => setWikiOpen(true)}>
              <BookOpen size={14} style={{ marginRight: 6 }} />
              {t("torrentProviders.wikiBtn")}
            </Button>
            {!hasDefaultDecypharr && (
              <Button variant="secondary" onClick={() => void handleRestoreDecypharr()}>
                <RotateCcw size={14} style={{ marginRight: 6 }} />
                {t("torrentProviders.restoreDecypharrBtn")}
              </Button>
            )}
            <Button variant="secondary" onClick={openAddModal}>
              <Plus size={14} style={{ marginRight: 6 }} />
              {t("torrentProviders.addApiBtn")}
            </Button>
          </div>
        </div>

        <div className="avm-tp-apis-grid">
          {apis.map((api) => {
            const tr = testResults[api.id];
            return (
              <div
                key={api.id}
                className={[
                  "avm-tp-api-card",
                  api.enabled ? "avm-tp-api-card--active" : "avm-tp-api-card--disabled",
                ].join(" ")}
              >
                <div className="avm-tp-api-card__top">
                  <div>
                    <div className="avm-tp-api-card__name">
                      <span>{api.name}</span>
                      <span className="avm-tp-pill avm-tp-pill--blue">
                        {kindLabel(api.kind)}
                      </span>
                      {api.is_default && (
                        <span className="avm-tp-pill avm-tp-pill--emerald">
                          {t("torrentProviders.defaultBadge")}
                        </span>
                      )}
                    </div>
                    <div className="avm-tp-api-card__url">{api.base_url}</div>
                    {api.kind === "decypharr" && (
                      <div className="avm-settings-muted" style={{ fontSize: "0.76rem", marginTop: 4 }}>
                        {t("torrentProviders.decypharrServiceNote")}
                      </div>
                    )}
                  </div>
                  <input
                    type="checkbox"
                    checked={api.enabled}
                    onChange={() => void toggleApiEnabled(api)}
                    aria-label={t("torrentProviders.toggleApiAria", { name: api.name })}
                  />
                </div>

                {tr && (
                  <div
                    className={`avm-tp-pill ${tr.ok ? "avm-tp-pill--emerald" : "avm-tp-pill--danger"}`}
                    style={{ width: "fit-content", maxWidth: "100%", whiteSpace: "normal", borderRadius: 10, padding: "4px 10px" }}
                  >
                    {tr.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                    <span>{tr.message}</span>
                  </div>
                )}

                <div className="avm-tp-api-card__actions">
                  <Button
                    variant="secondary"
                    disabled={testingId === api.id}
                    onClick={() => void handleTestApi(api.id)}
                  >
                    {testingId === api.id
                      ? t("torrentProviders.testingBtn")
                      : t("torrentProviders.testBtn")}
                  </Button>
                  <Button variant="secondary" onClick={() => openEditModal(api)}>
                    <Pencil size={13} style={{ marginRight: 5 }} />
                    {t("torrentProviders.editBtn")}
                  </Button>
                  {api.docs_url && (
                    <Button
                      variant="ghost"
                      onClick={() => void openUrl(api.docs_url)}
                      title={api.docs_url}
                    >
                      <ExternalLink size={13} style={{ marginRight: 5 }} />
                      GitHub
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => void handleDeleteApi(api.id)}
                    aria-label={t("common.delete")}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2 : Dossier disque + Recherche de médias Torrent */}
      <section className="avm-tp-section">
        <div className="avm-tp-section__head">
          <h2 className="avm-tp-section__title">
            <Search size={18} />
            {t("torrentProviders.searchTitle")}
          </h2>
        </div>

        <div className="avm-tp-dest-bar">
          <div className="avm-tp-dest-bar__path">
            <HardDrive size={16} style={{ color: "#10b981", flexShrink: 0 }} />
            <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>
              {t("torrentProviders.diskFolderLabel")} :
            </span>
            <span className="avm-mono" style={{ fontSize: "0.84rem", opacity: 0.9 }}>
              {downloadDir || "—"}
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="secondary" onClick={() => void chooseDownloadDir()}>
              <FolderOpen size={14} style={{ marginRight: 6 }} />
              {t("torrentProviders.chooseFolderBtn")}
            </Button>
            {downloadDir && (
              <Button
                variant="ghost"
                onClick={() => void torrentProvidersApi.openFolder(downloadDir)}
              >
                {t("torrentProviders.openFolderBtn")}
              </Button>
            )}
          </div>
        </div>

        <form className="avm-tp-search-row" onSubmit={(e) => void runSearch(e)}>
          <input
            type="text"
            className="avm-settings-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("torrentProviders.searchPlaceholder")}
            style={{ flex: "1 1 280px" }}
          />
          <select
            className="avm-settings-input"
            value={selectedApiId}
            onChange={(e) => setSelectedApiId(e.target.value)}
          >
            <option value="all">{t("torrentProviders.allActiveApis")}</option>
            {apis
              .filter((a) => a.enabled)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <Button type="submit" variant="primary" disabled={searching}>
            <Search size={14} style={{ marginRight: 6 }} />
            {searching
              ? t("torrentProviders.searchingBtn")
              : t("torrentProviders.searchBtn")}
          </Button>
        </form>

        {searchError && (
          <p className="avm-settings-error" role="alert" style={{ marginTop: 12 }}>
            {searchError}
          </p>
        )}

        {results !== null && results.length === 0 && !searchError && (
          <div style={{ marginTop: 16 }}>
            <EmptyState
              icon={<Magnet size={28} />}
              title={t("torrentProviders.noResultsTitle")}
              description={t("torrentProviders.noResultsDesc")}
            />
          </div>
        )}

        {results && results.length > 0 && (
          <div className="avm-tp-results">
            {results.map((item) => (
              <div key={item.id} className="avm-tp-result">
                <div className="avm-tp-result__main">
                  <div className="avm-tp-result__title">{item.title}</div>
                  <div className="avm-tp-result__meta">
                    <span className="avm-tp-pill avm-tp-pill--blue">{item.api_name}</span>
                    {item.source_status && (
                      <span className="avm-tp-pill avm-tp-pill--emerald">
                        {item.source_status}
                      </span>
                    )}
                    {item.category && <span className="avm-tp-pill">{item.category}</span>}
                    {item.size_bytes !== null && (
                      <span className="avm-tp-pill">{formatBytes(item.size_bytes)}</span>
                    )}
                    {item.seeders !== null && (
                      <span className="avm-tp-pill avm-tp-pill--emerald">
                        ↑ {item.seeders}
                      </span>
                    )}
                    {item.leechers !== null && (
                      <span className="avm-tp-pill">↓ {item.leechers}</span>
                    )}
                  </div>
                </div>
                <Button
                  variant="primary"
                  onClick={() => void startDownloadFromResult(item)}
                >
                  <Download size={14} style={{ marginRight: 6 }} />
                  {t("torrentProviders.downloadToDiskBtn")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 3 : Téléchargements sur disque */}
      <section className="avm-tp-section">
        <div className="avm-tp-section__head">
          <h2 className="avm-tp-section__title">
            <Download size={18} />
            {t("torrentProviders.downloadsTitle")} ({downloads.length})
          </h2>
          {downloads.length > 0 && (
            <Button
              variant="secondary"
              onClick={() => {
                void torrentProvidersApi.clearFinishedDownloads().then(loadAll);
              }}
            >
              {t("torrentProviders.clearFinishedBtn")}
            </Button>
          )}
        </div>

        {downloads.length === 0 ? (
          <p className="avm-settings-muted" style={{ margin: 0 }}>
            {t("torrentProviders.noDownloads")}
          </p>
        ) : (
          <div className="avm-tp-downloads">
            {downloads.map((job) => {
              const pct =
                job.total_bytes && job.total_bytes > 0
                  ? Math.min(100, Math.round((job.downloaded_bytes / job.total_bytes) * 100))
                  : job.status === "completed"
                    ? 100
                    : 0;
              const pillClass =
                job.status === "completed"
                  ? "avm-tp-pill--emerald"
                  : job.status === "failed" || job.status === "cancelled"
                    ? "avm-tp-pill--danger"
                    : "avm-tp-pill--warn";

              return (
                <div key={job.id} className="avm-tp-dl">
                  <div className="avm-tp-dl__head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: "0.94rem", wordBreak: "break-word" }}>
                        {job.file_name || job.title}
                      </div>
                      <div className="avm-settings-muted" style={{ fontSize: "0.8rem" }}>
                        {job.message ?? job.dest_dir}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <span className={`avm-tp-pill ${pillClass}`}>{job.status}</span>
                      {(job.status === "downloading" ||
                        job.status === "resolving_decypharr" ||
                        job.status === "queued") && (
                        <Button
                          variant="secondary"
                          onClick={() => void torrentProvidersApi.cancelDownload(job.id)}
                        >
                          {t("common.cancel")}
                        </Button>
                      )}
                      {job.status === "completed" && (
                        <Button
                          variant="secondary"
                          onClick={() => void torrentProvidersApi.openFolder(job.dest_dir)}
                        >
                          <FolderOpen size={13} style={{ marginRight: 5 }} />
                          {t("torrentProviders.openFolderBtn")}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="avm-tp-dl__track">
                    <div className="avm-tp-dl__bar" style={{ width: `${pct}%` }} />
                  </div>
                  <div
                    className="avm-settings-muted"
                    style={{ display: "flex", justifyContent: "space-between", fontSize: "0.78rem" }}
                  >
                    <span>
                      {formatBytes(job.downloaded_bytes)}
                      {job.total_bytes ? ` / ${formatBytes(job.total_bytes)} (${pct}%)` : ""}
                    </span>
                    <span>
                      {job.speed_bps > 0 ? `${formatBytes(job.speed_bps)}/s` : job.dest_dir}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Modal Ajouter / Modifier une API */}
      <Modal
        open={apiModalOpen}
        title={draft.id ? t("torrentProviders.editApiModalTitle") : t("torrentProviders.addApiModalTitle")}
        onClose={() => setApiModalOpen(false)}
      >
        <form className="avm-tp-form" onSubmit={(e) => void submitApi(e)}>
          {!draft.id && (
            <div className="avm-tp-field">
              <label>{t("torrentProviders.presetLabel")}</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setDraft({
                      ...emptyApiDraft(),
                      name: "Decypharr",
                      kind: "decypharr",
                      base_url: "http://127.0.0.1:8282",
                      docs_url: "https://github.com/sirrobot01/decypharr",
                    })
                  }
                >
                  {t("torrentProviders.presetDecypharr")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setDraft({
                      ...emptyApiDraft(),
                      name: "Prowlarr / Jackett",
                      kind: "torznab",
                      base_url: "http://127.0.0.1:9696/1/api",
                      category: "",
                    })
                  }
                >
                  {t("torrentProviders.presetTorznab")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setDraft({
                      ...emptyApiDraft(),
                      name: "APIBay",
                      kind: "json_rest",
                      base_url: "https://apibay.org/q.php?q={query}",
                      category: "",
                    })
                  }
                >
                  {t("torrentProviders.presetApibay")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setDraft({
                      ...emptyApiDraft(),
                      name: "",
                      kind: "json_rest",
                      base_url: "https://",
                      category: "",
                    })
                  }
                >
                  {t("torrentProviders.presetCustomJson")}
                </Button>
              </div>
            </div>
          )}
          <div className="avm-tp-form-grid">
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldName")}</label>
              <input
                type="text"
                className="avm-settings-input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Decypharr / Prowlarr / Jackett…"
                required
              />
            </div>
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldKind")}</label>
              <select
                className="avm-settings-input"
                value={draft.kind}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    kind: e.target.value as TorrentApiKind,
                  })
                }
              >
                <option value="decypharr">Decypharr (sirrobot01/decypharr)</option>
                <option value="torznab">Torznab (Jackett / Prowlarr)</option>
                <option value="json_rest">API JSON REST ({`{query}`})</option>
              </select>
            </div>
          </div>

          <div className="avm-tp-field">
            <label>{t("torrentProviders.fieldBaseUrl")}</label>
            <input
              type="text"
              className="avm-settings-input"
              value={draft.base_url}
              onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
              placeholder={
                draft.kind === "decypharr"
                  ? "http://127.0.0.1:8282"
                  : draft.kind === "torznab"
                    ? "http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab"
                    : "https://mon-api.exemple/search?q={query}"
              }
              required
            />
          </div>

          <div className="avm-tp-form-grid">
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldApiKey")}</label>
              <input
                type="password"
                className="avm-settings-input"
                value={draft.api_key}
                onChange={(e) => setDraft({ ...draft, api_key: e.target.value })}
                placeholder={t("common.optional")}
              />
            </div>
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldCategory")}</label>
              <input
                type="text"
                className="avm-settings-input"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                placeholder="aethervault"
              />
            </div>
          </div>

          <div className="avm-tp-form-grid">
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldUsername")}</label>
              <input
                type="text"
                className="avm-settings-input"
                value={draft.username}
                onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                placeholder={t("common.optional")}
              />
            </div>
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldPassword")}</label>
              <input
                type="password"
                className="avm-settings-input"
                value={draft.password}
                onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                placeholder={t("common.optional")}
              />
            </div>
          </div>

          {draft.kind === "decypharr" && (
            <div className="avm-tp-field">
              <label>{t("torrentProviders.fieldWebdavUrl")}</label>
              <input
                type="text"
                className="avm-settings-input"
                value={draft.webdav_url}
                onChange={(e) => setDraft({ ...draft, webdav_url: e.target.value })}
                placeholder="http://127.0.0.1:8282/webdav (optionnel)"
              />
            </div>
          )}

          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "0.86rem" }}>
            <input
              type="checkbox"
              checked={draft.is_default}
              onChange={(e) => setDraft({ ...draft, is_default: e.target.checked })}
            />
            {t("torrentProviders.fieldIsDefault")}
          </label>

          {apiModalError && <p className="avm-settings-error">{apiModalError}</p>}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button type="button" variant="secondary" onClick={() => setApiModalOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={savingApi}>
              {savingApi ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal Lien direct / Magnet */}
      <Modal
        open={directModalOpen}
        title={t("torrentProviders.directModalTitle")}
        onClose={() => setDirectModalOpen(false)}
      >
        <form className="avm-tp-form" onSubmit={(e) => void submitDirectDownload(e)}>
          <div className="avm-tp-field">
            <label>{t("torrentProviders.directTitleLabel")}</label>
            <input
              type="text"
              className="avm-settings-input"
              value={directTitle}
              onChange={(e) => setDirectTitle(e.target.value)}
              placeholder="Ex. Mon Film (2024)"
            />
          </div>
          <div className="avm-tp-field">
            <label>{t("torrentProviders.directLinkLabel")}</label>
            <input
              type="text"
              className="avm-settings-input"
              value={directLink}
              onChange={(e) => setDirectLink(e.target.value)}
              placeholder="magnet:?xt=urn:btih:... ou https://..."
              required
            />
          </div>
          {directError && <p className="avm-settings-error">{directError}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button type="button" variant="secondary" onClick={() => setDirectModalOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary">
              <Download size={14} style={{ marginRight: 6 }} />
              {t("torrentProviders.downloadToDiskBtn")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Doc / Wiki débutant */}
      <TorrentProvidersWikiModal
        open={wikiOpen}
        onClose={() => setWikiOpen(false)}
      />
    </div>
  );
}
