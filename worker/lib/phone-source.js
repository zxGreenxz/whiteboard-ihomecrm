// zca-js syncMessages accumulates the entire mailbox in RAM. Use the same SDK
// session on the current listener, consuming one bounded request at a time.
// These internal module paths are specific to the pinned zca-js version.
export async function phoneModules() {
  const root = import.meta.resolve('zca-js');
  return Promise.all(['session', 'proto', 'zproto'].map(name =>
    import(new URL('./sync/' + name + '.js', root).href)));
}

export async function openPhone(api, onDeviceStatus, assertActive) {
  const [session, proto, { loadZProto }] = await phoneModules();
  const ctx = api.getContext();
  const provider = await loadZProto(ctx);
  const identity = provider.generateKeyPair();
  let index = 0;
  const ids = new Map();

  async function resolve(values) {
    const missing = [...new Set(values)].filter(value => value && !ids.has(value));
    for (let i = 0; i < missing.length; i += 50) {
      assertActive();
      const { data } = await api.decryptGlobalID(missing.slice(i, i + 50));
      for (const [key, value] of Object.entries(data || {})) {
        if (typeof value === 'string' && /^[1-9]\d{0,39}$/.test(value)) ids.set(key, value);
      }
    }
  }

  async function read(type, queries) {
    assertActive();
    const priority = type === 'conversation' ? session.SyncTaskPriority.High : session.SyncTaskPriority.Low;
    const result = await session.runSyncSession(ctx, api.listener, provider, identity, {
      type, queries, priority, index: index++, deviceName: 'iHome CRM',
      confirmTimeout: 120_000, batchTimeout: 45_000, onDeviceStatus,
    });
    assertActive();
    // Never advance on a partial transfer.
    if (result.errors.length) throw new Error('phone_partial');
    return result.chunks;
  }

  return {
    async list(from) {
      const parts = new Map();
      const chunks = await read('conversation', [{ partition: '', from: from - 1, to: Number.MAX_SAFE_INTEGER, limit: 2147483647 }]);
      for (const chunk of chunks) {
        for (const c of proto.decodeConversationChunk(chunk).conversations) {
          const group = c.convType === proto.SyncConversationType.Group;
          if (!group && c.convType !== proto.SyncConversationType.OneOne) throw new Error('phone_type');
          const partition = (group ? 'group/' : 'oneone/') + c.convId;
          parts.set(partition, { partition, group, last: c.lastTs, key: c.convId });
        }
      }
      await resolve([...parts.values()].map(c => c.key));
      return [...parts.values()].map(({ key, ...rest }) => ({ ...rest, id: ids.get(key) }));
    },
    async messages(batch) {
      const rows = new Map(batch.map(t => [t.partition, []]));
      const chunks = await read('message', batch.map(t => ({
        partition: t.partition, from: t.from - 1, to: t.to, limit: t.limit,
      })));
      const senders = new Set();
      for (const chunk of chunks) {
        for (const part of proto.decodeMessageChunk(chunk).partitions) {
          if (!rows.has(part.id)) throw new Error('phone_partition');
          for (const m of part.messages) {
            rows.get(part.id).push(m);
            senders.add(m.senderId);
          }
        }
      }
      await resolve(senders);
      for (const messages of rows.values()) {
        for (const m of messages) m.uidFrom = ids.get(m.senderId);
      }
      return rows;
    },
  };
}
