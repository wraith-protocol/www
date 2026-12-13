// @vitest-environment node
/**
 * SSR bootstrap for the i18n module.
 *
 * Runs in a plain Node environment (no window, localStorage, or navigator),
 * which is how the module evaluates when a page is rendered on a server.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LOCALES, type Locale } from '../i18n';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import pt from '../i18n/pt.json';

const HEADINGS: Record<Locale, string> = {
  en: en.hero.heading as string,
  es: es.hero.heading as string,
  pt: pt.hero.heading as string,
};

async function importFreshI18n() {
  vi.resetModules();
  return import('../i18n');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('i18n module in a Node (SSR) environment', () => {
  it('has no storage or navigator globals to read', () => {
    expect(typeof (globalThis as { localStorage?: unknown }).localStorage).not.toBe('object');
  });

  it('imports and defaults to English without storage or navigator', async () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('navigator', undefined);
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('en');
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.en);
  });

  it('switches through every locale in memory without storage', async () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('navigator', undefined);
    const fresh = await importFreshI18n();

    for (const locale of SUPPORTED_LOCALES) {
      fresh.changeLocale(locale);
      await vi.waitFor(() => expect(fresh.default.language).toBe(locale));
      expect(fresh.default.t('hero.heading')).toBe(HEADINGS[locale]);
    }
  });
});
