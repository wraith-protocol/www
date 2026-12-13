import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import es from './es.json';
import pt from './pt.json';

export const SUPPORTED_LOCALES = ['en', 'es', 'pt'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

const STORAGE_KEY = 'wraith-locale';

// Last locale chosen in this session. Set before any persistence attempt so a
// language switch survives denied storage; also the only storage available
// during SSR, where `localStorage` does not exist.
let volatileLocale: Locale | null = null;

function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const localeStorage = {
  get(): string | null {
    if (volatileLocale !== null) return volatileLocale;
    try {
      return getStorage()?.getItem(STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  },
  set(locale: Locale): void {
    volatileLocale = locale;
    try {
      getStorage()?.setItem(STORAGE_KEY, locale);
    } catch {
      // Persistence denied (private mode, quota, blocked storage). The
      // in-memory value above keeps the switch working for this session.
    }
  },
};

function detectLocale(): Locale {
  const saved = localeStorage.get();
  if (isSupportedLocale(saved)) return saved;

  try {
    const browser = globalThis.navigator?.language?.split('-')[0];
    if (isSupportedLocale(browser)) return browser;
  } catch {
    // No navigator (SSR): fall through to the default locale.
  }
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
  if (!isSupportedLocale(lang)) return;
  localeStorage.set(lang);
  void i18n.changeLanguage(lang);
}

export default i18n;
