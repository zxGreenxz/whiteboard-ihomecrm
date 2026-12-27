import manifest from '../../src/lib/ocr/assets.json' with { type: 'json' };

export const encoder = manifest.directory + '/encoder_qdq.onnx';
export const encoderInfo = manifest.files['encoder_qdq.onnx'];
export const parts = [encoder + '.part0', encoder + '.part1'];

// Static Assets caps individual files at 25 MiB. Serve the original immutable URL
// without buffering both parts in memory. The OCR client verifies length and SHA-256.
export async function serveEncoder(request, assets) {
  const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': String(encoderInfo.bytes) };
  const responses = await Promise.all(parts.map(path => assets.fetch(
    new Request(new URL(path, request.url), { method: request.method }),
  )));
  if (!responses.every(r => r.status === 200)) {
    await Promise.all(responses.map(r => r.body?.cancel()));
    return new Response(null, { status: 503 });
  }
  if (request.method === 'HEAD') return new Response(null, { headers });
  const { readable, writable } = new TransformStream();
  const [first, second] = responses;
  first.body.pipeTo(writable, { preventClose: true })
    .then(() => second.body.pipeTo(writable), () => second.body.cancel())
    .catch(() => { /* pipeTo propagates failures to the response stream. */ });
  return new Response(readable, { headers });
}
