// One process per conversion. Only binary and typed fields arrive over IPC.


process.once('message', async ({ input, operation, knownBarePageCount }) => {
  try {
    if (operation.action === 'card') {
      const { renderCard } = await import('./hermes-native-card.js');
      process.send({ status: 'ready', ...renderCard(operation.title,operation.rows) });
      return;
    }
    let source;
    if (input?.format === 'txt') {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(input.data);
      if (!text.trim() || text.includes('\0') || text.length > 500000) throw new Error();
      source = { text };
    } else if (input) {
      const { extract } = await import('./hermes-native-office-reader.js');
      const pdf = input.format === 'pdf' && operation.action === 'read' && !operation.offset
        ? { knownBarePageCount } : undefined;
      source = await extract(input.format, input.data, operation.page, pdf);
      if (source.batch) {
        if (operation.offset) throw new Error();
        process.send({ status:'scan_pages', ...source, ...(pdf?.verifiedBare ? { verifiedBare:true } : {}) });
        return;
      }
    }
    if (operation.action === 'read') {
      const start = operation.offset ?? 0, end = start + 8000;
      if (!source || start >= source.text.length) throw new Error();
      process.send({ status: 'read', untrustedText: source.text.slice(start, end), note: source.note,
        nextOffset: end < source.text.length ? end : null, length: source.text.length });
    } else {
      const render = operation.format === 'txt' && !operation.rows && !source?.rows ?
        ({ text }) => {
          if (typeof text !== 'string' || !text.trim() || text.includes('\0')) throw new Error();
          return Buffer.from(text);
        } : (await import('./hermes-native-office.js')).render;
      const data = await render(source ? { ...operation, ...(source.rows ? { rows: source.rows } : { text: source.text }) } : operation);
      if (data.length > 8 * 1024 ** 2) throw new Error();
      process.send({ status: 'ready', data });
    }
  } catch { process.send({ status: 'unsupported_document' }); }
  finally { process.disconnect(); }
});
