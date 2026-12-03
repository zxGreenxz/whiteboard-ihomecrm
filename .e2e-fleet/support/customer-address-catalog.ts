import type { Page } from '@playwright/test';

/** The synthetic CCCD address has no province match. Only the catalogue's public
 * GET is supplied locally, before the TEST Content Security Policy checks fetch. */
export async function installCustomerAddressCatalog(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'GET' && url.href === 'https://provinces.open-api.vn/api/p/') {
        return Promise.resolve(Response.json([{ code: 1, name: 'Thành phố Hà Nội' }]));
      }
      return original(input, init);
    };
  });
}
