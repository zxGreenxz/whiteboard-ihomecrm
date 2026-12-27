// Operator entry point inside the worker. Only the live listener requests
// consent and downloads data. This process never opens a second connection.
import { ORG_FILTER, sb } from './ctx.js';
import { loadSession, saveSession } from './session-store.js';
import { matchesJob, newHistory, summary } from './phone-history.js';

const [action, org, id] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
if (!uuid.test(org) || !uuid.test(id) || !['start', 'status', 'resume', 'rescan'].includes(action)
  || (ORG_FILTER.length && !ORG_FILTER.includes(org))) throw new Error('invalid_scope');

const { data: account } = await sb.from('zalo_accounts').select('id,user_id,organization_id,zalo_uid,status')
  .eq('organization_id', org).eq('id', id).eq('kind', 'personal').single();
if (!account?.zalo_uid || !account.user_id) throw new Error('account_unavailable');
const file = id + '.history';
let job = loadSession(file);
if (job && !matchesJob(job, account)) throw new Error('job_scope_changed');
if (action !== 'status') {
  if (account.status !== 'connected') throw new Error('not_connected');
  if (action === 'start' && !job || action === 'rescan' && ['done', 'partial'].includes(job?.state) && job.published) {
    job = newHistory(account);
  } else if (action === 'resume' && ['paused', 'partial'].includes(job?.state) && job.published) {
    if (job.blocked.length) job.pending.push(...job.blocked.splice(0));
    if (job.pending && !job.pending.length) throw new Error('use_rescan');
    Object.assign(job, { state: 'queued', failures: 0, published: false });
  } else throw new Error('unexpected_job_state');
  if (!saveSession(file, job)) throw new Error('checkpoint_failed');
}
console.log(JSON.stringify(job ? summary(job) : { state: 'absent' }));
