import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import {
  Check, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Eye, EyeOff,
  GripVertical, KeyRound, Link2, Lock, Mail, Pencil, Plus, RotateCcw, Search,
  Star, Trash2, Upload, User, X,
} from "lucide-react";
import { ModernPageHeader } from "../components/ModernPageHeader";
import {
  PROVIDER_CATEGORIES, addProvider, brandColor, copyText, exportProvidersJson,
  getProviders, importProvidersJson, insertProviderAt, moveProvider, moveProviderBy,
  openExternal, providerHost, removeProvider, restoreDefaults, subscribeProviders,
  updateProvider, withProtocol, type ProviderCategory, type ProviderEntry,
} from "../features/providers/api";
import { ProviderIcon } from "../features/providers/ProviderIcon";
import { useI18n } from "../i18n";
import "../features/providers/providers.css";

type SortKey = "manual" | "name" | "recent" | "category";
const SORT_KEYS: SortKey[] = ["manual", "name", "recent", "category"];
const SORT_LABEL_KEYS: Record<
  SortKey,
  "socialTv.providers.sortManual" | "socialTv.providers.sortName" | "socialTv.providers.sortRecent" | "socialTv.providers.sortCategory"
> = {
  manual: "socialTv.providers.sortManual",
  name: "socialTv.providers.sortName",
  recent: "socialTv.providers.sortRecent",
  category: "socialTv.providers.sortCategory",
};
const CATEGORY_LABEL_KEYS: Record<
  ProviderCategory,
  | "socialTv.providers.catStreaming"
  | "socialTv.providers.catAnime"
  | "socialTv.providers.catTv"
  | "socialTv.providers.catMusic"
  | "socialTv.providers.catDownload"
  | "socialTv.providers.catOther"
> = {
  streaming: "socialTv.providers.catStreaming",
  anime: "socialTv.providers.catAnime",
  tv: "socialTv.providers.catTv",
  music: "socialTv.providers.catMusic",
  download: "socialTv.providers.catDownload",
  other: "socialTv.providers.catOther",
};
const SWATCHES = ["#7c5cff", "#00c2ff", "#ff4d6d", "#1db954", "#f5a623", "#ff6600", "#e8365d", "#36e86d"];

interface Toast { msg: string; undo?: { entry: ProviderEntry; index: number } }

function blankDraft(): ProviderEntry {
  return {
    id: "", name: "", url: "", category: "streaming", color: "#7c5cff",
    username: "", email: "", password: "", notes: "", createdAt: 0,
  };
}

/** Champ d'identifiant avec copie rapide (retour visuel ✓ pendant 1,4 s). */
function CredRow({
  icon, label, value, secret, revealed, onReveal, onCopied,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  secret?: boolean;
  revealed?: boolean;
  onReveal?: () => void;
  onCopied: (ok: boolean, label: string) => void;
}) {
  const { t } = useI18n();
  const [ok, setOk] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  const copy = async () => {
    const success = await copyText(value);
    onCopied(success, label);
    if (success) {
      setOk(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setOk(false), 1400);
    }
  };
  return (
    <div className="avm-pv-cred">
      {icon}
      <span className="avm-pv-cred__label">{label}</span>
      <span className="avm-pv-cred__value" title={secret && !revealed ? undefined : value}>
        {secret && !revealed ? "••••••••••" : value}
      </span>
      {secret && onReveal && (
        <button type="button" className="avm-pv-eye" onClick={onReveal}
          aria-label={revealed ? t("socialTv.providers.hidePasswordAria") : t("socialTv.providers.showPasswordAria")}>
          {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      )}
      <button type="button" className={`avm-pv-copy${ok ? " avm-pv-copy--ok" : ""}`} onClick={() => void copy()}>
        {ok ? <Check size={12} /> : <Copy size={12} />}{" "}
        {ok ? t("socialTv.providers.copiedBtn") : t("socialTv.providers.copyBtn")}
      </button>
    </div>
  );
}

/**
0.8.0 — Page « Fournisseurs » : bibliothèque personnalisable de liens
vers les fournisseurs de médias, avec identifiants optionnels copiables
en un clic, ouverture dans le navigateur par défaut, recherche, filtres,
tri, réordonnancement (glisser-déposer + flèches ↑↓), export/import JSON
et restauration des liens par défaut.
0.8.x — badge « Recommandé » (Loadix en tête par défaut) ; l'ordre de la
liste est VOTRE ordre : l'Accueil affiche les 5 premiers de cet ordre.
*/
export function ProvidersPage() {
  const { locale, t } = useI18n();
  const [providers, setProviders] = useState<ProviderEntry[]>(() => getProviders());
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<"all" | ProviderCategory>("all");
  const [sort, setSort] = useState<SortKey>("manual");
  const [draft, setDraft] = useState<ProviderEntry | null>(null);
  const [draftIsNew, setDraftIsNew] = useState(false);
  const [draftReveal, setDraftReveal] = useState(false);
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => setProviders(getProviders());
  useEffect(() => subscribeProviders(refresh), []);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const showToast = (t: Toast, ms = 2400) => {
    setToast(t);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ms);
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = providers.filter((p) => {
      if (cat !== "all" && p.category !== cat) return false;
      if (!q) return true;
      return [p.name, providerHost(p.url), p.username, p.email, p.notes]
        .join(" ").toLowerCase().includes(q);
    });
    if (sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name, locale));
    else if (sort === "recent") list = [...list].sort((a, b) => b.createdAt - a.createdAt);
    else if (sort === "category") {
      const order = PROVIDER_CATEGORIES.map((c) => c.key);
      list = [...list].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.name.localeCompare(b.name, locale));
    }
    return list;
  }, [providers, query, cat, sort, locale]);

  const withCreds = providers.filter((p) => p.username || p.email || p.password).length;
  const canDrag = sort === "manual" && cat === "all" && !query.trim();

  const openDraft = (entry?: ProviderEntry) => {
    setDraft(entry ? { ...entry } : blankDraft());
    setDraftIsNew(!entry);
    setDraftReveal(false);
  };
  const saveDraft = () => {
    if (!draft || !draft.name.trim() || !draft.url.trim()) return;
    const payload = { ...draft, name: draft.name.trim(), url: withProtocol(draft.url) };
    if (draftIsNew) {
      const { id: _id, createdAt: _c, ...rest } = payload;
      addProvider(rest);
      showToast({ msg: t("socialTv.providers.addedToast", { name: payload.name }) });
    } else {
      updateProvider(payload.id, payload);
      showToast({ msg: t("socialTv.providers.updatedToast", { name: payload.name }) });
    }
    setDraft(null);
    refresh();
  };
  const doDelete = (entry: ProviderEntry) => {
    const removed = removeProvider(entry.id);
    refresh();
    if (removed) {
      showToast({ msg: t("socialTv.providers.deletedToast", { name: entry.name }), undo: removed }, 6000);
    }
  };
  const undoDelete = () => {
    if (toast?.undo) {
      insertProviderAt(toast.undo.entry, toast.undo.index);
      refresh();
    }
    setToast(null);
  };
  const onCopied = (ok: boolean, label: string) =>
    showToast({
      msg: ok ? t("socialTv.providers.copiedToast", { label }) : t("socialTv.providers.copyFailedToast"),
    });

  const onDrop = (e: DragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    if (dragId && dragId !== targetId) { moveProvider(dragId, targetId); refresh(); }
    setDragId(null); setOverId(null);
  };

  const doExport = () => {
    const blob = new Blob([exportProvidersJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aethervault-fournisseurs.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast({ msg: t("socialTv.providers.exportedToast") });
  };
  const doImport = async (file: File) => {
    try {
      const n = importProvidersJson(await file.text());
      refresh();
      showToast({ msg: t("socialTv.providers.importedToast", { count: n }) });
    } catch (err) {
      showToast({ msg: err instanceof Error ? err.message : t("socialTv.providers.importErr") }, 4000);
    }
  };

  return (
    <div className="avm-pv">
      <ModernPageHeader
        icon={<Link2 size={26} />}
        tint="0, 194, 255"
        kicker={t("socialTv.providers.kicker")}
        title={t("socialTv.providers.title")}
        description={t("socialTv.providers.description")}
      />

      <div className="avm-pv-bar">
        <div className="avm-pv-search">
          <Search size={15} />
          <input type="search" placeholder={t("socialTv.providers.searchPlaceholder")}
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="avm-pv-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label={t("socialTv.providers.sortAria")}>
          {SORT_KEYS.map((k) => <option key={k} value={k}>{t(SORT_LABEL_KEYS[k])}</option>)}
        </select>
        <button className="avm-pv-btn avm-pv-btn--primary" onClick={() => openDraft()}>
          <Plus size={14} /> {t("socialTv.providers.addBtn")}
        </button>
        <button className="avm-pv-btn avm-pv-btn--ghost avm-pv-btn--small" onClick={doExport} title={t("socialTv.providers.exportTitle")}>
          <Download size={13} /> {t("socialTv.providers.exportBtn")}
        </button>
        <button className="avm-pv-btn avm-pv-btn--ghost avm-pv-btn--small" onClick={() => fileRef.current?.click()} title={t("socialTv.providers.importTitle")}>
          <Upload size={13} /> {t("socialTv.providers.importBtn")}
        </button>
        <button className="avm-pv-btn avm-pv-btn--ghost avm-pv-btn--small"
          onClick={() => {
            const n = restoreDefaults();
            refresh();
            showToast({
              msg: n > 0
                ? t("socialTv.providers.defaultsRestored", { count: n })
                : t("socialTv.providers.defaultsAlreadyPresent"),
            });
          }}
          title={t("socialTv.providers.defaultsTitle")}>
          <RotateCcw size={13} /> {t("socialTv.providers.defaultsBtn")}
        </button>
        <input ref={fileRef} type="file" accept=".json,application/json" className="avm-visually-hidden"
          style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }} />
      </div>

      <div className="avm-pv-chips" role="group" aria-label={t("socialTv.providers.filterAria")}>
        <button className={`avm-pv-chip${cat === "all" ? " avm-pv-chip--on" : ""}`} onClick={() => setCat("all")}>
          {t("socialTv.providers.allFilter")}
        </button>
        {PROVIDER_CATEGORIES.map((c) => (
          <button key={c.key} className={`avm-pv-chip${cat === c.key ? " avm-pv-chip--on" : ""}`} onClick={() => setCat(c.key)}>
            {t(CATEGORY_LABEL_KEYS[c.key])}
          </button>
        ))}
      </div>

      <p className="avm-pv-stats">
        <strong>{providers.length}</strong>{" "}
        {t(providers.length > 1 ? "socialTv.providers.statProviderMany" : "socialTv.providers.statProviderOne")} ·
        <strong>{withCreds}</strong> {t("socialTv.providers.statWithCreds")} ·
        {canDrag ? t("socialTv.providers.statCanDrag") : t("socialTv.providers.statSorted")}
      </p>

      {providers.length === 0 ? (
        <div className="avm-pv-empty">
          <Link2 size={30} />
          <strong>{t("socialTv.providers.emptyTitle")}</strong>
          <span>{t("socialTv.providers.emptyDesc")}</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="avm-pv-btn avm-pv-btn--primary" onClick={() => openDraft()}>
              <Plus size={14} /> {t("socialTv.providers.emptyAddBtn")}
            </button>
            <button className="avm-pv-btn" onClick={() => { restoreDefaults(); refresh(); }}>
              <RotateCcw size={13} /> {t("socialTv.providers.emptyDefaultsBtn")}
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="avm-pv-empty">
          <Search size={26} />
          <strong>{t("socialTv.providers.noResultTitle")}</strong>
          <span>{t("socialTv.providers.noResultDesc")}</span>
          <button className="avm-pv-btn" onClick={() => { setQuery(""); setCat("all"); }}>
            {t("socialTv.providers.resetFiltersBtn")}
          </button>
        </div>
      ) : (
        <div className="avm-pv-grid">
          {visible.map((p) => {
            const hasCreds = Boolean(p.username || p.email || p.password);
            return (
              <div
                key={p.id}
                className={`avm-pv-card${overId === p.id ? " avm-pv-card--over" : ""}${dragId === p.id ? " avm-pv-card--drag" : ""}`}
                style={{ "--pv-color": p.color } as CSSProperties}
                draggable={canDrag}
                onDragStart={() => setDragId(p.id)}
                onDragEnd={() => { setDragId(null); setOverId(null); }}
                onDragOver={(e) => { if (canDrag && dragId) { e.preventDefault(); setOverId(p.id); } }}
                onDragLeave={() => setOverId((o) => (o === p.id ? null : o))}
                onDrop={(e) => onDrop(e, p.id)}
              >
                <div className="avm-pv-card__head">
                  <ProviderIcon entry={p} size={44} />
                  <div className="avm-pv-card__titles">
                    <strong>{p.name}</strong>
                    <small>{providerHost(p.url)}</small>
                  </div>
                  <span className="avm-pv-badge">
                    {t(CATEGORY_LABEL_KEYS[p.category] ?? "socialTv.providers.catOther")}
                  </span>
                  {p.recommended && (
                    <span className="avm-pv-reco" title={t("socialTv.providers.recommendedTitle")}>
                      <Star size={10} /> {t("socialTv.providers.recommendedBadge")}
                    </span>
                  )}
                  {canDrag && (
                    <span className="avm-pv-grip" title={t("socialTv.providers.dragReorderTitle")}>
                      <GripVertical size={15} />
                    </span>
                  )}
                </div>

                {hasCreds && (
                  <div className="avm-pv-creds">
                    {p.username && (
                      <CredRow icon={<User size={13} />} label={t("socialTv.providers.credUsername")} value={p.username} onCopied={onCopied} />
                    )}
                    {p.email && (
                      <CredRow icon={<Mail size={13} />} label={t("socialTv.providers.credEmail")} value={p.email} onCopied={onCopied} />
                    )}
                    {p.password && (
                      <CredRow icon={<Lock size={13} />} label={t("socialTv.providers.credPassword")} value={p.password} secret
                        revealed={reveal[p.id] === true}
                        onReveal={() => setReveal((r) => ({ ...r, [p.id]: !r[p.id] }))}
                        onCopied={onCopied} />
                    )}
                  </div>
                )}

                {p.notes && <p className="avm-pv-card__notes">{p.notes}</p>}

                <div className="avm-pv-card__actions">
                  <button className="avm-pv-btn avm-pv-btn--primary avm-pv-btn--small"
                    onClick={() => void openExternal(p.url)} title={t("socialTv.providers.openTitle")}>
                    <ExternalLink size={13} /> {t("socialTv.providers.openBtn")}
                  </button>
                  {hasCreds && (
                    <span title={t("socialTv.providers.savedCredsTitle")} style={{ color: "var(--pv-ok)", display: "inline-flex" }}>
                      <KeyRound size={14} />
                    </span>
                  )}
                  <span className="avm-pv-move">
                    <button
                      className="avm-pv-btn avm-pv-btn--icon"
                      title={t("socialTv.providers.moveUpTitle")}
                      onClick={() => { setSort("manual"); moveProviderBy(p.id, -1); refresh(); }}
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      className="avm-pv-btn avm-pv-btn--icon"
                      title={t("socialTv.providers.moveDownTitle")}
                      onClick={() => { setSort("manual"); moveProviderBy(p.id, 1); refresh(); }}
                    >
                      <ChevronDown size={14} />
                    </button>
                  </span>
                  <button className="avm-pv-btn avm-pv-btn--icon" onClick={() => openDraft(p)}
                    aria-label={t("socialTv.providers.editAria", { name: p.name })}
                    title={t("socialTv.providers.editTitle")}>
                    <Pencil size={14} />
                  </button>
                  <button className="avm-pv-btn avm-pv-btn--icon avm-pv-btn--danger" onClick={() => doDelete(p)}
                    aria-label={t("socialTv.providers.deleteAria", { name: p.name })}
                    title={t("socialTv.providers.deleteTitle")}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="avm-pv-note">
        {t("socialTv.providers.localNote")}
      </p>

      {draft && (
        <>
          <div className="avm-pv-scrim" onClick={() => setDraft(null)} />
          <aside className="avm-pv-drawer" role="dialog" aria-modal="true"
            aria-label={draftIsNew ? t("socialTv.providers.drawerAddAria") : t("socialTv.providers.drawerEditAria")}>
            <div className="avm-pv-drawer__head">
              <ProviderIcon entry={{ name: draft.name || "?", url: draft.url || "https://exemple.com", color: draft.color }} size={34} />
              <h2>
                {draftIsNew
                  ? t("socialTv.providers.drawerNewTitle")
                  : t("socialTv.providers.drawerEditTitle", { name: draft.name })}
              </h2>
              <button className="avm-pv-btn avm-pv-btn--icon" onClick={() => setDraft(null)} aria-label={t("socialTv.providers.closeAria")}>
                <X size={15} />
              </button>
            </div>
            <div className="avm-pv-drawer__body">
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldName")}</span>
                <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={t("socialTv.providers.fieldNamePlaceholder")} />
              </label>
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldUrl")}</span>
                <input value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  onBlur={() => setDraft((d) => d ? { ...d, color: d.color === "#7c5cff" ? brandColor(d.url) : d.color } : d)}
                  placeholder={t("socialTv.providers.fieldUrlPlaceholder")} />
              </label>
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldCategory")}</span>
                <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as ProviderCategory })}>
                  {PROVIDER_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{t(CATEGORY_LABEL_KEYS[c.key])}</option>)}
                </select>
              </label>
              <div className="avm-pv-field">
                <span>{t("socialTv.providers.fieldColor")}</span>
                <div className="avm-pv-field__row">
                  <input type="color" value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                    aria-label={t("socialTv.providers.customColorAria")} />
                  <div className="avm-pv-swatches">
                    {SWATCHES.map((hex) => (
                      <button key={hex} type="button" className={`avm-pv-swatch${draft.color === hex ? " avm-pv-swatch--on" : ""}`}
                        style={{ background: hex }} onClick={() => setDraft({ ...draft, color: hex })}
                        aria-label={t("socialTv.providers.colorHexAria", { hex })} />
                    ))}
                  </div>
                </div>
              </div>
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldUsername")}</span>
                <input value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                  placeholder={t("socialTv.providers.fieldUsernamePlaceholder")} autoComplete="off" />
              </label>
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldEmail")}</span>
                <input type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  placeholder={t("socialTv.providers.fieldEmailPlaceholder")} autoComplete="off" />
              </label>
              <div className="avm-pv-field">
                <span>{t("socialTv.providers.fieldPassword")}</span>
                <div className="avm-pv-field__row">
                  <input type={draftReveal ? "text" : "password"} value={draft.password}
                    onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                    placeholder="••••••••" autoComplete="new-password" style={{ flex: 1 }} />
                  <button type="button" className="avm-pv-eye" onClick={() => setDraftReveal((v) => !v)}
                    aria-label={draftReveal ? t("socialTv.providers.hideAria") : t("socialTv.providers.showAria")}>
                    {draftReveal ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>
              <label className="avm-pv-field">
                <span>{t("socialTv.providers.fieldNotes")}</span>
                <textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  placeholder={t("socialTv.providers.fieldNotesPlaceholder")} />
              </label>
              <p className="avm-pv-drawer__hint">
                <KeyRound size={13} />
                {t("socialTv.providers.drawerHint")}
              </p>
            </div>
            <div className="avm-pv-drawer__foot">
              <button className="avm-pv-btn avm-pv-btn--ghost" onClick={() => setDraft(null)}>
                {t("socialTv.providers.cancelBtn")}
              </button>
              <button className="avm-pv-btn avm-pv-btn--primary" disabled={!draft.name.trim() || !draft.url.trim()} onClick={saveDraft}>
                <Check size={14} /> {draftIsNew ? t("socialTv.providers.addBtn") : t("socialTv.providers.saveBtn")}
              </button>
            </div>
          </aside>
        </>
      )}

      {toast && (
        <div className="avm-pv-toast" role="status">
          <span>{toast.msg}</span>
          {toast.undo && <button onClick={undoDelete}>{t("socialTv.providers.undoBtn")}</button>}
        </div>
      )}
    </div>
  );
}