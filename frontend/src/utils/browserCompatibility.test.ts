import { describe, expect, it } from 'vitest';
import {
  detectBrowserName,
  detectOSName,
  evaluateBrowserCompatibility,
  type BrowserCapabilitiesInput,
} from './browserCompatibility';

const BASE_CAPABILITIES: BrowserCapabilitiesInput = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  isSecureContext: true,
  hasMediaDevices: true,
  hasWebAssembly: true,
  hasCanvas2D: true,
  hasLocalStorage: true,
  hasServiceWorker: true,
  hasNotification: true,
};

describe('browserCompatibility (RNF05, RNF13)', () => {
  it('identifica Chrome, Edge e Firefox nos tres sistemas operacionais', () => {
    expect(detectBrowserName(BASE_CAPABILITIES.userAgent)).toBe('Chrome');
    expect(
      detectBrowserName(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('Edge');
    expect(
      detectBrowserName(
        'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      ),
    ).toBe('Firefox');

    expect(detectOSName(BASE_CAPABILITIES.userAgent)).toBe('Windows');
    expect(
      detectOSName(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('macOS');
    expect(
      detectOSName('Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'),
    ).toBe('Linux');
  });

  it('aprova Chrome/Windows, Edge/macOS e Firefox/Linux com todas as APIs', () => {
    const chromeWin = evaluateBrowserCompatibility(BASE_CAPABILITIES);
    expect(chromeWin.supported).toBe(true);
    expect(chromeWin.isRecommendedBrowser).toBe(true);
    expect(chromeWin.missingRequired).toEqual([]);

    const edgeMac = evaluateBrowserCompatibility({
      ...BASE_CAPABILITIES,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    });
    expect(edgeMac.supported).toBe(true);
    expect(edgeMac.browser).toBe('Edge');
    expect(edgeMac.os).toBe('macOS');

    const firefoxLinux = evaluateBrowserCompatibility({
      ...BASE_CAPABILITIES,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    });
    expect(firefoxLinux.supported).toBe(true);
    expect(firefoxLinux.browser).toBe('Firefox');
    expect(firefoxLinux.os).toBe('Linux');
  });

  it('bloqueia quando falta contexto seguro ou getUserMedia/WebAssembly', () => {
    const insecure = evaluateBrowserCompatibility({
      ...BASE_CAPABILITIES,
      isSecureContext: false,
      hasMediaDevices: false,
      hasWebAssembly: false,
    });

    expect(insecure.supported).toBe(false);
    expect(insecure.missingRequired).toHaveLength(3);
    expect(insecure.guidance.length).toBeGreaterThanOrEqual(3);
  });

  it('mantem compatibilidade basica mesmo sem APIs opcionais e sinaliza navegador nao recomendado', () => {
    const safariReport = evaluateBrowserCompatibility({
      ...BASE_CAPABILITIES,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      hasServiceWorker: false,
      hasNotification: false,
    });

    expect(safariReport.supported).toBe(true);
    expect(safariReport.isRecommendedBrowser).toBe(false);
    expect(safariReport.missingOptional).toHaveLength(2);
    expect(safariReport.guidance.some((g) => g.includes('Chrome, Edge ou Firefox'))).toBe(true);
  });
});
