// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Minimal Explicit VR Little Endian writer, used only for the synthetic phantom,
// so the phantom goes through the same parser as real scans.

const LONG = new Set(['OW', 'OB']);

export function writeDicom(elements, transferSyntax = '1.2.840.10008.1.2.1') {
  const get = (tag) => elements.find((e) => e[0] === tag)?.[2];
  const meta = encodeAll([
    ['00020001', 'OB', new Uint8Array([0, 1])],
    ['00020002', 'UI', get('00080016')],
    ['00020003', 'UI', get('00080018')],
    ['00020010', 'UI', transferSyntax],
    ['00020012', 'UI', '2.25.302150270912345678901234567890'],
  ]);
  const head = new Uint8Array(132 + 12);
  head.set([68, 73, 67, 77], 128);
  head.set(encode('00020000', 'UL', meta.length), 132);
  const sorted = [...elements].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return concat([head, meta, encodeAll(sorted)]);
}

const encodeAll = (list) => concat(list.map((e) => encode(...e)));

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let p = 0;
  for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
}

function encode(tag, vr, value) {
  let body;
  if (vr === 'US') { body = new Uint8Array(2); new DataView(body.buffer).setUint16(0, value, true); }
  else if (vr === 'UL') { body = new Uint8Array(4); new DataView(body.buffer).setUint32(0, value, true); }
  else if (value instanceof Uint8Array) body = value;
  else {
    const text = Array.isArray(value) ? value.join('\\') : String(value);
    const padded = text.length % 2 ? text + (vr === 'UI' ? '\0' : ' ') : text;
    body = new TextEncoder().encode(padded);
  }
  const header = new Uint8Array(LONG.has(vr) ? 12 : 8);
  const view = new DataView(header.buffer);
  view.setUint16(0, parseInt(tag.slice(0, 4), 16), true);
  view.setUint16(2, parseInt(tag.slice(4), 16), true);
  header[4] = vr.charCodeAt(0);
  header[5] = vr.charCodeAt(1);
  if (LONG.has(vr)) view.setUint32(8, body.length, true);
  else view.setUint16(6, body.length, true);
  return concat([header, body]);
}
