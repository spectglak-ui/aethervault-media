export type Locale = "fr" | "en";

export interface LocaleMeta {
  code: Locale;
  nativeName: string;
  englishName: string;
  dateLocale: string;
}

export const SUPPORTED_LOCALES: readonly LocaleMeta[] = [
  {
    code: "fr",
    nativeName: "Français",
    englishName: "French",
    dateLocale: "fr-FR",
  },
  {
    code: "en",
    nativeName: "English",
    englishName: "English",
    dateLocale: "en-US",
  },
] as const;

export const LS_LOCALE = "avm-locale";

export type DeepString<T> = {
  [K in keyof T]: T[K] extends string ? string : DeepString<T[K]>;
};
