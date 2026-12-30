// Copyright (c) 2026 John Beimfohr. All rights reserved.
// DICOM Part 10 parser: file meta, data elements, sequences.
// It only reads structure. Pixel decoding lives in pixels.js.

export class DicomError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DicomError';
    this.code = code;
  }
}

const native = (name, explicit, little = true, deflated = false) => ({ name, explicit, little, deflated, codec: 'raw' });
const packed = (name, codec) => ({ name, explicit: true, little: true, deflated: false, codec });

// codec null = we can read the header but not the pixels.
export const TRANSFER_SYNTAXES = {
  '1.2.840.10008.1.2': native('Implicit VR Little Endian', false),
  '1.2.840.10008.1.2.1': native('Explicit VR Little Endian', true),
  '1.2.840.10008.1.2.1.99': native('Deflated Explicit VR Little Endian', true, true, true),
  '1.2.840.10008.1.2.2': native('Explicit VR Big Endian', true, false),
  '1.2.840.10008.1.2.5': packed('RLE Lossless', 'rle'),
  '1.2.840.10008.1.2.4.57': packed('JPEG Lossless (Process 14)', 'jpegll'),
  '1.2.840.10008.1.2.4.70': packed('JPEG Lossless SV1 (Process 14, Selection Value 1)', 'jpegll'),
  '1.2.840.10008.1.2.4.50': packed('JPEG Baseline (8-bit lossy)', null),
  '1.2.840.10008.1.2.4.51': packed('JPEG Extended (12-bit lossy)', null),
  '1.2.840.10008.1.2.4.80': packed('JPEG-LS Lossless', null),
  '1.2.840.10008.1.2.4.81': packed('JPEG-LS Near-lossless', null),
  '1.2.840.10008.1.2.4.90': packed('JPEG 2000 Lossless', null),
  '1.2.840.10008.1.2.4.91': packed('JPEG 2000', null),
  '1.2.840.10008.1.2.4.201': packed('High-Throughput JPEG 2000 Lossless', null),
  '1.2.840.10008.1.2.4.202': packed('High-Throughput JPEG 2000 Lossless RPCL', null),
  '1.2.840.10008.1.2.4.203': packed('High-Throughput JPEG 2000', null),
};

const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV']);
// Sequences we need to recognise when the file does not state VRs (implicit VR).
const KNOWN_SEQUENCES = new Set(['52009229', '52009230', '00209113', '00209116', '00289110', '00289145', '00289132', '00209111']);
const UNDEFINED = 0xffffffff;
const MAX_DEPTH = 32;

const hex4 = (n) => n.toString(16).padStart(4, '0');

export class Dataset {
  constructor(view, explicit, little, charset) {
    this.view = view;
    this.explicit = explicit;
    this.little = little;
    this.charset = charset || 'latin1';
    this.elements = new Map();
  }
  has(tag) { return this.elements.has(tag); }
  bytes(tag) {
    const e = this.elements.get(tag);
    return e && new Uint8Array(this.view.buffer, this.view.byteOffset + e.offset, e.length);
  }
  string(tag) {
    const b = this.bytes(tag);
    if (!b) return undefined;
    return new TextDecoder(this.charset).decode(b).replace(/[\0 ]+$/, '').replace(/^ +/, '');
  }
  strings(tag) {
    const s = this.string(tag);
    return s === undefined || s === '' ? [] : s.split('\\').map((v) => v.trim());
  }
  // DS / IS: numbers written as text.
  decimals(tag) { return this.strings(tag).map(Number); }
  decimal(tag) { const v = this.decimals(tag)[0]; return Number.isFinite(v) ? v : undefined; }
  us(tag) {
    const e = this.elements.get(tag);
    return e && e.length >= 2 ? this.view.getUint16(e.offset, this.little) : undefined;
  }
  items(tag) {
    const e = this.elements.get(tag);
    if (!e) return [];
    if (!e.items) e.items = readItems(this, e.offset, e.offset + e.length, false, 1).items;
    return e.items;
  }
}

function readItems(parent, offset, end, undefinedLength, depth, explicit = parent.explicit) {
  const { view, little } = parent;
  const items = [];
  while (offset + 8 <= end) {
    const group = view.getUint16(offset, little);
    const element = view.getUint16(offset + 2, little);
    const length = view.getUint32(offset + 4, little);
    offset += 8;
    if (group === 0xfffe && element === 0xe0dd) return { items, offset };
    if (group !== 0xfffe || element !== 0xe000) throw new DicomError('corrupt', 'A nested sequence is damaged, so the header cannot be read.');
    const item = new Dataset(view, explicit, little, parent.charset);
    if (length === UNDEFINED) {
      offset = readElements(item, offset, end, depth + 1, true);
    } else {
      if (offset + length > end) throw truncated();
      readElements(item, offset, offset + length, depth + 1, false);
      offset += length;
    }
    items.push(item);
  }
  if (undefinedLength) throw truncated();
  return { items, offset };
}

const truncated = () => new DicomError('truncated', 'The file ends early. It is probably cut off or was not fully copied.');

function readElements(ds, offset, end, depth, untilDelimiter) {
  if (depth > MAX_DEPTH) throw new DicomError('corrupt', 'The header is nested too deeply to be valid.');
  const { view, little, explicit } = ds;
  while (offset + 8 <= end) {
    const group = view.getUint16(offset, little);
    const element = view.getUint16(offset + 2, little);
    if (group === 0xfffe) {
      if (untilDelimiter && element === 0xe00d) return offset + 8;
      throw new DicomError('corrupt', 'Found an unexpected item marker in the header.');
    }
    const tag = hex4(group) + hex4(element);
    offset += 4;
    let vr = null;
    let length;
    if (explicit) {
      vr = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1));
      if (!/^[A-Z]{2}$/.test(vr)) throw new DicomError('corrupt', `The element (${hex4(group)},${hex4(element)}) has an invalid type code.`);
      if (LONG_VRS.has(vr)) {
        if (offset + 8 > end) throw truncated();
        length = view.getUint32(offset + 4, little);
        offset += 8;
      } else {
        length = view.getUint16(offset + 2, little);
        offset += 4;
      }
    } else {
      length = view.getUint32(offset, little);
      offset += 4;
      if (KNOWN_SEQUENCES.has(tag)) vr = 'SQ';
    }

    if (tag === '7fe00010' && depth > 0) {
      // A thumbnail inside a sequence. Skip it.
      if (length === UNDEFINED) offset = skipFragments(view, offset, end, little);
      else offset += length;
      if (offset > end) throw truncated();
      continue;
    }
    if (tag === '7fe00010') {
      if (length !== UNDEFINED && offset + length > end) {
        throw new DicomError('truncated', `The image data is cut off: ${length} bytes expected, ${Math.max(0, end - offset)} present.`);
      }
      const encapsulated = length === UNDEFINED;
      ds.elements.set(tag, { vr, offset, length: encapsulated ? end - offset : length, encapsulated });
      return end; // everything after the pixels is trailing padding or signatures
    }

    if (length === UNDEFINED) {
      // An undefined-length UN element is an implicit VR sequence (PS3.5 6.2.2).
      const r = readItems(ds, offset, end, true, depth, vr === 'UN' ? false : explicit);
      ds.elements.set(tag, { vr: 'SQ', offset, length: r.offset - offset, items: r.items });
      offset = r.offset;
      continue;
    }
    if (offset + length > end) throw truncated();
    ds.elements.set(tag, { vr, offset, length });
    if (tag === '00080005') ds.charset = pickCharset(ds);
    offset += length;
  }
  if (untilDelimiter) throw truncated();
  return offset;
}

function skipFragments(view, offset, end, little) {
  while (offset + 8 <= end) {
    const element = view.getUint16(offset + 2, little);
    const length = view.getUint32(offset + 4, little);
    offset += 8;
    if (element === 0xe0dd) return offset;
    offset += length;
  }
  throw truncated();
}

function pickCharset(ds) {
  const names = ds.strings('00080005');
  const map = { 'ISO_IR 192': 'utf-8', GB18030: 'gb18030', GBK: 'gbk', 'ISO_IR 144': 'iso-8859-5', 'ISO_IR 101': 'iso-8859-2', 'ISO_IR 13': 'shift_jis' };
  return map[names[0]] || 'latin1';
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function looksLikeBareDataset(view) {
  // Old files without the 128-byte preamble normally start with group 0008.
  if (view.byteLength < 16) return null;
  const group = view.getUint16(0, true);
  const element = view.getUint16(2, true);
  if (group !== 0x0008 || element > 0x0070) return null;
  const vr = String.fromCharCode(view.getUint8(4), view.getUint8(5));
  if (/^(UL|CS|UI|DA|TM|LO|SH)$/.test(vr)) return '1.2.840.10008.1.2.1';
  return view.getUint32(4, true) < 1024 ? '1.2.840.10008.1.2' : null;
}

/** Parse one file. Returns { dataset, transferSyntax, syntax }. */
export async function parseDicom(input) {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let uid;
  let start;

  const magic = bytes.length >= 132 && String.fromCharCode(...bytes.subarray(128, 132)) === 'DICM';
  if (magic) {
    // The file meta group is always explicit little endian, whatever follows it.
    const meta = new Dataset(view, true, true);
    start = 132;
    while (start + 8 <= bytes.length && view.getUint16(start, true) === 0x0002) {
      const vr = String.fromCharCode(view.getUint8(start + 4), view.getUint8(start + 5));
      const long = LONG_VRS.has(vr);
      const tag = '0002' + hex4(view.getUint16(start + 2, true));
      if (long && start + 12 > bytes.length) throw truncated();
      const length = long ? view.getUint32(start + 8, true) : view.getUint16(start + 6, true);
      start += long ? 12 : 8;
      if (start + length > bytes.length) throw truncated();
      meta.elements.set(tag, { vr, offset: start, length });
      start += length;
    }
    uid = meta.string('00020010');
    if (!uid) throw new DicomError('corrupt', 'The file does not say which transfer syntax it uses.');
  } else {
    uid = looksLikeBareDataset(view);
    start = 0;
    if (!uid) throw new DicomError('not-dicom', 'This is not a DICOM file.');
  }

  const syntax = TRANSFER_SYNTAXES[uid];
  if (!syntax) {
    throw new DicomError('unsupported-syntax', `Transfer syntax ${uid} is not supported. The supported list is under “About and file support”.`);
  }
  if (syntax.deflated) {
    try {
      bytes = await inflateRaw(bytes.subarray(start));
    } catch {
      throw new DicomError('corrupt', 'The deflated part of this file could not be decompressed.');
    }
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    start = 0;
  }
  const dataset = new Dataset(view, syntax.explicit, syntax.little);
  try {
    readElements(dataset, start, bytes.length, 0, false);
  } catch (e) {
    if (e instanceof RangeError) throw truncated();
    throw e;
  }
  return { dataset, transferSyntax: uid, syntax };
}
