/**
 * Cache mémoire borné pour les vignettes chiffrées du coffre privé
 * (évite de ré-invoquer Rust + décoder en base64 à chaque pagination ou
 * changement d'onglet dans VaultGallery). Vidé au verrouillage du coffre.
 */
const MAX_ENTRIES = 450;
const thumbCache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

export function getCachedPrivateThumb(
  key: string,
  fetcher: () => Promise<string | null>
): Promise<string | null> {
  if (thumbCache.has(key)) {
    const val = thumbCache.get(key) ?? null;
    // Rafraîchit la position LRU
    thumbCache.delete(key);
    thumbCache.set(key, val);
    return Promise.resolve(val);
  }
  const existing = inflight.get(key);
  if (existing) return existing;

  const p = fetcher()
    .then((data) => {
      inflight.delete(key);
      if (thumbCache.size >= MAX_ENTRIES) {
        const oldest = thumbCache.keys().next().value;
        if (oldest !== undefined) thumbCache.delete(oldest);
      }
      thumbCache.set(key, data ?? null);
      return data ?? null;
    })
    .catch(() => {
      inflight.delete(key);
      return null;
    });
  inflight.set(key, p);
  return p;
}

export function invalidatePrivateThumbPrefix(prefix: string): void {
  for (const key of Array.from(thumbCache.keys())) {
    if (key.startsWith(prefix)) thumbCache.delete(key);
  }
}

export function invalidatePrivateThumbKey(key: string): void {
  thumbCache.delete(key);
}

export function clearPrivateThumbCache(): void {
  thumbCache.clear();
  inflight.clear();
}
