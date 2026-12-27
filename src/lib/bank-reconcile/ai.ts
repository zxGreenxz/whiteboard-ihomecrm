import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { BankError, type Match, type Preview, readBank } from './service';
import type { Scope } from './queries';

export type Target = Preview | { voucherId: string; days?: number; delta?: number };
type Request =
  & { target: Target }
  & (
    | { kind: 'draft' | 'receipt'; proofId?: string; requestId: string }
    | { kind: 'rank' | 'read' }
  );
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const facts = z.object({
  status: z.enum(['success', 'failed', 'pending', 'unreadable', 'not_receipt']),
  amount: z.string().regex(/^[1-9]\d{0,17}$/).nullish(),
  at: z.iso.datetime({ offset: true }).nullish(),
  payer: z.string().max(100).nullish(),
  bank: z.string().max(15).nullish(),
  beneficiaryLast4: z.string().regex(/^\d{4}$/).nullish(),
});
const refMatch = z.guid().nullish();
const proof = z.object({ proofId: hash, refMatch, facts: facts.nullish(), reused: z.boolean() });
const output = z.object({
  state: z.enum(['queued', 'running', 'done', 'paused', 'failed', 'unknown', 'quota', 'obsolete']),
  jobId: z.guid().optional(),
  version: hash.optional(),
  actorId: z.guid().optional(),
  proofs: z.array(proof).optional(),
  facts: facts.optional(),
  refMatch,
  reused: z.boolean().optional(),
  versions: z.array(hash).optional(),
  rank: z.object({
    reason: z.enum(['POSSIBLE_NAME_MATCH', 'INSUFFICIENT']),
    candidate: z.string().regex(/^c[1-5]$/).nullable(),
  }).optional(),
});
export type AIResult = z.infer<typeof output>;
export type Evidence = Pick<z.infer<typeof proof>, 'facts' | 'reused' | 'refMatch'>;
export type Proof = z.infer<typeof proof> & { url: string; number: number };

export async function proofId(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function canRank(match: Match) {
  return match.state === 'review' && match.candidates.length >= 2 && match.candidates.length <= 5 &&
    match.candidates.every((c) => c.txId && c.version && !c.used);
}

export function sameCandidates(match: Match, data: AIResult) {
  return match.candidates.length === data.versions?.length &&
    match.candidates.every((c, i) => c.version === data.versions?.[i]);
}

export const ai = {
  async proofs(scope: Scope, target: Target, attachments: string[], signal: AbortSignal) {
    const data = await readBank('ai', { o: scope.org, x: { kind: 'read', target } }, output, signal);
    const out: Proof[] = [];
    for (const [i, url] of attachments.entries()) {
      const id = await proofId(url);
      const row = data.proofs?.find((p) => p.proofId === id);
      if (row) out.push({ ...row, url, number: i + 1 });
    }
    return out;
  },

  async send(scope: Scope, target: Target, match: Match, signal: AbortSignal, image?: string, proofId?: string) {
    const o = scope.org;
    const x: Request = image
      ? {
        kind: proofId ? 'receipt' : 'draft',
        requestId: crypto.randomUUID(),
        target,
        ...(proofId ? { proofId } : {}),
      }
      : { kind: 'rank', target };
    const job = await readBank('ai', { o, x }, output, signal);
    if (!image && job.versions && !sameCandidates(match, job)) throw new BankError('PT409');
    if (job.state !== 'queued' && job.state !== 'running') return job;
    const { data: { session }, error } = await supabase.auth.getSession();
    if (
      error || !session || session.user.id !== scope.actor || job.actorId !== scope.actor || !job.jobId ||
      !job.version
    ) {
      throw new BankError('42501');
    }
    signal.throwIfAborted();
    const response = await supabase.functions.invoke('bank-reconcile-preview', {
      body: { o, x, jobId: job.jobId, version: job.version, ...(image ? { image, maskRev: 'user-1' } : {}) },
      headers: { Authorization: 'Bearer ' + session.access_token },
      signal,
    });
    signal.throwIfAborted();
    const current = await supabase.auth.getSession();
    if (current.error || current.data.session?.user.id !== scope.actor) throw new BankError('42501');
    if (response.error) throw new BankError('network');
    const { data } = z.object({ ok: z.literal(true), data: output }).parse(response.data);
    if (
      data.state === 'done' &&
      (data.jobId !== job.jobId || data.version !== job.version || data.actorId !== scope.actor)
    ) {
      throw new BankError('PT409');
    }
    return data;
  },
};
