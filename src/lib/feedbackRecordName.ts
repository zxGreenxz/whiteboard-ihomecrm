export function feedbackRecordName(value: unknown, fallback?: string): string {
  const row = value && typeof value === 'object' ? value as { name?: unknown; id?: unknown } : null;
  if (typeof row?.name === 'string' && row.name.trim()) return row.name;
  return fallback?.trim() || (typeof row?.id === 'string' ? row.id : 'bản ghi');
}
