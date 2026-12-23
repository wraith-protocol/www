import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import es from './es.json';
import pt from './pt.json';
import { persistLocale, readSavedLocale } from './storage';

export const SUPPORTED_LOCALES = ['en', 'es', 'pt'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

function isLocale(value: string | null | undefined): value is Locale {
  return !!value && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function detectLocale(): Locale {
  const saved = readSavedLocale();
  if (isLocale(saved)) return saved;
  const browser = typeof navigator === 'undefined' ? undefined : navigator.language?.split('-')[0];
  if (isLocale(browser)) return browser;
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
  void i18n.changeLanguage(lang);
  persistLocale(lang);
}

export default i18n;
