/**
 * The locale must keep working when the browser refuses localStorage access
 * (old Safari private mode, blocked cookies, sandboxed iframes) or when there
 * is no browser at all (SSR). `src/i18n` initialises i18next on import, so
 * every boot scenario prepares the environment, resets the module registry and
 * imports the module again.
 */

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import pt from '../i18n/pt.json';

const HEADINGS = { en: en.hero.heading, es: es.hero.heading, pt: pt.hero.heading };
const RAW_KEY_RE = /\b(?:hero|header|features|footer|seo)\.[a-zA-Z]/;

// Stubbed globally by src/test/setup.ts; vi.unstubAllGlobals() drops them too.
const SETUP_GLOBALS = {
  IntersectionObserver: globalThis.IntersectionObserver,
  requestAnimationFrame: globalThis.requestAnimationFrame,
};

function denied(): never {
  throw new DOMException('denied', 'SecurityError');
}

function blockGetItem() {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
}

function blockSetItem() {
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
}

function browserLanguage(language: string | undefined) {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(language as string);
}

async function bootI18n() {
  vi.resetModules();
  return import('../i18n');
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const [name, value] of Object.entries(SETUP_GLOBALS)) vi.stubGlobal(name, value);
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  const { default: i18n } = await import('../i18n');
  await i18n.changeLanguage('en');
});

describe('boot with a blocked getItem', () => {
  it.each([
    ['es-ES', 'es'],
    ['pt-BR', 'pt'],
    ['en-US', 'en'],
  ])('imports without throwing and uses navigator.language %s', async (language, expected) => {
    blockGetItem();
    browserLanguage(language);

    const { default: i18n, detectLocale } = await bootI18n();

    expect(i18n.language).toBe(expected);
    expect(detectLocale()).toBe(expected);
  });

  it.each([
    ['/', 'en'],
    ['/es', 'es'],
    ['/pt', 'pt'],
  ] as const)(
    'renders %s translated into %s without raw keys',
    { timeout: 30_000 },
    async (path, locale) => {
      blockGetItem();
      window.history.replaceState({}, '', path);

      const { default: i18n } = await bootI18n();
      const { default: App } = await import('../App');
      render(<App />);

      const wait = { timeout: 10_000 };
      await waitFor(() => expect(i18n.language).toBe(locale), wait);
      expect(
        await screen.findByRole('heading', { level: 1, name: HEADINGS[locale] }, wait),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(RAW_KEY_RE);
    },
  );
});

describe('switch with a blocked setItem (volatile mode)', () => {
  it('changeLocale does not throw and still switches the language', async () => {
    const { default: i18n, changeLocale } = await bootI18n();
    const setItem = blockSetItem();

    expect(() => changeLocale('es')).not.toThrow();

    await waitFor(() => expect(i18n.language).toBe('es'));
    expect(setItem).toHaveBeenCalledWith('wraith-locale', 'es');
    expect(i18n.t('hero.heading')).toBe(es.hero.heading);
  });

  it('remembers the choice in memory for the rest of the page', async () => {
    const { changeLocale, detectLocale } = await bootI18n();
    blockSetItem();
    blockGetItem();

    changeLocale('pt');

    expect(detectLocale()).toBe('pt');
  });

  it('updates the visible text when the Header language button is clicked', async () => {
    browserLanguage('en-US');
    const { default: i18n } = await bootI18n();
    const { MemoryRouter } = await import('react-router-dom');
    const { ThemeProvider } = await import('../context/ThemeContext');
    const { default: Header } = await import('../components/Header');
    blockSetItem();

    render(
      <ThemeProvider>
        <MemoryRouter>
          <Header />
        </MemoryRouter>
      </ThemeProvider>,
    );

    const user = userEvent.setup();
    expect(screen.getByRole('link', { name: en.header.nav.roadmap })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /ES$/ });
    await act(() => user.click(toggle));

    await waitFor(() => expect(i18n.language).toBe('es'));
    expect(await screen.findByRole('link', { name: es.header.nav.roadmap })).toBeInTheDocument();
  });
});

describe('saved locale', () => {
  it.each(['fr', 'es-MX', '', 'garbage{}'])(
    'ignores the invalid saved value %j and uses the browser language',
    async (saved) => {
      localStorage.setItem('wraith-locale', saved);
      browserLanguage('pt-BR');

      const { default: i18n } = await bootI18n();

      expect(i18n.language).toBe('pt');
    },
  );

  it('ignores an invalid saved value and falls back to en', async () => {
    localStorage.setItem('wraith-locale', 'fr');
    browserLanguage('de-DE');

    const { default: i18n } = await bootI18n();

    expect(i18n.language).toBe('en');
  });

  it('uses a valid saved value', async () => {
    localStorage.setItem('wraith-locale', 'pt');
    browserLanguage('es-ES');

    const { default: i18n } = await bootI18n();

    expect(i18n.language).toBe('pt');
  });

  it('persists the chosen locale when storage works', async () => {
    const { changeLocale } = await bootI18n();

    changeLocale('es');

    expect(localStorage.getItem('wraith-locale')).toBe('es');
  });
});

/**
 * The shared Vitest setup file touches DOM globals (HTMLCanvasElement,
 * window.matchMedia), so a file running in Vitest's node environment cannot
 * load it. This block
 * reproduces the server environment instead by removing `window`,
 * `localStorage` and `navigator` before re-importing the module.
 */
describe('SSR (no window, no localStorage)', () => {
  it('imports without throwing and falls back to en', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('navigator', undefined);

    const { default: i18n, detectLocale, changeLocale } = await bootI18n();

    expect(i18n.language).toBe('en');
    expect(detectLocale()).toBe('en');
    expect(() => changeLocale('es')).not.toThrow();
  });

  it("uses the runtime navigator's language when one exists", async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('navigator', { language: 'es-ES' });

    const { default: i18n } = await bootI18n();

    expect(i18n.language).toBe('es');
  });
});
