/**
 * Locale bootstrap when storage is unavailable.
 *
 * The i18n module reads localStorage during evaluation, so a throwing
 * getItem (or a missing localStorage/navigator under SSR) must not stop the
 * app from booting, and a throwing setItem must not stop a language switch.
 * Fresh imports after vi.resetModules() re-run that bootstrap.
 */

import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n, { changeLocale, SUPPORTED_LOCALES, type Locale } from '../i18n';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import pt from '../i18n/pt.json';

const HEADINGS: Record<Locale, string> = {
  en: en.hero.heading as string,
  es: es.hero.heading as string,
  pt: pt.hero.heading as string,
};

function Probe() {
  const { t } = useTranslation();
  return <p>{t('hero.heading')}</p>;
}

async function importFreshI18n() {
  vi.resetModules();
  return import('../i18n');
}

function denyGetItem() {
  return vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('storage denied');
  });
}

function denySetItem() {
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('storage denied');
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  try {
    localStorage.clear();
  } catch {
    // Storage access itself was replaced in a test and already restored.
  }
  await i18n.changeLanguage('en');
});

describe('blocked storage at bootstrap', () => {
  it('boots in the fallback locale when getItem throws during module evaluation', async () => {
    denyGetItem();
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('en');
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.en);
  });

  it('boots when accessing localStorage itself throws', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('storage access denied');
      },
    });
    try {
      const fresh = await importFreshI18n();
      expect(fresh.default.language).toBe('en');
      expect(fresh.default.t('hero.heading')).toBe(HEADINGS.en);
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'localStorage', descriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it('switches through every locale in volatile mode when getItem and setItem throw', async () => {
    denyGetItem();
    denySetItem();
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('en');

    for (const locale of SUPPORTED_LOCALES) {
      fresh.changeLocale(locale);
      await waitFor(() => expect(fresh.default.language).toBe(locale));
      expect(fresh.default.t('hero.heading')).toBe(HEADINGS[locale]);
    }
  });
});

describe('blocked storage on language switch', () => {
  it('still updates the rendered UI in every locale when setItem throws', async () => {
    denySetItem();
    render(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    );
    expect(await screen.findByText(HEADINGS.en)).toBeInTheDocument();

    for (const locale of SUPPORTED_LOCALES) {
      changeLocale(locale);
      expect(await screen.findByText(HEADINGS[locale])).toBeInTheDocument();
      expect(i18n.language).toBe(locale);
    }
  });
});

describe('invalid saved locale', () => {
  it('falls back to the browser locale when the saved value is unsupported', async () => {
    localStorage.setItem('wraith-locale', 'fr');
    vi.stubGlobal('navigator', { language: 'es-ES' });
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('es');
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.es);
  });

  it('falls back to English when the saved value is unsupported and the browser locale is too', async () => {
    localStorage.setItem('wraith-locale', 'not-a-locale');
    vi.stubGlobal('navigator', { language: 'de-DE' });
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('en');
  });

  it('still honours a valid saved locale', async () => {
    localStorage.setItem('wraith-locale', 'pt');
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('pt');
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.pt);
  });
});

describe('SSR bootstrap (no storage or navigator globals)', () => {
  it('imports, defaults to English, and switches language in memory', async () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('navigator', undefined);
    const fresh = await importFreshI18n();
    expect(fresh.default.language).toBe('en');
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.en);

    fresh.changeLocale('es');
    await waitFor(() => expect(fresh.default.language).toBe('es'));
    expect(fresh.default.t('hero.heading')).toBe(HEADINGS.es);
  });
});
