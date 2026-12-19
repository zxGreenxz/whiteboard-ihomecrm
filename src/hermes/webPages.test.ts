import { it, expect } from 'vitest';
import { featureKey, VISIBLE_PAGE_GROUPS } from '@/lib/permissionPages';
import { WEB_PAGES } from '../../infra/hermes-broker/web-pages.mjs';

it('keeps the Hermes guide in sync with the CRM, excluding the separate experimental web assistant', () => {
  const expected = VISIBLE_PAGE_GROUPS.flatMap(group => group.pages.filter(page => page.key !== 'ai-copilot')
    .map(page => [page.key, page.label, page.route, page.features.map(feature => [featureKey(feature), feature.label])]));
  expect(WEB_PAGES).toEqual(expected);
});
