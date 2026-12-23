/**
 * Locale persistence that never blocks the visible language switch.
 *
 * Browsers can refuse storage access (old Safari private mode, blocked
 * cookies, sandboxed iframes) and throw from `getItem`/`setItem`. When that
 * happens the last chosen locale is kept in memory for the life of the page
 * (volatile mode) instead of failing.
 */

export const LOCALE_STORAGE_KEY = 'wraith-locale';

let volatileLocale: string | null = null;

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readSavedLocale(): string | null {
  if (volatileLocale !== null) return volatileLocale;
  try {
    return getStorage()?.getItem(LOCALE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function persistLocale(lang: string): boolean {
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(LOCALE_STORAGE_KEY, lang);
      volatileLocale = null;
      return true;
    } catch {
      // Blocked or over quota: fall through to volatile mode.
    }
  }
  volatileLocale = lang;
  return false;
}
