export function ciFixtureId(name: 'FLEET_CI_ROOM_ID' | 'FLEET_CI_VOUCHER_ID' | 'FLEET_CI_FINANCE_ORG_ID' | 'FLEET_CI_FINANCE_CASHBOOK' | 'FLEET_CI_ACCOUNTING_BUILDING'): string {
  const id = process.env[name];
  if (process.env.TEST_ENV_ONLY !== '1' || process.env.TEST_SUPABASE_REF !== 'hzulujxgonszuleqticb'
      || !id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Cần fixture DEMO riêng từ runner TEST cho ' + name);
  }
  return id;
}

export function ciRoomQuery(): string {
  return process.env.TEST_ENV_ONLY === '1' ? '&id=eq.' + ciFixtureId('FLEET_CI_ROOM_ID') : '';
}

export function contractFinanceOrg(): string {
  return process.env.TEST_ENV_ONLY === '1' ? ciFixtureId('FLEET_CI_FINANCE_ORG_ID') : 'dddd0000-0000-4000-8000-000000000001';
}
