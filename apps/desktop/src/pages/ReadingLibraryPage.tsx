import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { ModernPageHeader } from "../components/ModernPageHeader";
import "./reading-modern.css";
import { Link, useNavigate, useParams } from "react-router-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  BookOpen,
  Folder,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  readingApi,
  type ReadingBook,
  type ReadingFolder,
  type ReadingLibrary,
  type ReadingLibraryKind,
  type ReadingProgress,
  type ReadingScanSummary,
} from "../features/reading/api";
import { translate, useI18n } from "../i18n";

const KIND_LABEL_KEYS: Record<
  ReadingLibraryKind,
  "privateReading.reading.kindManga" | "privateReading.reading.kindWebtoon" | "privateReading.reading.kindBd" | "privateReading.reading.kindRoman" | "privateReading.reading.kindCustom"
> = {
  manga: "privateReading.reading.kindManga",
  webtoon: "privateReading.reading.kindWebtoon",
  bd: "privateReading.reading.kindBd",
  roman: "privateReading.reading.kindRoman",
  custom: "privateReading.reading.kindCustom",
};

function describeSummary(summary: ReadingScanSummary): string {
  const parts = [
    translate("privateReading.reading.summaryAdded", { count: summary.added }),
    translate("privateReading.reading.summaryUpdated", { count: summary.updated }),
    translate("privateReading.reading.summaryRemoved", { count: summary.removed }),
  ];
  return summary.failed > 0
    ? `${parts.join(" · ")} · ${translate("privateReading.reading.summaryIgnored", { count: summary.failed })}`
    : parts.join(" · ");
}

export function ReadingLibraryPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const libraryId = Number(id);
  const navigate = useNavigate();

  const [library, setLibrary] = useState<ReadingLibrary | null>(null);
  const [books, setBooks] = useState<ReadingBook[]>([]);
  const [folders, setFolders] = useState<ReadingFolder[]>([]);
  const [progressMap, setProgressMap] = useState<Map<number, ReadingProgress>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "reading" | "unread" | "completed">("all");
  const [sortBy, setSortBy] = useState<"title" | "recent" | "pages">("title");
  const [foldersModalOpen, setFoldersModalOpen] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [libs, bookList, folderList, progList] = await Promise.all([
        readingApi.listLibraries(),
        readingApi.listBooks(libraryId),
        readingApi.listFolders(libraryId),
        readingApi.listProgressByLibrary(libraryId).catch(() => []),
      ]);
      const found = libs.find((l) => l.id === libraryId) ?? null;
      setLibrary(found);
      setBooks(bookList);
      setFolders(folderList);
      const map = new Map<number, ReadingProgress>();
      for (const p of progList) {
        map.set(p.book_id, p);
      }
      setProgressMap(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.loadErr"));
    } finally {
      setLoading(false);
    }
  }, [libraryId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAddFolder = async () => {
    // Réutilise le sélecteur natif du projet (libraryApi.pickFolder)
    // via la commande pick_folder déjà exposée — wrapper léger inline.
    setBusy(true);
    setError(null);
    try {
      const path = (await invoke<string | null>("pick_folder")) ?? null;
      if (!path) {
        setBusy(false);
        return;
      }
      const summary = await readingApi.addFolder(libraryId, path);
      setLastSummary(describeSummary(summary));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.addFolderErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    setBusy(true);
    setError(null);
    try {
      const summary = await readingApi.scanLibrary(libraryId);
      setLastSummary(describeSummary(summary));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.scanErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (event: MouseEvent) => {
    event.stopPropagation();
    if (!library) return;
    const next = window.prompt(t("privateReading.reading.renamePrompt"), library.name);
    if (!next || next.trim() === library.name) return;
    setBusy(true);
    setError(null);
    try {
      await readingApi.renameLibrary(libraryId, next.trim());
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.renameErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (event: MouseEvent) => {
    event.stopPropagation();
    if (!library) return;
    if (!window.confirm(t("privateReading.reading.deleteConfirm", { name: library.name }))) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await readingApi.deleteLibrary(libraryId);
      navigate("/reading");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.deleteErr"));
      setBusy(false);
    }
  };

  const handleRemoveFolder = async (folder: ReadingFolder) => {
    if (!window.confirm(t("privateReading.reading.removeFolderConfirm", { path: folder.path }))) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await readingApi.removeFolder(folder.id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.reading.deleteErr"));
    } finally {
      setBusy(false);
    }
  };

  const availableBooks = useMemo(
    () => books.filter((b) => b.is_available),
    [books]
  );

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = books.filter((b) => {
      if (q && !b.title.toLowerCase().includes(q) && !b.file_name.toLowerCase().includes(q)) {
        return false;
      }
      const prog = progressMap.get(b.id);
      if (statusFilter === "reading") return Boolean(prog && !prog.completed);
      if (statusFilter === "completed") return Boolean(prog?.completed);
      if (statusFilter === "unread") return !prog;
      return true;
    });
    const sorted = [...list];
    if (sortBy === "recent") {
      sorted.sort((a, b) => b.discovered_at.localeCompare(a.discovered_at));
    } else if (sortBy === "pages") {
      sorted.sort((a, b) => b.page_count - a.page_count);
    } else {
      sorted.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));
    }
    return sorted;
  }, [books, search, statusFilter, sortBy, progressMap]);

  if (loading) {
    return <div style={styles.page}><p style={styles.muted}>{t("privateReading.reading.loading")}</p></div>;
  }
  if (!library) {
    return (
      <div style={styles.page}>
        <p style={styles.error}>{t("privateReading.reading.libNotFound")}</p>
        <Link to="/reading" style={styles.backLink}>{t("privateReading.reading.backToReading")}</Link>
      </div>
    );
  }

  const accent = library.accent_color ?? "#7c5cff";
  const kindKey = KIND_LABEL_KEYS[library.kind as ReadingLibraryKind];
  const kindLabel = kindKey ? t(kindKey) : library.kind;

  return (
    <div style={styles.page}>
      {/* Fil d'Ariane */}
      <nav style={styles.crumb}>
        <Link to="/reading" style={styles.crumbLink}>
          <ArrowLeft size={14} />
          <span>{t("privateReading.reading.title")}</span>
        </Link>
        <span style={styles.crumbSep}>/</span>
        <span style={styles.crumbCurrent}>{library.name}</span>
      </nav>

      {/* En-tête moderne */}
      <ModernPageHeader
        icon={<BookOpen size={26} />}
        tint={hexToTint(accent)}
        kicker={kindLabel}
        title={library.name}
        description={t(
          availableBooks.length > 1 ? "privateReading.reading.bookCountMany" : "privateReading.reading.bookCountOne",
          { count: availableBooks.length }
        )}
        actions={
          <div style={styles.headActions}>
            <button type="button" style={styles.ghostBtn} onClick={() => setFoldersModalOpen(true)} disabled={busy}>
              <Folder size={15} />
              {t("privateReading.reading.foldersBtn")} ({folders.length})
            </button>
            <button type="button" style={styles.ghostBtn} onClick={handleAddFolder} disabled={busy}>
              <FolderPlus size={15} />
              {t("privateReading.reading.addFolderBtn")}
            </button>
            <button type="button" style={styles.ghostBtn} onClick={handleScan} disabled={busy}>
              <RefreshCw size={15} />
              {busy ? t("privateReading.reading.scanningBtn") : t("privateReading.reading.scanBtn")}
            </button>
            <button type="button" style={styles.iconBtn} onClick={handleRename} title={t("privateReading.reading.renameTitle")} disabled={busy}>
              <Pencil size={15} />
            </button>
            <button type="button" style={styles.iconBtnDanger} onClick={handleDelete} title={t("privateReading.reading.deleteTitle")} disabled={busy}>
              <Trash2 size={15} />
            </button>
          </div>
        }
      />

      {error && <p style={styles.error}>{error}</p>}
      {lastSummary && !error && <p style={styles.summary}>{lastSummary}</p>}

      {books.length > 0 && (
        <div style={styles.toolbar}>
          <div style={styles.searchWrap}>
            <Search size={15} style={styles.searchIcon} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("privateReading.reading.searchBooksPlaceholder")}
              style={styles.searchInput}
            />
            {search && (
              <button type="button" style={styles.searchClear} onClick={() => setSearch("")}>
                <X size={14} />
              </button>
            )}
          </div>
          <div style={styles.filterPills}>
            {(
              [
                ["all", "privateReading.reading.filterAllBooks"],
                ["reading", "privateReading.reading.filterInProgress"],
                ["unread", "privateReading.reading.filterUnread"],
                ["completed", "privateReading.reading.filterCompleted"],
              ] as const
            ).map(([key, labelKey]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                style={{
                  ...styles.filterPill,
                  ...(statusFilter === key ? styles.filterPillActive : {}),
                }}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "title" | "recent" | "pages")}
            style={styles.sortSelect}
          >
            <option value="title">{t("privateReading.reading.sortTitleAsc")}</option>
            <option value="recent">{t("privateReading.reading.sortRecentDesc")}</option>
            <option value="pages">{t("privateReading.reading.sortPagesDesc")}</option>
          </select>
        </div>
      )}

      {/* Grille */}
      {books.length === 0 ? (
        <div style={styles.empty}>
          <div style={styles.emptyIconWrap}>
            <FolderPlus size={28} />
          </div>
          <h3 style={styles.emptyTitle}>{t("privateReading.reading.noBooksTitle")}</h3>
          <p style={styles.emptyDesc}>
            {t("privateReading.reading.noBooksDescBefore")}{" "}
            <code style={styles.code}>.cbz</code> / <code style={styles.code}>.zip</code> /{" "}
            <code style={styles.code}>.epub</code> / <code style={styles.code}>.pdf</code>{" "}
            {t("privateReading.reading.noBooksDescAfter")}
          </p>
          <button type="button" style={styles.primaryBtn} onClick={handleAddFolder} disabled={busy}>
            <FolderPlus size={15} />
            {t("privateReading.reading.addFolderBtn")}
          </button>
        </div>
      ) : (
        <div style={styles.bookGrid}>
          {filteredBooks.map((book) => (
            <BookCard
              key={book.id}
              book={book}
              progress={progressMap.get(book.id)}
              onOpen={() => navigate(`/reading/book/${book.id}`)}
            />
          ))}
        </div>
      )}

      {foldersModalOpen && (
        <div style={styles.modalOverlay} onClick={() => setFoldersModalOpen(false)}>
          <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHead}>
              <h3 style={styles.modalTitle}>{t("privateReading.reading.foldersModalTitle")}</h3>
              <button type="button" style={styles.iconBtn} onClick={() => setFoldersModalOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div style={styles.folderList}>
              {folders.length === 0 ? (
                <p style={styles.muted}>{t("privateReading.reading.foldersEmpty")}</p>
              ) : (
                folders.map((folder) => (
                  <div key={folder.id} style={styles.folderRow}>
                    <Folder size={16} style={{ flexShrink: 0, opacity: 0.7 }} />
                    <span style={styles.folderPath} title={folder.path}>{folder.path}</span>
                    <button
                      type="button"
                      style={styles.iconBtnDanger}
                      title={t("privateReading.reading.removeFolderTitle")}
                      onClick={() => void handleRemoveFolder(folder)}
                      disabled={busy}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>
            <div style={styles.modalFoot}>
              <button type="button" style={styles.primaryBtn} onClick={handleAddFolder} disabled={busy}>
                <FolderPlus size={15} />
                {t("privateReading.reading.addFolderBtn")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** « #rrggbb » → « r, g, b » pour `ModernPageHeader` (violet par défaut si invalide). */
function hexToTint(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "124, 92, 255";
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

function BookCard({
  book,
  progress,
  onOpen,
}: {
  book: ReadingBook;
  progress?: ReadingProgress;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const cover = book.cover_path ? convertFileSrc(book.cover_path) : null;
  const pct =
    progress && progress.total_pages > 0
      ? Math.min(100, Math.max(0, Math.round(((progress.current_page + 1) / progress.total_pages) * 100)))
      : 0;
  return (
    <button type="button" className="avm-hxr-card" style={styles.bookCard} onClick={onOpen}>
      <div style={styles.bookCoverWrap}>
        {cover ? (
          <img src={cover} alt="" style={styles.bookCover} draggable={false} />
        ) : (
          <div style={styles.bookCoverFallback}>
            <BookOpen size={22} />
            <span>{book.title.slice(0, 1).toUpperCase()}</span>
          </div>
        )}
        {!book.is_available && <span style={styles.unavailableBadge}>{t("privateReading.reading.unavailable")}</span>}
        {progress && (
          <span
            style={{
              ...styles.progressPill,
              background: progress.completed ? "rgba(16, 185, 129, 0.9)" : "rgba(124, 92, 255, 0.9)",
            }}
          >
            {progress.completed ? t("privateReading.reading.completedBadge") : `${pct}%`}
          </span>
        )}
        {progress && (
          <div style={styles.progressTrack}>
            <div
              style={{
                ...styles.progressFill,
                width: `${progress.completed ? 100 : pct}%`,
                background: progress.completed ? "#10b981" : "#7c5cff",
              }}
            />
          </div>
        )}
      </div>
      <div style={styles.bookMeta}>
        <span style={styles.bookTitle} title={book.title}>
          {book.title}
        </span>
        <span style={styles.bookSub}>
          {book.page_count > 0
            ? t("privateReading.reading.pagesCount", { count: book.page_count })
            : t("privateReading.reading.pagesUnknown")}
          {book.format ? ` · ${book.format.toUpperCase()}` : ""}
        </span>
      </div>
    </button>
  );
}

/* ---------- Styles ---------- */

const styles: Record<string, React.CSSProperties> = {
  page: {
    padding: "24px 40px 80px",
    display: "flex",
    flexDirection: "column",
    gap: 24,
    minHeight: "100%",
  },
  crumb: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontSize: 13,
    color: "var(--color-text-muted, #9a9aa3)",
  },
  crumbLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    color: "var(--color-text-soft, #cbd5e1)",
    textDecoration: "none",
  },
  crumbSep: { color: "var(--color-text-muted, #64748b)" },
  crumbCurrent: { color: "var(--color-text, #f2f2f5)", fontWeight: 600 },
  backLink: {
    color: "var(--color-accent, #7c5cff)",
    textDecoration: "none",
    fontSize: 13,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 20,
    flexWrap: "wrap",
  },
  headMain: {
    display: "flex",
    alignItems: "center",
    gap: 16,
    minWidth: 0,
    flex: "1 1 auto",
  },
  headIcon: {
    width: 52,
    height: 52,
    borderRadius: 14,
    border: "1px solid",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  headText: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  headTitle: {
    margin: 0,
    fontSize: 24,
    fontWeight: 800,
    color: "var(--color-text, #f2f2f5)",
    letterSpacing: -0.3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  headSub: {
    margin: 0,
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 12,
    color: "var(--color-text-muted, #9a9aa3)",
  },
  headDot: { opacity: 0.5 },
  kindPill: {
    display: "inline-block",
    padding: "2px 8px",
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    borderRadius: 999,
    border: "1px solid",
  },
  headActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  ghostBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "8px 14px",
    borderRadius: 10,
    border: "1px solid var(--color-border, #2c2c33)",
    background: "transparent",
    color: "var(--color-text-soft, #cbd5e1)",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  primaryBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "10px 18px",
    borderRadius: 12,
    border: "none",
    background: "linear-gradient(135deg, #7c5cff, #6366f1)",
    color: "#fff",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    border: "1px solid var(--color-border, #2c2c33)",
    background: "transparent",
    color: "var(--color-text-soft, #cbd5e1)",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnDanger: {
    width: 34,
    height: 34,
    borderRadius: 10,
    border: "1px solid rgba(251,113,133,0.25)",
    background: "transparent",
    color: "#fb7185",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  error: {
    margin: 0,
    padding: "8px 12px",
    borderRadius: 8,
    background: "rgba(251,113,133,0.10)",
    border: "1px solid rgba(251,113,133,0.30)",
    color: "#fb7185",
    fontSize: 13,
  },
  summary: {
    margin: 0,
    padding: "8px 12px",
    borderRadius: 8,
    background: "rgba(124,92,255,0.10)",
    border: "1px solid rgba(124,92,255,0.25)",
    color: "var(--color-text-soft, #cbd5e1)",
    fontSize: 13,
  },
  muted: {
    margin: 0,
    fontSize: 13,
    color: "var(--color-text-muted, #9a9aa3)",
  },
  empty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
    padding: "56px 24px",
    borderRadius: 18,
    border: "1px dashed var(--color-border, #2c2c33)",
    textAlign: "center",
  },
  emptyIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 16,
    background: "rgba(124,92,255,0.12)",
    color: "var(--color-accent, #7c5cff)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    margin: "6px 0 0",
    fontSize: 16,
    fontWeight: 700,
    color: "var(--color-text, #f2f2f5)",
  },
  emptyDesc: {
    margin: 0,
    maxWidth: 460,
    fontSize: 13,
    color: "var(--color-text-muted, #9a9aa3)",
    lineHeight: 1.5,
  },
  code: {
    padding: "1px 5px",
    borderRadius: 4,
    background: "rgba(255,255,255,0.06)",
    border: "1px solid var(--color-border, #2c2c33)",
    fontSize: 12,
    fontFamily: "ui-monospace, SFMono-Regular, monospace",
    color: "var(--color-text-soft, #cbd5e1)",
  },
  bookGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
    gap: 20,
  },
  bookCard: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    padding: 0,
    background: "transparent",
    border: "none",
    cursor: "pointer",
    textAlign: "left",
    fontFamily: "inherit",
  },
  bookCoverWrap: {
    position: "relative",
    width: "100%",
    aspectRatio: "2 / 3",
    borderRadius: 12,
    overflow: "hidden",
    background: "#0f0f14",
    border: "1px solid rgba(255,255,255,0.06)",
    boxShadow: "0 14px 30px rgba(0,0,0,0.5)",
    transition: "transform 150ms ease",
  },
  bookCover: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  bookCoverFallback: {
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    color: "var(--color-text-muted, #64748b)",
    background: "linear-gradient(135deg, #1b1b21, #0f0f14)",
    fontSize: 40,
    fontWeight: 800,
  },
  unavailableBadge: {
    position: "absolute",
    top: 8,
    left: 8,
    padding: "2px 8px",
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 0.4,
    borderRadius: 999,
    background: "rgba(251,113,133,0.9)",
    color: "#fff",
  },
  bookMeta: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "0 2px",
  },
  bookTitle: {
    fontSize: 13,
    fontWeight: 600,
    color: "var(--color-text, #f2f2f5)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    lineHeight: 1.3,
    minHeight: "2.6em",
  },
  bookSub: {
    fontSize: 11,
    color: "var(--color-text-muted, #9a9aa3)",
  },
  toolbar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  searchWrap: {
    position: "relative",
    flex: "1 1 240px",
    maxWidth: 380,
    display: "flex",
    alignItems: "center",
  },
  searchIcon: {
    position: "absolute",
    left: 12,
    color: "var(--color-text-muted, #9a9aa3)",
    pointerEvents: "none",
  },
  searchInput: {
    width: "100%",
    padding: "8px 32px 8px 34px",
    borderRadius: 10,
    border: "1px solid var(--color-border, #2c2c33)",
    background: "rgba(255,255,255,0.03)",
    color: "var(--color-text, #f2f2f5)",
    fontSize: 13,
    fontFamily: "inherit",
    outline: "none",
  },
  searchClear: {
    position: "absolute",
    right: 8,
    background: "transparent",
    border: "none",
    color: "var(--color-text-muted, #9a9aa3)",
    cursor: "pointer",
    display: "inline-flex",
    padding: 4,
  },
  filterPills: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  filterPill: {
    padding: "6px 12px",
    borderRadius: 999,
    border: "1px solid var(--color-border, #2c2c33)",
    background: "transparent",
    color: "var(--color-text-soft, #cbd5e1)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  filterPillActive: {
    background: "rgba(124, 92, 255, 0.22)",
    borderColor: "rgba(124, 92, 255, 0.5)",
    color: "#fff",
  },
  sortSelect: {
    padding: "7px 12px",
    borderRadius: 10,
    border: "1px solid var(--color-border, #2c2c33)",
    background: "#13131a",
    color: "var(--color-text-soft, #cbd5e1)",
    fontSize: 12,
    fontFamily: "inherit",
    cursor: "pointer",
  },
  progressPill: {
    position: "absolute",
    top: 8,
    right: 8,
    padding: "2px 8px",
    borderRadius: 999,
    fontSize: 10,
    fontWeight: 700,
    color: "#fff",
    boxShadow: "0 2px 8px rgba(0,0,0,0.45)",
  },
  progressTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    background: "rgba(0,0,0,0.55)",
  },
  progressFill: {
    height: "100%",
    transition: "width 180ms ease",
  },
  modalOverlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.65)",
    backdropFilter: "blur(6px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1200,
    padding: 20,
  },
  modalBox: {
    width: "100%",
    maxWidth: 540,
    borderRadius: 16,
    background: "#16161d",
    border: "1px solid rgba(255,255,255,0.1)",
    padding: 20,
    display: "flex",
    flexDirection: "column",
    gap: 16,
    boxShadow: "0 24px 60px rgba(0,0,0,0.65)",
  },
  modalHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    margin: 0,
    fontSize: 16,
    fontWeight: 700,
    color: "#f2f2f5",
  },
  folderList: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    maxHeight: 280,
    overflowY: "auto",
  },
  folderRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    borderRadius: 10,
    background: "rgba(255,255,255,0.03)",
    border: "1px solid rgba(255,255,255,0.06)",
  },
  folderPath: {
    flex: 1,
    fontSize: 12,
    color: "#cbd5e1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  modalFoot: {
    display: "flex",
    justifyContent: "flex-end",
  },
};