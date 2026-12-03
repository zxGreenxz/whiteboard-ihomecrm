import { afterEach, expect, it, vi } from 'vitest';
import { crmWebOrigin, isNativeIos } from '../mobileRuntime';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses the deployment that issued the token for links copied from the iPhone', () => {
  vi.stubEnv('VITE_MOBILE_WEB_ORIGIN', 'https://crm-test.example');
  vi.stubGlobal('window', { location: new URL('capacitor://localhost/customers') });
  expect(isNativeIos()).toBe(true);
  expect(crmWebOrigin()).toBe('https://crm-test.example');
});

it('uses the current web origin for deployed and local PWAs', () => {
  vi.stubEnv('VITE_MOBILE_WEB_ORIGIN', 'https://crm-test.example');
  vi.stubGlobal('window', { location: new URL('https://crm-preview.example/customers') });
  expect(isNativeIos()).toBe(false);
  expect(crmWebOrigin()).toBe('https://crm-preview.example');
});
