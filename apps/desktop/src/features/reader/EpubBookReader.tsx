import { useCallback, useEffect, useRef, useState } from "react";
import ePub, { type Book, type NavItem, type Rendition } from "epubjs";
import { List, X } from "lucide-react";
import { readingApi, type ReadingBook } from "../reading/api";

export type EpubBackdropTheme = "dark" | "black" | "paper" | "light";

interface EpubBookReaderProps {
  book: ReadingBook;
  mode: "spread" | "simple" | "scroll";
  theme: EpubBackdropTheme;
  fontSizePct: number;
  tocOpen: boolean;
  onCloseToc: () => void;
  navActionRef: React.MutableRefObject<{
    next: () => void;
    prev: () => void;
    goToPct: (pct0to100: number) => void;
  } | null>;
  onProgress: (pageOrPct: number, total: number, chapterLabel?: string) => void;
  onError: (msg: string) => void;
  onToggleUi: () => void;
}

const EPUB_THEMES: Record<EpubBackdropTheme, { bg: string; fg: string; link: string }> = {
  dark: { bg: "#0d111a", fg: "#e5e7f0", link: "#a78bfa" },
  black: { bg: "#000000", fg: "#e4e4e7", link: "#a78bfa" },
  paper: { bg: "#f4ecd8", fg: "#2d2417", link: "#6d28d9" },
  light: { bg: "#f8fafc", fg: "#18181b", link: "#4f46e5" },
};

function cfiKey(bookId: number): string {
  return `avm:epub-cfi:${bookId}`;
}

export function EpubBookReader({
  book,
  mode,
  theme,
  fontSizePct,
  tocOpen,
  onCloseToc,
  navActionRef,
  onProgress,
  onError,
  onToggleUi,
}: EpubBookReaderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const epubBookRef = useRef<Book | null>(null);
  const [toc, setToc] = useState<NavItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [locationsReady, setLocationsReady] = useState(false);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onToggleUiRef = useRef(onToggleUi);
  onToggleUiRef.current = onToggleUi;

  useEffect(() => {
    let cancelled = false;
    let instance: Book | null = null;
    let rendition: Rendition | null = null;
    setLoading(true);
    setLocationsReady(false);

    (async () => {
      try {
        const buffer = await readingApi.readBinary(book.id);
        if (cancelled || !containerRef.current) return;

        instance = ePub(buffer);
        epubBookRef.current = instance;

        const flow = mode === "scroll" ? "scrolled-doc" : "paginated";
        const spread = mode === "spread" ? "auto" : "none";
        rendition = instance.renderTo(containerRef.current, {
          width: "100%",
          height: "100%",
          flow,
          spread,
          allowScriptedContent: false,
        });
        renditionRef.current = rendition;

        Object.entries(EPUB_THEMES).forEach(([name, palette]) => {
          rendition?.themes.register(name, {
            body: {
              background: `${palette.bg} !important`,
              color: `${palette.fg} !important`,
              "font-family": "Georgia, 'Times New Roman', serif",
              "line-height": "1.65",
              padding: "16px 24px !important",
            },
            "p, li, div, span, h1, h2, h3, h4": {
              color: `${palette.fg} !important`,
            },
            a: {
              color: `${palette.link} !important`,
            },
          });
        });
        rendition.themes.select(theme);
        rendition.themes.fontSize(`${fontSizePct}%`);

        const savedCfi = localStorage.getItem(cfiKey(book.id)) ?? undefined;
        await rendition.display(savedCfi);
        if (cancelled) return;
        setLoading(false);

        rendition.on("click", () => {
          onToggleUiRef.current();
        });

        rendition.on("keydown", (e: KeyboardEvent) => {
          if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
            e.preventDefault();
            void rendition?.next();
          } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
            e.preventDefault();
            void rendition?.prev();
          } else if (e.key === "h" || e.key === "H") {
            onToggleUiRef.current();
          }
        });

        const nav = await instance.loaded.navigation;
        if (!cancelled) {
          setToc(nav.toc ?? []);
        }

        rendition.on("relocated", (location: { start?: { cfi?: string; percentage?: number; href?: string } }) => {
          const cfi = location?.start?.cfi;
          if (cfi) {
            try {
              localStorage.setItem(cfiKey(book.id), cfi);
            } catch {
              /* ignore quota */
            }
          }
          const rawPct = typeof location?.start?.percentage === "number" ? location.start.percentage : 0;
          const pct = Math.max(0, Math.min(100, Math.round(rawPct * 100)));
          const totalLocs = instance?.locations?.length() ?? 0;
          const total = totalLocs > 0 ? totalLocs : Math.max(100, book.page_count || 100);
          const current = Math.min(total - 1, Math.round((pct / 100) * (total - 1)));
          onProgressRef.current(current, total, location?.start?.href);
        });

        // Generate fine-grained locations in background for accurate slider & % progress
        void instance.ready.then(async () => {
          if (cancelled || !instance) return;
          try {
            await instance.locations.generate(1200);
            if (!cancelled) {
              setLocationsReady(true);
              const totalLocs = Math.max(1, instance.locations.length());
              void readingApi.saveBookMeta(book.id, totalLocs, null);
            }
          } catch {
            /* location gen best effort */
          }
        });
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          onError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      navActionRef.current = null;
      renditionRef.current = null;
      epubBookRef.current = null;
      try {
        instance?.destroy();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, mode]);

  // Dynamic theme & font-size updates without reloading EPUB
  useEffect(() => {
    const r = renditionRef.current;
    if (!r) return;
    r.themes.select(theme);
    r.themes.fontSize(`${fontSizePct}%`);
  }, [theme, fontSizePct]);

  // Expose navigation controls to ReadingBookPage bottom bar / keyboard
  useEffect(() => {
    navActionRef.current = {
      next: () => {
        void renditionRef.current?.next();
      },
      prev: () => {
        void renditionRef.current?.prev();
      },
      goToPct: (pct0to100: number) => {
        const b = epubBookRef.current;
        const r = renditionRef.current;
        if (!b || !r || !locationsReady) return;
        const cfi = b.locations.cfiFromPercentage(Math.max(0, Math.min(1, pct0to100 / 100)));
        if (cfi) void r.display(cfi);
      },
    };
  }, [navActionRef, locationsReady]);

  const openChapter = useCallback(
    (href: string) => {
      void renditionRef.current?.display(href);
      onCloseToc();
    },
    [onCloseToc]
  );

  const renderTocItems = (items: NavItem[], depth = 0): React.ReactNode =>
    items.map((item) => (
      <div key={item.id || item.href}>
        <button
          className="rbk-toc-item"
          style={{ paddingLeft: 14 + depth * 14 }}
          onClick={() => openChapter(item.href)}
        >
          {item.label.trim()}
        </button>
        {item.subitems && item.subitems.length > 0 && renderTocItems(item.subitems, depth + 1)}
      </div>
    ));

  return (
    <div
      className="rbk-epub-stage"
      style={{ backgroundColor: EPUB_THEMES[theme].bg }}
      onClick={(e) => e.stopPropagation()}
    >
      {loading && (
        <div className="rbk-loader">
          <div>EPUB…</div>
        </div>
      )}
      <div ref={containerRef} className="rbk-epub-container" />

      {tocOpen && (
        <div className="rbk-toc-drawer" onClick={(e) => e.stopPropagation()}>
          <div className="rbk-toc-head">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <List size={15} />
              Chapters
            </span>
            <button className="rbk-icon-btn" onClick={onCloseToc}>
              <X size={15} />
            </button>
          </div>
          <div className="rbk-toc-list">
            {toc.length === 0 ? (
              <div className="rbk-toc-empty">—</div>
            ) : (
              renderTocItems(toc)
            )}
          </div>
        </div>
      )}
    </div>
  );
}
