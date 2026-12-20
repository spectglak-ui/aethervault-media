import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { readingApi, type ReadingBook } from "../reading/api";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PdfDisplayMode = "spread" | "simple" | "scroll";

interface PdfBookReaderProps {
  book: ReadingBook;
  mode: PdfDisplayMode;
  isRtl: boolean;
  zoom: number;
  filterClass: string;
  currentPage: number;
  jumpNonce: number;
  onPageChange: (pageIndex: number, totalPages: number) => void;
  onTotalPages: (totalPages: number) => void;
  onError: (msg: string) => void;
  onToggleUi: () => void;
}

interface PdfPageCanvasProps {
  doc: PDFDocumentProxy;
  pageNumber: number; // 1-based
  zoom: number;
  active: boolean;
  className?: string;
}

function PdfPageCanvas({ doc, pageNumber, zoom, active, className }: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const taskRef = useRef<RenderTask | null>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    if (!active || pageNumber < 1 || pageNumber > doc.numPages) return;
    let cancelled = false;
    setRendered(false);

    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const maxH = Math.max(window.innerHeight - 40, 480);
        const maxW = Math.max(window.innerWidth - 40, 480);
        const fitScale = Math.min(maxH / baseViewport.height, maxW / baseViewport.width, 2.2);
        const cssScale = Math.max(0.4, fitScale * zoom);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale * dpr });

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

        if (taskRef.current) {
          try {
            taskRef.current.cancel();
          } catch {
            /* ignore cancel race */
          }
        }
        const task = page.render({ canvasContext: ctx, viewport, canvas });
        taskRef.current = task;
        await task.promise;
        if (!cancelled) setRendered(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!cancelled && !msg.toLowerCase().includes("cancel")) {
          // Silently ignore transient cancellation errors; real errors leave placeholder
        }
      }
    })();

    return () => {
      cancelled = true;
      if (taskRef.current) {
        try {
          taskRef.current.cancel();
        } catch {
          /* ignore */
        }
      }
    };
  }, [doc, pageNumber, zoom, active]);

  return (
    <canvas
      ref={canvasRef}
      className={`rbk-pdf-canvas ${rendered ? "rbk-pdf-canvas--ready" : ""} ${className ?? ""}`}
    />
  );
}

export function PdfBookReader({
  book,
  mode,
  isRtl,
  zoom,
  filterClass,
  currentPage,
  jumpNonce,
  onPageChange,
  onTotalPages,
  onError,
  onToggleUi,
}: PdfBookReaderProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [docLoading, setDocLoading] = useState(true);
  const [visibleScrollPages, setVisibleScrollPages] = useState<Set<number>>(() => new Set([0, 1, 2]));
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const programmaticScrollRef = useRef(false);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  useEffect(() => {
    if (zoom <= 1) setPan({ x: 0, y: 0 });
  }, [zoom, currentPage, mode]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: PDFDocumentProxy | null = null;
    setDocLoading(true);

    (async () => {
      try {
        const isDiffuser =
          typeof document !== "undefined" &&
          document.documentElement.getAttribute("data-diffuser") === "1";
        if (isDiffuser) {
          const buf = await readingApi.readBinary(book.id);
          loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
          loadedDoc = await loadingTask.promise;
        } else {
          try {
            const url = convertFileSrc(book.path);
            loadingTask = pdfjsLib.getDocument({ url });
            loadedDoc = await loadingTask.promise;
          } catch {
            const buf = await readingApi.readBinary(book.id);
            loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
            loadedDoc = await loadingTask.promise;
          }
        }
        if (cancelled) {
          void loadingTask?.destroy();
          return;
        }
        setDoc(loadedDoc);
        onTotalPages(loadedDoc.numPages);

        // Save exact page count and generate page 1 cover thumbnail if missing
        if (book.page_count !== loadedDoc.numPages || !book.cover_path) {
          let coverDataUrl: string | null = null;
          if (!book.cover_path) {
            try {
              const p1 = await loadedDoc.getPage(1);
              const vp1 = p1.getViewport({ scale: 1 });
              const thumbScale = Math.min(480 / vp1.width, 720 / vp1.height, 1.5);
              const vp = p1.getViewport({ scale: thumbScale });
              const canvas = document.createElement("canvas");
              canvas.width = Math.max(1, Math.floor(vp.width));
              canvas.height = Math.max(1, Math.floor(vp.height));
              const ctx = canvas.getContext("2d");
              if (ctx) {
                await p1.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
                coverDataUrl = canvas.toDataURL("image/jpeg", 0.85);
              }
            } catch {
              /* cover generation best effort */
            }
          }
          void readingApi.saveBookMeta(book.id, loadedDoc.numPages, coverDataUrl);
        }
      } catch (err) {
        if (!cancelled) {
          onError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setDocLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.path]);

  // Scroll mode: jump on initial mount or explicit jumpNonce
  useEffect(() => {
    if (mode !== "scroll" || !doc) return;
    const el = itemRefs.current[currentPage];
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollIntoView({ block: "start", behavior: jumpNonce > 0 ? "smooth" : "auto" });
    const t = window.setTimeout(() => {
      programmaticScrollRef.current = false;
    }, 450);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, doc, jumpNonce]);

  // Scroll mode: observe visible pages for lazy rendering and progress updates
  useEffect(() => {
    if (mode !== "scroll" || !doc) return;
    const root = scrollContainerRef.current;
    if (!root) return;

    const io = new IntersectionObserver(
      (entries) => {
        let topMost: number | null = null;
        setVisibleScrollPages((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const idx = Number((e.target as HTMLElement).dataset.pageIndex);
            if (Number.isNaN(idx)) continue;
            if (e.isIntersecting) {
              for (let k = Math.max(0, idx - 2); k <= Math.min(doc.numPages - 1, idx + 3); k++) {
                next.add(k);
              }
              if (topMost === null || idx < topMost) topMost = idx;
            }
          }
          return next;
        });
        if (!programmaticScrollRef.current && topMost !== null) {
          onPageChange(topMost, doc.numPages);
        }
      },
      { root, threshold: 0.25 }
    );

    itemRefs.current.forEach((el) => {
      if (el) io.observe(el);
    });
    return () => io.disconnect();
  }, [mode, doc, onPageChange]);

  const spreadPages = useMemo(() => {
    if (!doc) return [];
    if (mode !== "spread") return [currentPage];
    if (currentPage === 0) return [0];
    const leftBase = currentPage % 2 === 1 ? currentPage : currentPage - 1;
    const rightBase = leftBase + 1 < doc.numPages ? leftBase + 1 : null;
    const pair = rightBase !== null ? [leftBase, rightBase] : [leftBase];
    return isRtl ? [...pair].reverse() : pair;
  }, [doc, mode, currentPage, isRtl]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (zoom <= 1) return;
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
    },
    [zoom, pan]
  );

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
    setPan({ x: d.origX + dx, y: d.origY + dy });
  }, []);

  const handleMouseUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || !d.moved) {
      onToggleUi();
    }
  }, [onToggleUi]);

  if (docLoading || !doc) {
    return (
      <div className="rbk-loader">
        <div>PDF…</div>
      </div>
    );
  }

  if (mode === "scroll") {
    return (
      <div
        ref={scrollContainerRef}
        className={`rbk-vertical ${filterClass}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleUi();
        }}
      >
        {Array.from({ length: doc.numPages }, (_, i) => (
          <div
            key={i}
            ref={(el) => {
              itemRefs.current[i] = el;
            }}
            data-page-index={i}
            className="rbk-vertical__item rbk-pdf-scroll-item"
          >
            <PdfPageCanvas
              doc={doc}
              pageNumber={i + 1}
              zoom={zoom}
              active={visibleScrollPages.has(i) || Math.abs(i - currentPage) <= 2}
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className={`rbk-pdf-stage ${filterClass}`}
      style={{
        transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
        cursor: zoom > 1 ? "grab" : "default",
      }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onClick={(e) => e.stopPropagation()}
    >
      <div className={`rbk-pdf-spread ${spreadPages.length > 1 ? "rbk-pdf-spread--double" : ""}`}>
        {spreadPages.map((pIdx) => (
          <PdfPageCanvas
            key={pIdx}
            doc={doc}
            pageNumber={pIdx + 1}
            zoom={zoom}
            active
          />
        ))}
      </div>
    </div>
  );
}
