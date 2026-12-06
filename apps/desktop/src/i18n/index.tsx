import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { en } from "./locales/en";
import { fr, type TranslationSchema } from "./locales/fr";
import { LS_LOCALE, SUPPORTED_LOCALES, type Locale } from "./types";

export { LS_LOCALE, SUPPORTED_LOCALES, type Locale } from "./types";

type LeafPaths<T, Prefix extends string = ""> = T extends string
  ? Prefix
  : {
      [K in keyof T & string]: LeafPaths<
        T[K],
        Prefix extends "" ? K : `${Prefix}.${K}`
      >;
    }[keyof T & string];

export type TranslationKey = LeafPaths<typeof fr>;

const DICTS: Record<Locale, TranslationSchema> = { fr, en };
const LOCALE_CHANGED_EVENT = "avm-locale-changed";

export function isLocale(value: string | null | undefined): value is Locale {
  return value === "fr" || value === "en";
}

export function detectSystemLocale(): Locale {
  try {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("fr")) return "fr";
    if (lang.startsWith("en")) return "en";
  } catch {
    // Fallback below.
  }
  return "fr";
}

export function hasChosenLocale(): boolean {
  try {
    return isLocale(window.localStorage.getItem(LS_LOCALE));
  } catch {
    return false;
  }
}

export function getStoredLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LS_LOCALE);
    if (isLocale(stored)) return stored;
  } catch {
    // Ignore storage errors.
  }
  return detectSystemLocale();
}

export function setStoredLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LS_LOCALE, locale);
  } catch {
    // Ignore storage errors.
  }
  document.documentElement.lang = locale;
  window.dispatchEvent(new CustomEvent<Locale>(LOCALE_CHANGED_EVENT, { detail: locale }));
}

function lookupPath(dict: TranslationSchema, path: string): string | null {
  let current: unknown = dict;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : null;
}

export function translate(
  key: TranslationKey,
  vars?: Record<string, string | number>,
  locale: Locale = getStoredLocale(),
): string {
  let text = lookupPath(DICTS[locale], key) ?? lookupPath(DICTS.fr, key) ?? key;
  if (vars) {
    for (const [varName, value] of Object.entries(vars)) {
      text = text.split(`{${varName}}`).join(String(value));
    }
  }
  return text;
}

const BUILTIN_CATEGORY_KEYS: Record<string, TranslationKey> = {
  movies: "nav.categories.movies",
  series: "nav.categories.series",
  anime: "nav.categories.anime",
  animes: "nav.categories.anime",
  documentaries: "nav.categories.documentaries",
  books: "nav.categories.books",
  reading: "nav.categories.reading",
  private: "nav.categories.private",
  music: "nav.categories.music",
};

export function translateCategoryName(
  categoryKey: string,
  fallbackName: string,
  locale: Locale = getStoredLocale(),
): string {
  const mapped = BUILTIN_CATEGORY_KEYS[categoryKey.toLowerCase()];
  if (!mapped) return fallbackName;
  return translate(mapped, undefined, locale);
}

interface I18nContextValue {
  locale: Locale;
  dateLocale: string;
  setLocale: (next: Locale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  translateCategory: (categoryKey: string, fallbackName: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => getStoredLocale());

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const onLocaleEvent = (event: Event) => {
      const next = (event as CustomEvent<Locale>).detail;
      if (isLocale(next)) setLocaleState(next);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === LS_LOCALE && isLocale(event.newValue)) {
        setLocaleState(event.newValue);
      }
    };
    window.addEventListener(LOCALE_CHANGED_EVENT, onLocaleEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(LOCALE_CHANGED_EVENT, onLocaleEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    setStoredLocale(next);
  }, []);

  const value = useMemo<I18nContextValue>(() => {
    const meta =
      SUPPORTED_LOCALES.find((item) => item.code === locale) ?? SUPPORTED_LOCALES[0];
    return {
      locale,
      dateLocale: meta.dateLocale,
      setLocale,
      t: (key, vars) => translate(key, vars, locale),
      translateCategory: (categoryKey, fallbackName) =>
        translateCategoryName(categoryKey, fallbackName, locale),
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx) return ctx;
  const fallback = getStoredLocale();
  const meta =
    SUPPORTED_LOCALES.find((item) => item.code === fallback) ?? SUPPORTED_LOCALES[0];
  return {
    locale: fallback,
    dateLocale: meta.dateLocale,
    setLocale: setStoredLocale,
    t: (key, vars) => translate(key, vars, fallback),
    translateCategory: (categoryKey, fallbackName) =>
      translateCategoryName(categoryKey, fallbackName, fallback),
  };
}
