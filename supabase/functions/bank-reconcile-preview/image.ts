import { RequestError } from '../_shared/bank-events.ts';

const limit = 2 * 1024 * 1024;

export async function boundedJson(
  stream: ReadableStream<Uint8Array> | null,
  max = 4 * Math.ceil(limit / 3) + 4096,
) {
  const reader = stream?.getReader();
  if (!reader) throw new RequestError(400, 'body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new RequestError(413, 'size');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all)) as unknown;
  } catch {
    throw new RequestError(400, 'json');
  }
}

// Chỉ JPEG Canvas một khung, không nhận chú thích, EXIF, hồ sơ màu hoặc byte sau EOI.
export async function checkImage(value: unknown) {
  const invalid = new RequestError(400, 'image');
  if (typeof value !== 'string' || !value.startsWith('data:image/jpeg;base64,')) throw invalid;
  const encoded = value.slice(23);
  if (encoded.length > 4 * Math.ceil(limit / 3)) throw new RequestError(413, 'size');
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    throw invalid;
  }
  if (binary.length > limit) throw new RequestError(413, 'size');
  if (btoa(binary) !== encoded) throw invalid;
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const word = (i: number) => (bytes[i] << 8) | bytes[i + 1];
  if (word(0) !== 0xffd8) throw invalid;
  let interval: number | undefined;
  let frame = false, quantization = false, huffman = false;
  for (let i = 2; i < bytes.length - 4;) {
    if (bytes[i++] !== 255) throw invalid;
    const marker = bytes[i++], length = word(i);
    if (length < 2 || i + length > bytes.length) throw invalid;
    if (marker === 0xe0) {
      if (length !== 16 || binary.slice(i + 2, i + 7) !== 'JFIF\0' || word(i + 14)) throw invalid;
    } else if (marker === 0xc0) {
      const height = word(i + 3), width = word(i + 5);
      if (
        frame || length !== 17 || bytes[i + 2] !== 8 || bytes[i + 7] !== 3 ||
        !height || !width || Math.max(width, height) > 1600
      ) throw invalid;
      frame = true;
    } else if (marker === 0xdd) {
      if (length !== 4 || interval !== undefined) throw invalid;
      interval = word(i + 2);
    } else if (marker === 0xdb) quantization = true;
    else if (marker === 0xc4) huffman = true;
    else if (marker === 0xda && frame && quantization && huffman && length === 12) {
      i += length;
      if (i >= bytes.length - 2 || word(bytes.length - 2) !== 0xffd9) throw invalid;
      let restart = 0;
      for (; i < bytes.length - 2; i++) {
        if (bytes[i] !== 255) continue;
        const next = bytes[++i];
        if (next === 0) continue;
        if (!interval || next !== 0xd0 + restart) throw invalid;
        restart = (restart + 1) % 8;
      }
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    } else throw invalid;
    i += length;
  }
  throw invalid;
}
