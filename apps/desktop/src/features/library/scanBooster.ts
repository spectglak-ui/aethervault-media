export interface ScanDiscoveryCard {
  id: number;
  category_id: number;
  kind: "movie" | "series" | string;
  name: string;
  year: number | null;
  rating: number | null;
  poster: string | null;
  banner: string | null;
  description: string | null;
}

export interface ScanDiscoveriesPayload {
  library_id: number;
  library_name: string;
  category_id: number;
  category_key: string;
  category_name: string;
  total_added_files: number;
  total_new_titles: number;
  cards: ScanDiscoveryCard[];
}

const STORAGE_KEY = "avm-scan-booster-enabled";
export const SCAN_BOOSTER_CHANGED_EVENT = "avm-scan-booster-changed";

export function isScanBoosterEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setScanBoosterEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
    window.dispatchEvent(new Event(SCAN_BOOSTER_CHANGED_EVENT));
  } catch {
    // best-effort
  }
}

export type BoosterRarity = "prism" | "holo" | "silver";

export function cardRarity(rating: number | null | undefined): BoosterRarity {
  if (typeof rating === "number" && rating >= 8.0) return "prism";
  if (typeof rating === "number" && rating >= 6.8) return "holo";
  return "silver";
}

export interface CategoryBoosterPalette {
  accentRgb: string;
  secondaryRgb: string;
  edition: string;
}

export function categoryBoosterPalette(categoryKey: string): CategoryBoosterPalette {
  switch (categoryKey) {
    case "movies":
      return { accentRgb: "124, 92, 255", secondaryRgb: "236, 72, 153", edition: "CINEMA" };
    case "series":
      return { accentRgb: "34, 211, 238", secondaryRgb: "59, 130, 246", edition: "SERIES" };
    case "anime":
      return { accentRgb: "244, 63, 94", secondaryRgb: "168, 85, 247", edition: "ANIME" };
    case "documentaries":
      return { accentRgb: "245, 158, 11", secondaryRgb: "16, 185, 129", edition: "DOCS" };
    default:
      return { accentRgb: "124, 92, 255", secondaryRgb: "46, 196, 182", edition: "VAULT" };
  }
}
