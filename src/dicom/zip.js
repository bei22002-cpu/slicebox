// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Small ZIP reader (stored and deflate entries). Entries are decompressed on demand.
import { DicomError } from './parser.js';

export const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65535);
  while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop) throw new DicomError('corrupt', 'This ZIP file is damaged or incomplete.');
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new DicomError('unsupported-image', 'ZIP64 archives are not supported. Unzip it and open the folder instead.');
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new DicomError('corrupt', 'This ZIP file is damaged.');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLength = view.getUint16(p + 28, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength));
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    entries.push({
      name,
      async read() {
        if (flags & 1) throw new DicomError('unsupported-image', 'This ZIP entry is password protected.');
        const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.subarray(from, from + size);
        if (method === 0) return data;
        if (method !== 8) throw new DicomError('unsupported-image', 'This ZIP entry uses an unsupported compression method.');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      },
    });
  }
  return entries;
}
