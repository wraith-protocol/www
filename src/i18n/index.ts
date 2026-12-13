import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import es from './es.json';
import pt from './pt.json';

export const SUPPORTED_LOCALES = ['en', 'es', 'pt'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

/** Key used to remember the visitor's explicit language choice. */
export const LOCALE_STORAGE_KEY = 'wraith-locale';

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Language choices made while storage is unavailable live here, so a switch
 * still applies to the running app instead of being dropped.
 */
const volatileLocale = new Map<string, string>();

/**
 * Reaching localStorage can throw: Safari private mode, blocked cookies, a
 * policy-restricted iframe, or no window at all during SSR. Storage is an
 * optimisation, not a requirement, so every access is guarded.
 */
function persistentStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStoredLocale(): string | null {
  const stored = volatileLocale.get(LOCALE_STORAGE_KEY) ?? null;
  if (stored !== null) return stored;
  try {
    return persistentStorage()?.getItem(LOCALE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: Locale): void {
  volatileLocale.set(LOCALE_STORAGE_KEY, locale);
  try {
    persistentStorage()?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Persistence failed; the in-memory choice above still drives this session.
  }
}

function browserLocale(): string {
  const language = typeof navigator === 'undefined' ? '' : navigator.language;
  return typeof language === 'string' ? language : '';
}

function detectLocale(): Locale {
  const saved = readStoredLocale();
  if (isSupportedLocale(saved)) return saved;
  const browser = browserLocale().split('-')[0];
  if (isSupportedLocale(browser)) return browser;
  return 'en';
}

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    es: { translation: es },
    pt: { translation: pt },
  },
  lng: detectLocale(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export function changeLocale(lang: Locale): void {
  writeStoredLocale(lang);
  void i18n.changeLanguage(lang);
}

export default i18n;
