import { WEB_ACTIONS_SPEC } from './web-action-spec.mjs';

// Match mandatory dependencies of the SQL step. The database checks the same
// building, owner, optional field dependencies and current membership at execution.
const needs = new Map(WEB_ACTIONS_SPEC.map(({ id }) => {
  const [page, operation] = id.split('.');
  const read = [page + '.view'];
  const action = [];
  if (operation === 'delete' && ['materials', 'vehicles', 'assets', 'services', 'service_quotas', 'leads', 'meters',
    'areas', 'buildings', 'rooms', 'meter_readings', 'templates'].includes(page)) action.push(page + '.edit');
  if (id === 'leads.convert') {
    action.push('leads.edit');
    read.push('income_expenses.view', 'deposits.view');
  }
  if (page === 'categories') {
    action.push('buildings.' + operation);
    read.push('buildings.view');
  }
  if (id === 'contracts.handover') {
    read.push('rooms.view', 'buildings.view', 'assets.view');
    action.push('assets.create');
  }
  if (id === 'tasks.approve') {
    read.push('buildings.view');
    action.push('tasks.edit');
  }
  if (page === 'deposits') read.push('rooms.view', 'buildings.view');
  if (page === 'rooms') read.push('buildings.view');
  if (id === 'task_types.create') read.push('tasks.view');
  if (id === 'meters.create') read.push('rooms.view', 'services.view');
  if (['categories.delete', 'buildings.delete', 'assets.move'].includes(id)) read.push('rooms.view');
  if (['assets.maintain', 'assets.move'].includes(id)) action.push('assets.create');
  return ['web_' + id, Object.freeze({ read: Object.freeze(read), action: Object.freeze(action) })];
}));
export const webRequirements = id => needs.get(id);
export function webDependenciesGranted(effective, id) {
  const extra = needs.get(id);
  return !extra || (extra.read.every(key => effective?.read?.includes(key)) &&
    extra.action.every(key => effective?.action?.includes(key)));
}
