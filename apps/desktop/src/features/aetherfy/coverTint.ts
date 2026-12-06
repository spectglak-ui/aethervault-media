import { useEffect, useState } from "react";

const DEFAULT_RGB = "124, 92, 255";
const CACHE_LIMIT = 60;
const rgbCache = new Map<string, string>();

function storeCache(url: string, rgb: string) {
  if (rgbCache.size >= CACHE_LIMIT) {
    const oldest = rgbCache.keys().next().value;
    if (oldest) rgbCache.delete(oldest);
  }
  rgbCache.set(url, rgb);
}

/**
 * Extrait une couleur d'accent dominante depuis une pochette via un canvas
 * minuscule (16×16) exécuté une seule fois par URL (zéro boucle GPU/rAF).
 */
export function extractDominantRgb(url: string): Promise<string | null> {
  if (!url) return Promise.resolve(null);
  const cached = rgbCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;

    const finish = (rgb: string | null) => {
      if (settled) return;
      settled = true;
      if (rgb) storeCache(url, rgb);
      resolve(rgb);
    };

    const timer = window.setTimeout(() => finish(null), 3500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const size = 16;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        let weightSum = 0;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 180) continue;

          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const lum = (max + min) / 510; // 0..1
          if (lum < 0.1 || lum > 0.92) continue;

          const sat = max === 0 ? 0 : (max - min) / max;
          const weight = 0.25 + sat * 2.2;
          rSum += r * weight;
          gSum += g * weight;
          bSum += b * weight;
          weightSum += weight;
        }

        if (weightSum <= 0) {
          finish(null);
          return;
        }

        let r = Math.round(rSum / weightSum);
        let g = Math.round(gSum / weightSum);
        let b = Math.round(bSum / weightSum);

        // Légère remontée de luminance si trop sombre sur fond AetherVault
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        if (lum < 0.36 && lum > 0.01) {
          const boost = Math.min(1.65, 0.38 / lum);
          r = Math.min(245, Math.round(r * boost));
          g = Math.min(245, Math.round(g * boost));
          b = Math.min(245, Math.round(b * boost));
        }

        finish(`${r}, ${g}, ${b}`);
      } catch {
        // Canvas tainted (CORS manquant sur la source d'image)
        finish(null);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };

    img.src = url;
  });
}

export function useCoverTint(
  coverUrl: string | null | undefined,
  fallbackRgb: string = DEFAULT_RGB,
): string {
  const [rgb, setRgb] = useState<string>(() =>
    coverUrl ? (rgbCache.get(coverUrl) ?? fallbackRgb) : fallbackRgb,
  );

  useEffect(() => {
    if (!coverUrl) {
      setRgb(fallbackRgb);
      return;
    }
    const cached = rgbCache.get(coverUrl);
    if (cached) {
      setRgb(cached);
      return;
    }
    let alive = true;
    void extractDominantRgb(coverUrl).then((found) => {
      if (!alive) return;
      setRgb(found ?? fallbackRgb);
    });
    return () => {
      alive = false;
    };
  }, [coverUrl, fallbackRgb]);

  return rgb;
}
