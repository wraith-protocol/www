import { useEffect, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import Header from './components/Header';
import Hero from './components/Hero';
import Features from './components/Features';
import Layout from './components/Layout';
import TrustStrip from './components/TrustStrip';
import PartnerStrip from './components/PartnerStrip';
import RouteBoundary from './components/RouteBoundary';
import { ThemeProvider } from './context/ThemeContext';
import { usePageSeo } from './utils/seo';
import { changeLocale, type Locale } from './i18n';
import { useScrollToHash } from './hooks/useScrollToHash';
import { lazyWithRetry } from './utils/lazyWithRetry';

// Lazy load below-the-fold homepage components
const StealthAnimation = lazyWithRetry(() => import('./components/StealthAnimation'));
const Architecture = lazyWithRetry(() => import('./components/Architecture'));
const ForDevelopers = lazyWithRetry(() => import('./components/ForDevelopers'));
const Chains = lazyWithRetry(() => import('./components/Chains'));
const StellarMetrics = lazyWithRetry(() => import('./components/StellarMetrics'));
const Compare = lazyWithRetry(() => import('./components/Compare'));
const Showcase = lazyWithRetry(() => import('./components/Showcase'));
const CaseStudiesStrip = lazyWithRetry(() => import('./components/CaseStudiesStrip'));
const EcosystemPartners = lazyWithRetry(() => import('./components/EcosystemPartners'));
const CtaStrip = lazyWithRetry(() => import('./components/CtaStrip'));
const Footer = lazyWithRetry(() => import('./components/Footer'));

// Lazy load pages
const Faq = lazyWithRetry(() => import('./pages/Faq'));
const Privacy = lazyWithRetry(() => import('./pages/Privacy'));
const Terms = lazyWithRetry(() => import('./pages/Terms'));
const Press = lazyWithRetry(() => import('./pages/Press'));
const Newsletter = lazyWithRetry(() => import('./pages/Newsletter'));
const UseCases = lazyWithRetry(() => import('./pages/UseCases'));
const CostCalculatorPage = lazyWithRetry(() => import('./pages/CostCalculatorPage'));
const Stellar = lazyWithRetry(() => import('./pages/Stellar'));
const Roadmap = lazyWithRetry(() => import('./pages/Roadmap'));
const Grants = lazyWithRetry(() => import('./pages/Grants'));
const CaseStudies = lazyWithRetry(() => import('./pages/CaseStudies'));
const Careers = lazyWithRetry(() => import('./pages/Careers'));
const About = lazyWithRetry(() => import('./pages/About'));
const Governance = lazyWithRetry(() => import('./pages/Governance'));
const Vitals = lazyWithRetry(() => import('./pages/Vitals'));
const Security = lazyWithRetry(() => import('./pages/Security'));
const ThreatModel = lazyWithRetry(() => import('./pages/ThreatModel'));
const Status = lazyWithRetry(() => import('./pages/Status'));
const NotFound = lazyWithRetry(() => import('./pages/NotFound'));
const Contributors = lazyWithRetry(() => import('./pages/Contributors'));
const Blog = lazyWithRetry(() => import('./pages/Blog'));
const Ecosystem = lazyWithRetry(() => import('./pages/Ecosystem'));
const ChainsPage = lazyWithRetry(() => import('./pages/Chains'));

/**
 * Sets the active locale based on the URL prefix, then renders `children`.
 * Used by locale-prefixed routes like /es/* and /pt/*.
 */
function LocaleScope({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  useEffect(() => {
    changeLocale(locale);
  }, [locale]);
  return <>{children}</>;
}

/**
 * Synchronises the i18n language with the URL.
 * When the user navigates to an unprefixed (English) route — i.e. a path that
 * does NOT start with /es or /pt — the locale is reset to English so that the
 * language state never lingers from a previous non-English visit.
 */
function LocaleSync() {
  const { pathname } = useLocation();
  useEffect(() => {
    const isLocalePrefixed = pathname.startsWith('/es') || pathname.startsWith('/pt');
    if (!isLocalePrefixed) {
      changeLocale('en');
    }
    // locale-prefixed routes are handled by LocaleScope; no action needed here.
  }, [pathname]);
  return null;
}

/**
 * Boundary around all routes. It clears a caught error when the pathname
 * changes, so one broken page does not stick after navigating away.
 */
function RoutesBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <RouteBoundary variant="page" resetKey={pathname}>
      {children}
    </RouteBoundary>
  );
}

function Home() {
  const seo = usePageSeo('home');
  useScrollToHash();

  return (
    <div className="bg-surface text-on-surface">
      <Helmet>
        <title>{seo.title}</title>
        <meta name="description" content={seo.description} />
        <link rel="canonical" href={seo.canonical} />
        {seo.alternates.map((alt) => (
          <link key={alt.hrefLang} rel="alternate" hrefLang={alt.hrefLang} href={alt.href} />
        ))}
        <meta property="og:title" content={seo.title} />
        <meta property="og:description" content={seo.description} />
        <meta property="og:url" content={seo.canonical} />
      </Helmet>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <Header />
      <main id="main-content" tabIndex={-1}>
        <Hero />
        <TrustStrip />
        <Features />
        <RouteBoundary variant="section">
          <StealthAnimation />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <Architecture />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <ForDevelopers />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <Chains />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <StellarMetrics />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <Compare />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <Showcase />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <CaseStudiesStrip />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <EcosystemPartners />
        </RouteBoundary>
        <RouteBoundary variant="section">
          <CtaStrip />
        </RouteBoundary>
        <PartnerStrip />
      </main>
      <RouteBoundary variant="footer">
        <Footer />
      </RouteBoundary>
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <LocaleSync />
        <RoutesBoundary>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/faq" element={<Faq />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/press" element={<Press />} />
            <Route path="/newsletter" element={<Newsletter />} />
            <Route path="/use-cases" element={<UseCases />} />
            <Route path="/use-cases/calculator" element={<CostCalculatorPage />} />
            <Route path="/roadmap" element={<Roadmap />} />
            <Route path="/case-studies" element={<CaseStudies />} />
            <Route path="/case-studies/:slug" element={<CaseStudies />} />
            <Route
              path="/ecosystem"
              element={
                <Layout>
                  <Ecosystem />
                </Layout>
              }
            />
            <Route path="/vitals" element={<Vitals />} />
            <Route
              path="/security"
              element={
                <Layout>
                  <Security />
                </Layout>
              }
            />
            <Route
              path="/threat-model"
              element={
                <Layout>
                  <ThreatModel />
                </Layout>
              }
            />
            {/* Status page route */}
            <Route
              path="/status"
              element={
                <Layout>
                  <Status />
                </Layout>
              }
            />
            {/* Wrap Stellar with Layout */}
            <Route
              path="/stellar"
              element={
                <Layout>
                  <Stellar />
                </Layout>
              }
            />
            <Route
              path="/careers"
              element={
                <Layout>
                  <Careers />
                </Layout>
              }
            />
            <Route
              path="/grants"
              element={
                <Layout>
                  <Grants />
                </Layout>
              }
            />
            <Route
              path="/about"
              element={
                <Layout>
                  <About />
                </Layout>
              }
            />
            <Route
              path="/governance"
              element={
                <Layout>
                  <Governance />
                </Layout>
              }
            />
            <Route
              path="/contributors"
              element={
                <Layout>
                  <Contributors />
                </Layout>
              }
            />
            <Route
              path="/blog"
              element={
                <Layout>
                  <Blog />
                </Layout>
              }
            />
            <Route
              path="/blog/tag/:tagSlug"
              element={
                <Layout>
                  <Blog />
                </Layout>
              }
            />
            <Route
              path="/blog/:slug"
              element={
                <Layout>
                  <Blog />
                </Layout>
              }
            />
            <Route
              path="/blog/author/:authorId"
              element={
                <Layout>
                  <Blog />
                </Layout>
              }
            />
            <Route
              path="/chains"
              element={
                <Layout>
                  <ChainsPage />
                </Layout>
              }
            />
            <Route path="*" element={<NotFound />} />

            {/* ── Locale-prefixed routes (/es/*, /pt/*) ────────────────────
                These are the distinct, crawlable URLs referenced by hreflang
                alternates. Each route activates the matching locale then
                renders the same page component as its English counterpart.    */}
            {(['es', 'pt'] as const).map((locale) => (
              <>
                <Route
                  key={`${locale}-home`}
                  path={`/${locale}`}
                  element={
                    <LocaleScope locale={locale}>
                      <Home />
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-stellar`}
                  path={`/${locale}/stellar`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Stellar />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-grants`}
                  path={`/${locale}/grants`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Grants />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-blog`}
                  path={`/${locale}/blog`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Blog />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-blog-slug`}
                  path={`/${locale}/blog/:slug`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Blog />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-blog-author`}
                  path={`/${locale}/blog/author/:authorId`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Blog />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-blog-tag`}
                  path={`/${locale}/blog/tag/:tagSlug`}
                  element={
                    <LocaleScope locale={locale}>
                      <Layout>
                        <Blog />
                      </Layout>
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-case-studies`}
                  path={`/${locale}/case-studies`}
                  element={
                    <LocaleScope locale={locale}>
                      <CaseStudies />
                    </LocaleScope>
                  }
                />
                <Route
                  key={`${locale}-case-studies-slug`}
                  path={`/${locale}/case-studies/:slug`}
                  element={
                    <LocaleScope locale={locale}>
                      <CaseStudies />
                    </LocaleScope>
                  }
                />
              </>
            ))}
          </Routes>
        </RoutesBoundary>
      </BrowserRouter>
    </ThemeProvider>
  );
}
