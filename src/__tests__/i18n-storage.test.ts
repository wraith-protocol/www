import { afterEach, describe, expect, it, vi } from 'vitest';

const originalLocalStorage = window.localStorage;

function denyStorage(): void {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('storage is disabled', 'SecurityError');
    },
  });
}

afterEach(() => {
  vi.resetModules();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: originalLocalStorage });
});

describe('locale persistence', () => {
  it('boots to the browser locale when reading storage throws', async () => {
    denyStorage();

    const module = await import('../i18n');

    expect(module.default.language).toBe('en');
  });

  it('keeps a language switch in memory when writing storage throws', async () => {
    denyStorage();

    const module = await import('../i18n');
    module.changeLocale('es');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(module.default.language).toBe('es');
  });

  it('ignores a saved locale that is no longer supported', async () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (key === 'wraith-locale' ? 'de' : null),
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    });

    const module = await import('../i18n');

    expect(module.default.language).toBe('en');
  });

  it('restores a supported saved locale', async () => {
    const store = new Map<string, string>([['wraith-locale', 'pt']]);
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });

    const module = await import('../i18n');

    expect(module.default.language).toBe('pt');
  });

  it('reports supported locales', async () => {
    const module = await import('../i18n');

    expect(module.isSupportedLocale('es')).toBe(true);
    expect(module.isSupportedLocale('de')).toBe(false);
    expect(module.isSupportedLocale(null)).toBe(false);
  });
});
