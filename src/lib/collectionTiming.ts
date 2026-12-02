type CollectionView = 'invoice' | 'bulk' | 'drawer';
type CollectionStage = 'submit-to-receipt' | 'submit-to-feedback' | 'rpc';

// Browser User Timing. Labels are fixed; financial values, file names, invoice
// IDs and request keys are never part of the measurements.
function measure(name: CollectionStage, start: number, view?: CollectionView) {
  try {
    const label = ['crm.collection', view, name].filter(Boolean).join('.');
    if (performance.getEntriesByName(label, 'measure').length >= 100) performance.clearMeasures(label);
    performance.measure(label, { start, end: performance.now() });
  } catch { /* Diagnostic APIs must never change the outcome of a payment. */ }
}

export function measureCollectionRpc(start: number) {
  measure('rpc', start);
}

export function startCollectionTiming(view: CollectionView) {
  const start = performance.now();
  return {
    receiptReady: () => measure('submit-to-receipt', start, view),
    feedbackShown: () => {
      if (typeof requestAnimationFrame !== 'function' || document.visibilityState !== 'visible') return;
      // Allow React to commit the toast/dialog and the browser to paint it.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.visibilityState === 'visible') measure('submit-to-feedback', start, view);
      }));
    },
  };
}
