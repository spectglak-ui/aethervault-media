import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  List,
  Maximize,
  Minimize,
  RotateCcw,
  Settings,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { readingApi, type ReadingBook } from "../features/reading/api";
import { clearPageFlipCaches, usePageFlip } from "../features/reader/usePageFlip";
import { PdfBookReader } from "../features/reader/PdfBookReader";
import { EpubBookReader, type EpubBackdropTheme } from "../features/reader/EpubBookReader";
import { translate, useI18n } from "../i18n";
import "./readingBookPage.css";

type DisplayMode = "spread" | "simple" | "scroll";
type AnimationMode = "flip" | "slide" | "fade";
type FilterMode = "none" | "grayscale" | "vivid" | "sepia" | "high-contrast";

interface SavedReaderSettings {
  mode?: DisplayMode;
  animationMode?: AnimationMode;
  filterMode?: FilterMode;
  zoom?: number;
  backdropTheme?: EpubBackdropTheme;
  epubFontSizePct?: number;
}

function defaultMode(kind: string, format: string): DisplayMode {
  if (format === "epub") return "simple";
  if (kind === "webtoon") return "scroll";
  if (kind === "roman") return "simple";
  return "spread";
}

function probeImageRatio(url: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve(img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
    img.onerror = () => resolve(1);
    img.src = url;
  });
}

const BATCH_SIZE = 24;

export function ReadingBookPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const bookId = Number(id);
  const navigate = useNavigate();

  const [book, setBook] = useState<ReadingBook | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [pageUrls, setPageUrls] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<DisplayMode>("spread");
  const [currentPage, setCurrentPage] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(
    () => Boolean(document.fullscreenElement)
  );
  const [uiVisible, setUiVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [hideNonce, setHideNonce] = useState(0);
  const [jumpNonce, setJumpNonce] = useState(0);
  const [chapterLabel, setChapterLabel] = useState<string | undefined>(undefined);

  const [animationMode, setAnimationMode] = useState<AnimationMode>("flip");
  const [filterMode, setFilterMode] = useState<FilterMode>("none");
  const [zoom, setZoom] = useState(1);
  const [isRtl, setIsRtl] = useState(true);
  const [backdropTheme, setBackdropTheme] = useState<EpubBackdropTheme>("dark");
  const [epubFontSizePct, setEpubFontSizePct] = useState(110);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [pageRatios, setPageRatios] = useState<Record<number, number>>({});
  const [animClass, setAnimClass] = useState("");
  const prevPageRef = useRef(0);
  const loadedIndicesRef = useRef<Set<number>>(new Set());
  const inFlightIndicesRef = useRef<Set<number>>(new Set());

  // Pan state for zoomed image reading
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  // Webtoon/Scroll mode refs
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollItemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const programmaticScrollRef = useRef(false);

  // EPUB imperative controls ref
  const epubNavRef = useRef<{
    next: () => void;
    prev: () => void;
    goToPct: (pct0to100: number) => void;
  } | null>(null);

  const isPdf = book?.format === "pdf";
  const isEpub = book?.format === "epub";
  const isImageBook = Boolean(book && !isPdf && !isEpub);

  useEffect(() => {
    return () => clearPageFlipCaches();
  }, [bookId]);

  useEffect(() => {
    if (zoom <= 1) setPan({ x: 0, y: 0 });
  }, [zoom, currentPage, mode]);

  // Sync fullscreen state with native Fullscreen API
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async (forceState?: boolean) => {
    try {
      const active = Boolean(document.fullscreenElement);
      const want = forceState ?? !active;
      if (want && !active) {
        await document.documentElement.requestFullscreen();
      } else if (!want && active) {
        await document.exitFullscreen();
      }
      setIsFullscreen(Boolean(document.fullscreenElement));
    } catch {
      setIsFullscreen((prev) => forceState ?? !prev);
    }
  }, []);

  // Load a specific set of image page indices once
  const fetchPageIndices = useCallback(
    async (targetBookId: number, indices: number[]) => {
      const todo = indices.filter(
        (i) => !loadedIndicesRef.current.has(i) && !inFlightIndicesRef.current.has(i)
      );
      if (todo.length === 0) return;
      todo.forEach((i) => inFlightIndicesRef.current.add(i));
      try {
        const files = await readingApi.getPageBatch(targetBookId, todo);
        if (files.length === 0) return;
        setPageUrls((prev) => {
          const next = [...prev];
          for (const f of files) {
            if (f.index >= 0 && f.index < next.length) {
              next[f.index] = convertFileSrc(f.path);
              loadedIndicesRef.current.add(f.index);
            }
          }
          return next;
        });
      } finally {
        todo.forEach((i) => inFlightIndicesRef.current.delete(i));
      }
    },
    []
  );

  // Initial load: book, progress, libraries, per-profile settings
  useEffect(() => {
    let cancelled = false;
    loadedIndicesRef.current = new Set();
    inFlightIndicesRef.current = new Set();
    setLoading(true);
    setError(null);
    setPageUrls([]);
    setPageRatios({});
    setSettingsLoaded(false);

    (async () => {
      try {
        const [b, p, libraries, rawSettings] = await Promise.all([
          readingApi.getBook(bookId),
          readingApi.getProgress(bookId),
          readingApi.listLibraries(),
          readingApi.getSettings().catch(() => null),
        ]);
        if (cancelled) return;

        const library = libraries.find((lib) => lib.id === b.library_id);
        if (!library) {
          throw new Error(translate("privateReading.reading.bookLibNotFound"));
        }

        let saved: SavedReaderSettings = {};
        if (rawSettings) {
          try {
            saved = JSON.parse(rawSettings) as SavedReaderSettings;
          } catch {
            saved = {};
          }
        }

        setBook(b);
        setMode(saved.mode ?? defaultMode(library.kind, b.format));
        setAnimationMode(saved.animationMode ?? "flip");
        setFilterMode(saved.filterMode ?? "none");
        setZoom(typeof saved.zoom === "number" ? saved.zoom : 1);
        setBackdropTheme(saved.backdropTheme ?? "dark");
        setEpubFontSizePct(
          typeof saved.epubFontSizePct === "number" ? saved.epubFontSizePct : 110
        );
        setIsRtl(library.kind === "manga");
        setSettingsLoaded(true);

        const startIdx = p && p.current_page > 0 ? p.current_page : 0;
        setCurrentPage(startIdx);
        prevPageRef.current = startIdx;

        if (b.format === "pdf" || b.format === "epub") {
          setTotalPages(Math.max(1, b.page_count));
          setLoading(false);
          return;
        }

        if (b.page_count <= 0) {
          setError(translate("privateReading.reading.bookNoPages"));
          setLoading(false);
          return;
        }

        setTotalPages(b.page_count);
        setPageUrls(new Array<string>(b.page_count).fill(""));

        // Extract immediate window around resume page so book opens instantly
        const clampedStart = Math.min(Math.max(startIdx, 0), b.page_count - 1);
        const winStart = Math.max(0, clampedStart - 4);
        const winEnd = Math.min(b.page_count - 1, clampedStart + 18);
        const initialIndices: number[] = [];
        for (let i = winStart; i <= winEnd; i++) initialIndices.push(i);
        if (!initialIndices.includes(0)) initialIndices.unshift(0);

        await fetchPageIndices(bookId, initialIndices);
        if (cancelled) return;
        setLoading(false);

        // Background progressive hydration of remaining pages in bounded batches
        const remaining: number[] = [];
        for (let i = 0; i < b.page_count; i++) {
          if (!loadedIndicesRef.current.has(i)) remaining.push(i);
        }
        for (let offset = 0; offset < remaining.length; offset += BATCH_SIZE) {
          if (cancelled) break;
          const chunk = remaining.slice(offset, offset + BATCH_SIZE);
          await fetchPageIndices(bookId, chunk);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [bookId, fetchPageIndices]);

  // Persist user reader settings (debounced)
  useEffect(() => {
    if (!settingsLoaded) return;
    const timer = window.setTimeout(() => {
      const payload: SavedReaderSettings = {
        mode,
        animationMode,
        filterMode,
        zoom,
        backdropTheme,
        epubFontSizePct,
      };
      void readingApi.saveSettings(JSON.stringify(payload));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    settingsLoaded,
    mode,
    animationMode,
    filterMode,
    zoom,
    backdropTheme,
    epubFontSizePct,
  ]);

  const handleProgressReport = useCallback(
    (pageIndex: number, knownTotal: number, chapter?: string) => {
      if (knownTotal > 0 && knownTotal !== totalPages) {
        setTotalPages(knownTotal);
      }
      if (chapter !== undefined) {
        setChapterLabel(chapter);
      }
      const clamped = Math.max(0, Math.min(pageIndex, Math.max(0, knownTotal - 1)));
      setCurrentPage(clamped);
      if (!book || knownTotal <= 0) return;
      void readingApi.saveProgress(
        bookId,
        clamped,
        knownTotal,
        clamped >= knownTotal - 1
      );
    },
    [book, bookId, totalPages]
  );

  // Lazy prefetch around currentPage for image books
  useEffect(() => {
    if (!isImageBook || totalPages <= 0) return;
    const prefetch: number[] = [];
    const from = Math.max(0, currentPage - 2);
    const to = Math.min(totalPages - 1, currentPage + 6);
    for (let i = from; i <= to; i++) prefetch.push(i);
    void fetchPageIndices(bookId, prefetch);
  }, [isImageBook, bookId, currentPage, totalPages, fetchPageIndices]);

  const allImagesHydrated = useMemo(
    () => pageUrls.length > 0 && pageUrls.every(Boolean),
    [pageUrls]
  );

  const handleFlip = useCallback(
    (pageIndex: number, fromUserNav = false) => {
      setUiVisible(true);
      const count = isImageBook ? pageUrls.length : totalPages;
      const clamped = Math.max(0, Math.min(pageIndex, Math.max(0, count - 1)));

      if (animationMode !== "flip" && mode !== "scroll" && isImageBook) {
        const direction = clamped > prevPageRef.current ? "next" : "prev";
        const cls =
          animationMode === "slide"
            ? `rbk-viewport--anim-${direction}`
            : "rbk-viewport--fade";
        setAnimClass(cls);
        window.setTimeout(() => setAnimClass(""), 420);
      }
      prevPageRef.current = clamped;
      setCurrentPage(clamped);

      if (fromUserNav && mode === "scroll") {
        setJumpNonce((n) => n + 1);
      }

      if (book && count > 0) {
        void readingApi.saveProgress(bookId, clamped, count, clamped >= count - 1);
      }

      if (isImageBook && !(clamped in pageRatios) && pageUrls[clamped]) {
        void probeImageRatio(pageUrls[clamped]).then((r) => {
          setPageRatios((prev) => ({ ...prev, [clamped]: r }));
        });
      }
    },
    [
      isImageBook,
      pageUrls,
      totalPages,
      animationMode,
      mode,
      book,
      bookId,
      pageRatios,
    ]
  );

  const { containerRef, flipNext, flipPrev, flipTo } = usePageFlip({
    images: pageUrls,
    isRtl,
    active:
      isImageBook &&
      mode === "spread" &&
      !loading &&
      allImagesHydrated,
    startPage: currentPage,
    onFlip: (idx) => handleFlip(idx, false),
  });

  // Scroll/Webtoon mode: jump cleanly on mount or slider click
  useEffect(() => {
    if (!isImageBook || mode !== "scroll" || loading || pageUrls.length === 0) return;
    const el = scrollItemRefs.current[currentPage];
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollIntoView({
      block: "start",
      behavior: jumpNonce > 0 ? "smooth" : "auto",
    });
    const t = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isImageBook, mode, loading, jumpNonce]);

  // Scroll/Webtoon mode: track current visible page with IntersectionObserver
  useEffect(() => {
    if (!isImageBook || mode !== "scroll" || loading || pageUrls.length === 0) return;
    const root = scrollContainerRef.current;
    if (!root) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (programmaticScrollRef.current) return;
        let topIdx: number | null = null;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const idx = Number((e.target as HTMLElement).dataset.pageIndex);
          if (!Number.isNaN(idx) && (topIdx === null || idx < topIdx)) {
            topIdx = idx;
          }
        }
        if (topIdx !== null && topIdx !== prevPageRef.current) {
          prevPageRef.current = topIdx;
          setCurrentPage(topIdx);
          if (book) {
            void readingApi.saveProgress(
              bookId,
              topIdx,
              pageUrls.length,
              topIdx >= pageUrls.length - 1
            );
          }
        }
      },
      { root, threshold: 0.2 }
    );

    scrollItemRefs.current.forEach((el) => {
      if (el) io.observe(el);
    });
    return () => io.disconnect();
  }, [isImageBook, mode, loading, pageUrls.length, book, bookId]);

  const navigateNext = useCallback(() => {
    if (isEpub) {
      epubNavRef.current?.next();
      return;
    }
    if (isImageBook && mode === "spread" && allImagesHydrated) {
      flipNext();
      return;
    }
    const maxIdx = Math.max(0, totalPages - 1);
    const step = isPdf && mode === "spread" ? (currentPage === 0 ? 1 : 2) : 1;
    handleFlip(Math.min(maxIdx, currentPage + step), true);
  }, [
    isEpub,
    isImageBook,
    isPdf,
    mode,
    allImagesHydrated,
    flipNext,
    totalPages,
    currentPage,
    handleFlip,
  ]);

  const navigatePrev = useCallback(() => {
    if (isEpub) {
      epubNavRef.current?.prev();
      return;
    }
    if (isImageBook && mode === "spread" && allImagesHydrated) {
      flipPrev();
      return;
    }
    const step = isPdf && mode === "spread" ? (currentPage <= 1 ? 1 : 2) : 1;
    handleFlip(Math.max(0, currentPage - step), true);
  }, [
    isEpub,
    isImageBook,
    isPdf,
    mode,
    allImagesHydrated,
    flipPrev,
    currentPage,
    handleFlip,
  ]);

  const jumpToPage = useCallback(
    (targetIdx: number) => {
      const clamped = Math.max(0, Math.min(targetIdx, Math.max(0, totalPages - 1)));
      if (isEpub) {
        const pct = totalPages > 1 ? (clamped / (totalPages - 1)) * 100 : 0;
        epubNavRef.current?.goToPct(pct);
        setCurrentPage(clamped);
        return;
      }
      if (isImageBook && mode === "spread" && allImagesHydrated) {
        flipTo(clamped);
      }
      handleFlip(clamped, true);
    },
    [totalPages, isEpub, isImageBook, mode, allImagesHydrated, flipTo, handleFlip]
  );

  const handleResetProgress = useCallback(async () => {
    if (!book) return;
    if (
      !window.confirm(
        t("privateReading.reading.bookResetConfirm", { title: book.title })
      )
    )
      return;
    try {
      await readingApi.resetProgress(bookId);
      if (isEpub) {
        localStorage.removeItem(`avm:epub-cfi:${bookId}`);
      }
      setCurrentPage(0);
      navigate(-1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(t("privateReading.reading.bookResetErr", { msg }));
    }
  }, [book, bookId, isEpub, navigate, t]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (tocOpen) setTocOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (isFullscreen) void toggleFullscreen(false);
        else navigate(-1);
        return;
      }
      if (e.key === "f" || e.key === "F") {
        void toggleFullscreen();
        return;
      }
      if (e.key === "h" || e.key === "H") {
        setUiVisible((v) => !v);
        return;
      }
      if (e.key === "t" || e.key === "T") {
        if (isEpub) setTocOpen((o) => !o);
        return;
      }

      if (mode === "scroll" && !isEpub) {
        const sc = scrollContainerRef.current;
        if (sc && (e.key === "ArrowDown" || e.key === " ")) {
          e.preventDefault();
          sc.scrollBy({ top: Math.round(sc.clientHeight * 0.78), behavior: "smooth" });
          return;
        }
        if (sc && e.key === "ArrowUp") {
          e.preventDefault();
          sc.scrollBy({ top: -Math.round(sc.clientHeight * 0.78), behavior: "smooth" });
          return;
        }
      }

      const forwardKey = isRtl
        ? e.key === "ArrowLeft" || e.key === "PageDown"
        : e.key === "ArrowRight" || e.key === " " || e.key === "PageDown";
      const backwardKey = isRtl
        ? e.key === "ArrowRight" || e.key === "PageUp"
        : e.key === "ArrowLeft" || e.key === "PageUp";

      if (forwardKey) {
        e.preventDefault();
        navigateNext();
      } else if (backwardKey) {
        e.preventDefault();
        navigatePrev();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    tocOpen,
    settingsOpen,
    isFullscreen,
    toggleFullscreen,
    navigate,
    isEpub,
    mode,
    isRtl,
    navigateNext,
    navigatePrev,
  ]);

  // Auto-hide UI after 6s of inactivity
  useEffect(() => {
    if (!uiVisible || settingsOpen || tocOpen) return;
    const timer = window.setTimeout(() => setUiVisible(false), 6000);
    return () => window.clearTimeout(timer);
  }, [uiVisible, settingsOpen, tocOpen, currentPage, hideNonce]);

  const simpleUrl = pageUrls[currentPage] ?? null;
  const currentRatio = pageRatios[currentPage] ?? 1;
  const isLandscape = currentRatio > 1.2;
  const filterClass = filterMode !== "none" ? `filter-${filterMode}` : "";

  const stageClasses = [
    "rbk-stage",
    `rbk-stage--bg-${backdropTheme}`,
    loading && "rbk-stage--loading",
    error && "rbk-stage--error",
    animationMode === "flip" && "rbk-stage--flip",
    animationMode === "slide" && "rbk-stage--slide",
    animationMode === "fade" && "rbk-stage--fade",
    isRtl && "rbk-stage--rtl",
    !isRtl && "rbk-stage--ltr",
    !uiVisible && "rbk-stage--ui-hidden",
  ]
    .filter(Boolean)
    .join(" ");

  const safeTotal = Math.max(1, isImageBook ? pageUrls.length : totalPages);
  const pct =
    safeTotal > 1 ? Math.round((currentPage / (safeTotal - 1)) * 100) : 100;

  return (
    <div
      className={stageClasses}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest(".rbk-ui, .rbk-settings, .rbk-toc-drawer")) {
          setHideNonce((n) => n + 1);
          return;
        }
        setUiVisible((v) => !v);
      }}
    >
      {loading && (
        <div className="rbk-loader">
          <div>{t("privateReading.reading.extractingPages")}</div>
        </div>
      )}

      {error && (
        <div className="rbk-error">
          <button className="rbk-back-btn" onClick={() => navigate(-1)}>
            <ArrowLeft size={16} /> {t("privateReading.reading.backBtn")}
          </button>
          <div style={{ marginTop: 12 }}>{error}</div>
        </div>
      )}

      {!loading && !error && book && (
        <>
          <div className={`rbk-viewport ${isImageBook ? filterClass : ""} ${animClass}`}>
            {isPdf && (
              <PdfBookReader
                book={book}
                mode={mode}
                isRtl={isRtl}
                zoom={zoom}
                filterClass={filterClass}
                currentPage={currentPage}
                jumpNonce={jumpNonce}
                onPageChange={(idx, tot) => handleProgressReport(idx, tot)}
                onTotalPages={(tot) => setTotalPages(tot)}
                onError={(msg) => setError(msg)}
                onToggleUi={() => setUiVisible((v) => !v)}
              />
            )}

            {isEpub && (
              <EpubBookReader
                book={book}
                mode={mode}
                theme={backdropTheme}
                fontSizePct={epubFontSizePct}
                tocOpen={tocOpen}
                onCloseToc={() => setTocOpen(false)}
                navActionRef={epubNavRef}
                onProgress={(curr, tot, href) => handleProgressReport(curr, tot, href)}
                onError={(msg) => setError(msg)}
                onToggleUi={() => setUiVisible((v) => !v)}
              />
            )}

            {isImageBook && mode === "spread" && allImagesHydrated && (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: dragRef.current ? "none" : "transform 160ms ease",
                  cursor: zoom > 1 ? "grab" : "default",
                }}
                onMouseDown={(e) => {
                  if (zoom <= 1) return;
                  dragRef.current = {
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: pan.x,
                    origY: pan.y,
                    moved: false,
                  };
                }}
                onMouseMove={(e) => {
                  const d = dragRef.current;
                  if (!d) return;
                  const dx = e.clientX - d.startX;
                  const dy = e.clientY - d.startY;
                  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
                  setPan({ x: d.origX + dx, y: d.origY + dy });
                }}
                onMouseUp={(e) => {
                  const d = dragRef.current;
                  dragRef.current = null;
                  if (d?.moved) e.stopPropagation();
                }}
              >
                <div ref={containerRef} className="rbk-spread" />
              </div>
            )}

            {isImageBook && ((mode === "spread" && !allImagesHydrated) || mode === "simple") && (
              <div
                className={`rbk-single-wrap ${isLandscape ? "rbk-single-wrap--landscape" : "rbk-single-wrap--portrait"}`}
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  cursor: zoom > 1 ? "grab" : "default",
                }}
                onMouseDown={(e) => {
                  if (zoom <= 1) return;
                  dragRef.current = {
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: pan.x,
                    origY: pan.y,
                    moved: false,
                  };
                }}
                onMouseMove={(e) => {
                  const d = dragRef.current;
                  if (!d) return;
                  const dx = e.clientX - d.startX;
                  const dy = e.clientY - d.startY;
                  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
                  setPan({ x: d.origX + dx, y: d.origY + dy });
                }}
                onMouseUp={(e) => {
                  const d = dragRef.current;
                  dragRef.current = null;
                  if (d?.moved) e.stopPropagation();
                }}
              >
                {simpleUrl ? (
                  <img
                    src={simpleUrl}
                    alt={t("privateReading.reading.pageNumber", { num: currentPage + 1 })}
                    className="rbk-img"
                    draggable={false}
                    onLoad={(e) => {
                      if (!(currentPage in pageRatios)) {
                        const img = e.target as HTMLImageElement;
                        if (img.naturalWidth && img.naturalHeight) {
                          setPageRatios((prev) => ({
                            ...prev,
                            [currentPage]: img.naturalWidth / img.naturalHeight,
                          }));
                        }
                      }
                    }}
                  />
                ) : (
                  <div className="rbk-placeholder">{t("privateReading.reading.extractingPages")}</div>
                )}
                {mode === "spread" && !allImagesHydrated && (
                  <div className="rbk-spread-hydrating">
                    {t("privateReading.reading.preparingSpread")}
                  </div>
                )}
              </div>
            )}

            {isImageBook && mode === "scroll" && (
              <div
                ref={scrollContainerRef}
                className="rbk-vertical"
                style={{
                  transform: zoom !== 1 ? `scale(${zoom})` : undefined,
                }}
              >
                {pageUrls.map((url, i) => (
                  <div
                    key={i}
                    ref={(el) => {
                      scrollItemRefs.current[i] = el;
                    }}
                    data-page-index={i}
                    className="rbk-vertical__item"
                  >
                    {url ? (
                      <img
                        src={url}
                        alt={t("privateReading.reading.pageNumber", { num: i + 1 })}
                        className="rbk-img"
                        loading="lazy"
                        draggable={false}
                      />
                    ) : (
                      <div className="rbk-vertical__placeholder">
                        {t("privateReading.reading.pageNumber", { num: i + 1 })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={`rbk-ui ${uiVisible ? "rbk-ui--visible" : ""}`}>
            <div className="rbk-topbar">
              <button className="rbk-back-btn" onClick={() => navigate(-1)}>
                <ArrowLeft size={16} /> {t("privateReading.reading.backBtn")}
              </button>
              <div className="rbk-title">
                <div className="rbk-title__name">{book.title}</div>
                <div className="rbk-title__meta">
                  {isEpub
                    ? `${pct}%${chapterLabel ? ` · ${chapterLabel}` : ""}`
                    : `Page ${currentPage + 1} / ${safeTotal} · ${pct}%`}
                </div>
              </div>
              <div className="rbk-topbar__actions">
                {isEpub && (
                  <button
                    className="rbk-icon-btn"
                    onClick={() => setTocOpen((o) => !o)}
                    title={t("privateReading.reading.chaptersTitle")}
                  >
                    <List size={18} />
                  </button>
                )}
                <button
                  className="rbk-icon-btn"
                  onClick={handleResetProgress}
                  title={t("privateReading.reading.resetProgressTitle")}
                >
                  <RotateCcw size={18} />
                </button>
                <button
                  className="rbk-icon-btn"
                  onClick={() => setSettingsOpen((o) => !o)}
                  title={t("privateReading.reading.settingsTitle")}
                >
                  <Settings size={18} />
                </button>
                <button
                  className="rbk-icon-btn"
                  onClick={() => void toggleFullscreen()}
                  title={t("privateReading.reading.fullscreenTitle")}
                >
                  {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            </div>

            <div className="rbk-bottombar">
              <button
                className="rbk-nav-btn"
                onClick={navigatePrev}
                disabled={!isEpub && currentPage <= 0}
              >
                {isRtl && !isEpub ? "➡" : "⬅"} {t("privateReading.reading.prevBtn")}
              </button>
              <div className="rbk-progress-wrap">
                <input
                  type="range"
                  className="rbk-progress"
                  min={0}
                  max={Math.max(0, safeTotal - 1)}
                  value={currentPage}
                  onChange={(e) => jumpToPage(Number(e.target.value))}
                />
                <span className="rbk-progress__label">
                  {isEpub ? `${pct}%` : `${currentPage + 1} / ${safeTotal}`}
                </span>
              </div>
              <button
                className="rbk-nav-btn"
                onClick={navigateNext}
                disabled={!isEpub && currentPage >= safeTotal - 1}
              >
                {t("privateReading.reading.nextBtn")} {isRtl && !isEpub ? "⬅" : "➡"}
              </button>
            </div>

            {settingsOpen && (
              <div className="rbk-settings" onClick={(e) => e.stopPropagation()}>
                <div className="rbk-settings__head">
                  <span>{t("privateReading.reading.readerSettingsHeading")}</span>
                  <button className="rbk-icon-btn" onClick={() => setSettingsOpen(false)}>
                    <X size={16} />
                  </button>
                </div>

                <div className="rbk-settings__row">
                  <span className="rbk-settings__label">
                    {t("privateReading.reading.displayModeLabel")}
                  </span>
                  <div className="rbk-segmented">
                    <button
                      className={`rbk-segmented__opt ${mode === "spread" ? "rbk-segmented__opt--active" : ""}`}
                      onClick={() => setMode("spread")}
                    >
                      {t("privateReading.reading.modeSpread")}
                    </button>
                    <button
                      className={`rbk-segmented__opt ${mode === "simple" ? "rbk-segmented__opt--active" : ""}`}
                      onClick={() => setMode("simple")}
                    >
                      {t("privateReading.reading.modeSimple")}
                    </button>
                    <button
                      className={`rbk-segmented__opt ${mode === "scroll" ? "rbk-segmented__opt--active" : ""}`}
                      onClick={() => setMode("scroll")}
                    >
                      {t("privateReading.reading.modeScroll")}
                    </button>
                  </div>
                </div>

                {isImageBook && mode !== "scroll" && (
                  <div className="rbk-settings__row">
                    <span className="rbk-settings__label">
                      {t("privateReading.reading.animationLabel")}
                    </span>
                    {mode === "spread" ? (
                      <div className="rbk-segmented">
                        <button className="rbk-segmented__opt rbk-segmented__opt--active" disabled>
                          {t("privateReading.reading.anim3dCurl")}
                        </button>
                      </div>
                    ) : (
                      <div className="rbk-segmented">
                        <button
                          className={`rbk-segmented__opt ${animationMode === "flip" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setAnimationMode("flip")}
                        >
                          {t("privateReading.reading.anim3d")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${animationMode === "slide" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setAnimationMode("slide")}
                        >
                          {t("privateReading.reading.animSlide")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${animationMode === "fade" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setAnimationMode("fade")}
                        >
                          {t("privateReading.reading.animFade")}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {!isEpub && mode !== "scroll" && (
                  <div className="rbk-settings__row">
                    <span className="rbk-settings__label">
                      {t("privateReading.reading.readingDirLabel")}
                    </span>
                    <div className="rbk-segmented">
                      <button
                        className={`rbk-segmented__opt ${!isRtl ? "rbk-segmented__opt--active" : ""}`}
                        onClick={() => setIsRtl(false)}
                      >
                        {t("privateReading.reading.dirLtr")}
                      </button>
                      <button
                        className={`rbk-segmented__opt ${isRtl ? "rbk-segmented__opt--active" : ""}`}
                        onClick={() => setIsRtl(true)}
                      >
                        {t("privateReading.reading.dirRtl")}
                      </button>
                    </div>
                  </div>
                )}

                <div className="rbk-settings__row">
                  <span className="rbk-settings__label">
                    {t("privateReading.reading.backdropThemeLabel")}
                  </span>
                  <div className="rbk-segmented">
                    {(["dark", "black", "paper", "light"] as const).map((themeKey) => (
                      <button
                        key={themeKey}
                        className={`rbk-segmented__opt ${backdropTheme === themeKey ? "rbk-segmented__opt--active" : ""}`}
                        onClick={() => setBackdropTheme(themeKey)}
                      >
                        {t(
                          `privateReading.reading.theme${themeKey[0].toUpperCase()}${themeKey.slice(1)}` as
                            | "privateReading.reading.themeDark"
                            | "privateReading.reading.themeBlack"
                            | "privateReading.reading.themePaper"
                            | "privateReading.reading.themeLight"
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {!isEpub ? (
                  <>
                    <div className="rbk-settings__row">
                      <span className="rbk-settings__label">
                        {t("privateReading.reading.imageFilterLabel")}
                      </span>
                      <div className="rbk-segmented">
                        <button
                          className={`rbk-segmented__opt ${filterMode === "none" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setFilterMode("none")}
                        >
                          {t("privateReading.reading.filterNormal")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${filterMode === "grayscale" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setFilterMode("grayscale")}
                        >
                          {t("privateReading.reading.filterGrayscale")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${filterMode === "vivid" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setFilterMode("vivid")}
                        >
                          {t("privateReading.reading.filterVivid")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${filterMode === "sepia" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setFilterMode("sepia")}
                        >
                          {t("privateReading.reading.filterSepia")}
                        </button>
                        <button
                          className={`rbk-segmented__opt ${filterMode === "high-contrast" ? "rbk-segmented__opt--active" : ""}`}
                          onClick={() => setFilterMode("high-contrast")}
                        >
                          {t("privateReading.reading.filterContrast")}
                        </button>
                      </div>
                    </div>

                    <div className="rbk-settings__row">
                      <span className="rbk-settings__label">
                        {t("privateReading.reading.zoomLabel", {
                          pct: Math.round(zoom * 100),
                        })}
                      </span>
                      <div className="rbk-zoom-row">
                        <input
                          type="range"
                          min={0.5}
                          max={2.4}
                          step={0.1}
                          value={zoom}
                          onChange={(e) => setZoom(Number(e.target.value))}
                        />
                        {zoom !== 1 && (
                          <button
                            className="rbk-zoom-reset"
                            onClick={() => {
                              setZoom(1);
                              setPan({ x: 0, y: 0 });
                            }}
                          >
                            100%
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rbk-settings__row">
                    <span className="rbk-settings__label">
                      {t("privateReading.reading.fontSizeLabel", {
                        pct: epubFontSizePct,
                      })}
                    </span>
                    <div className="rbk-zoom-row">
                      <input
                        type="range"
                        min={80}
                        max={180}
                        step={10}
                        value={epubFontSizePct}
                        onChange={(e) => setEpubFontSizePct(Number(e.target.value))}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
