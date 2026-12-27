import { defineAction, param } from './action-catalog.mjs';
import { WEB_ACTIONS_SPEC } from './web-action-spec.mjs';

function field([type, required, hint, range]) {
  const options = { optional: !required, hint };
  switch (type) {
    case 'uuid': return param.uuid(options);
    case 'text': return param.text(1, range, options);
    case 'integer': return param.int(0, Number.MAX_SAFE_INTEGER, options);
    case 'boolean': return param.bool(options);
    case 'oneOf': return param.oneOf(range, options);
    case 'date': return param.date(options);
    default: throw new TypeError('unknown_web_field');
  }
}

// All web actions require a preview and the user's actual consent reply.
// SQL receives one fixed RPC, never a table, column list or procedure name.
export const WEB_ACTIONS = Object.freeze(WEB_ACTIONS_SPEC.map(({ id, key, title, fields }) => defineAction({
  id: 'web_' + id, page: 'web_' + id.split('.')[0], key, title,
  rpc: 'hermes_web_action_v1',
  ...(id.startsWith('personal_finance.') ? { class: 'money' } : id.endsWith('.delete') ? { class: 'irreversible' } : { class: 'reversible', confirm: 'always' }),
  params: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, field(value)])),
})));
