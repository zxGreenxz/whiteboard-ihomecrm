import { expect, it } from 'vitest';
import { ALL_PAGES, setPageAll, setPageViewOnly } from '../../src/lib/permissionPages';
import { actionsForModule, applyGlobalPreset, buildEmptyPermissions, buildViewOnlyPermissions } from '../../src/lib/permissions';

it('đối soát chỉ được cấp riêng, cả hai quyền đều nằm trong Thu chi', () => {
  const page = ALL_PAGES.find(p => p.key === 'income_expenses');
  expect(actionsForModule('bank_reconcile')).toEqual(['view', 'confirm']);
  expect(page.features.filter(f => f.module === 'bank_reconcile').map(f => [f.action, f.tier]))
    .toEqual([['view', 'elevated'], ['confirm', 'elevated']]);
  for (const preset of [buildViewOnlyPermissions(), setPageViewOnly(setPageAll(buildEmptyPermissions(), page, true), page),
    ...['view', 'manage'].map(mode => applyGlobalPreset(buildEmptyPermissions(), mode))]) {
    expect(preset.bank_reconcile).toEqual({ view: false, confirm: false });
  }
});
