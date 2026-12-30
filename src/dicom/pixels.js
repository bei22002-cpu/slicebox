// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Turns PixelData into stored values: native, RLE Lossless and JPEG Lossless.
import { DicomError } from './parser.js';

/** Split encapsulated PixelData into fragments. The first item is the basic offset table. */
function readFragments(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const items = [];
  let p = 0;
  while (p + 8 <= bytes.length) {
    const element = view.getUint16(p + 2, true);
    if (view.getUint16(p, true) !== 0xfffe) break;
    if (element === 0xe0dd) break;
    const length = view.getUint32(p + 4, true);
    if (p + 8 + length > bytes.length) throw new DicomError('truncated', 'The compressed image data is cut off.');
    items.push({ start: p, data: bytes.subarray(p + 8, p + 8 + length) });
    p += 8 + length;
  }
  if (items.length < 2) throw new DicomError('corrupt', 'No compressed image data was found.');
  return items;
}

function compressedFrame(bytes, frameIndex, frameCount) {
  const [table, ...fragments] = readFragments(bytes);
  let picked;
  if (frameCount === 1) picked = fragments;
  else if (fragments.length === frameCount) picked = [fragments[frameIndex]];
  else {
    const n = table.data.length >> 2;
    if (n !== frameCount) throw new DicomError('corrupt', 'The frames in this compressed file cannot be told apart (no usable offset table).');
    const v = new DataView(table.data.buffer, table.data.byteOffset, table.data.byteLength);
    const base = fragments[0].start;
    const from = base + v.getUint32(frameIndex * 4, true);
    const to = frameIndex + 1 < n ? base + v.getUint32(frameIndex * 4 + 4, true) : Infinity;
    picked = fragments.filter((f) => f.start >= from && f.start < to);
  }
  if (picked.length === 1) return picked[0].data;
  const out = new Uint8Array(picked.reduce((s, f) => s + f.data.length, 0));
  let p = 0;
  for (const f of picked) { out.set(f.data, p); p += f.data.length; }
  return out;
}

export function decodeRle(bytes, pixelCount, bytesPerPixel) {
  if (bytes.length < 64) throw new DicomError('corrupt', 'The RLE header is missing.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segments = view.getUint32(0, true);
  if (segments !== bytesPerPixel) throw new DicomError('corrupt', `Expected ${bytesPerPixel} RLE segments, found ${segments}.`);
  const out = new Uint16Array(pixelCount);
  for (let s = 0; s < segments; s++) {
    let p = view.getUint32(4 + s * 4, true);
    const end = s + 1 < segments ? view.getUint32(8 + s * 4, true) : bytes.length;
    const shift = 8 * (segments - 1 - s); // most significant byte first
    let n = 0;
    while (n < pixelCount && p < end) {
      const c = bytes[p++];
      if (c < 128) {
        for (let i = 0; i <= c && n < pixelCount; i++) out[n++] |= bytes[p++] << shift;
      } else if (c > 128) {
        const v = bytes[p++] << shift;
        for (let i = 0; i < 257 - c && n < pixelCount; i++) out[n++] |= v;
      }
    }
    if (n < pixelCount) throw new DicomError('truncated', 'The RLE image data is cut off.');
  }
  return out;
}

/** JPEG Lossless, Huffman (ITU T.81 process 14), one component, predictors 1-7. */
export function decodeJpegLossless(bytes, rows, cols) {
  const bad = (m) => new DicomError('corrupt', `JPEG Lossless image: ${m}`);
  let p = 0;
  const u16 = () => { const v = (bytes[p] << 8) | bytes[p + 1]; p += 2; return v; };
  const tables = {};
  let precision = 0;
  let height = 0;
  let width = 0;
  let restart = 0;
  let predictor = 0;
  let pointTransform = 0;
  let table = null;
  if (u16() !== 0xffd8) throw bad('start marker missing.');
  for (;;) {
    if (p >= bytes.length) throw bad('no scan found.');
    if (bytes[p] !== 0xff) { p++; continue; }
    while (bytes[p] === 0xff) p++;
    const marker = bytes[p++];
    const end = p + ((bytes[p] << 8) | bytes[p + 1]);
    p += 2;
    if (marker === 0xc4) {
      while (p < end) {
        const id = bytes[p++] & 15;
        const counts = bytes.subarray(p, p + 16);
        p += 16;
        const total = counts.reduce((a, b) => a + b, 0);
        tables[id] = buildHuffman(counts, bytes.subarray(p, p + total));
        p += total;
      }
    } else if (marker === 0xc3) {
      precision = bytes[p++];
      height = u16();
      width = u16();
      if (bytes[p] !== 1) throw bad('only single-channel images are supported.');
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      throw bad('the stream is a different JPEG type than the header claims.');
    } else if (marker === 0xdd) {
      restart = u16();
    } else if (marker === 0xda) {
      if (bytes[p] !== 1) throw bad('interleaved scans are not supported.');
      table = tables[bytes[p + 2] >> 4];
      predictor = bytes[p + 3];
      pointTransform = bytes[p + 5] & 15;
      p = end;
      break;
    }
    p = end;
  }
  if (!table) throw bad('Huffman table missing.');
  if (width !== cols || height !== rows) throw bad(`size ${width}×${height} does not match the header (${cols}×${rows}).`);
  if (predictor < 1 || predictor > 7) throw bad(`unknown predictor ${predictor}.`);
  if (restart % width) throw bad('restart interval is not a whole number of rows.');

  let bitBuffer = 0;
  let bitCount = 0;
  let hitMarker = false;
  let overrun = 0;
  const fill = () => {
    while (bitCount <= 16) {
      let b = 0;
      if (!hitMarker && p < bytes.length) {
        b = bytes[p++];
        if (b === 0xff) {
          const next = bytes[p];
          if (next === 0) p++;
          else { hitMarker = true; p--; b = 0; }
        }
      } else hitMarker = true;
      if (hitMarker) overrun += 8;
      bitBuffer = ((bitBuffer << 8) | b) & 0xffffffff;
      bitCount += 8;
    }
  };
  const take = (n) => {
    if (n === 0) return 0;
    if (bitCount < n) fill();
    bitCount -= n;
    return (bitBuffer >>> bitCount) & ((1 << n) - 1);
  };
  const { fast, maxCode, valPtr, minCode, values } = table;
  const readCategory = () => {
    if (bitCount < 16) fill();
    const look = (bitBuffer >>> (bitCount - 16)) & 0xffff;
    const f = fast[look >> 8];
    if (f) { bitCount -= f >> 8; return f & 255; }
    for (let len = 9; len <= 16; len++) {
      const code = look >> (16 - len);
      if (code <= maxCode[len]) { bitCount -= len; return values[valPtr[len] + code - minCode[len]]; }
    }
    throw bad('invalid Huffman code.');
  };

  const out = new Uint16Array(rows * cols);
  const start = 1 << (precision - pointTransform - 1);
  const restartRows = restart ? restart / width : 0;
  let q = 0;
  for (let y = 0; y < rows; y++) {
    let firstRow = y === 0;
    if (restartRows && y && y % restartRows === 0) {
      bitCount = 0;
      bitBuffer = 0;
      hitMarker = false;
      overrun = 0;
      while (p < bytes.length && !(bytes[p] === 0xff && bytes[p + 1] >= 0xd0 && bytes[p + 1] <= 0xd7)) p++;
      p += 2;
      firstRow = true;
    }
    for (let x = 0; x < cols; x++, q++) {
      let pred;
      if (firstRow) pred = x === 0 ? start : out[q - 1];
      else if (x === 0) pred = out[q - cols];
      else {
        const a = out[q - 1];
        const b = out[q - cols];
        const c = out[q - cols - 1];
        switch (predictor) {
          case 1: pred = a; break;
          case 2: pred = b; break;
          case 3: pred = c; break;
          case 4: pred = a + b - c; break;
          case 5: pred = a + ((b - c) >> 1); break;
          case 6: pred = b + ((a - c) >> 1); break;
          default: pred = (a + b) >> 1;
        }
      }
      const s = readCategory();
      let diff = 0;
      if (s === 16) diff = 32768;
      else if (s) {
        diff = take(s);
        if (diff < 1 << (s - 1)) diff -= (1 << s) - 1;
      }
      out[q] = pred + diff; // Uint16Array wraps modulo 65536, as the standard requires
    }
    if (overrun - bitCount > 0) throw new DicomError('truncated', 'The JPEG Lossless image data is cut off.');
  }
  if (pointTransform) for (let i = 0; i < out.length; i++) out[i] <<= pointTransform;
  return out;
}

function buildHuffman(counts, values) {
  const fast = new Uint16Array(256); // (length << 8) | symbol, for codes up to 8 bits
  const maxCode = new Int32Array(18).fill(-1);
  const minCode = new Int32Array(18);
  const valPtr = new Int32Array(18);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    valPtr[len] = k;
    minCode[len] = code;
    for (let i = 0; i < counts[len - 1]; i++, k++, code++) {
      if (len <= 8) {
        const from = code << (8 - len);
        for (let j = 0; j < 1 << (8 - len); j++) fast[from + j] = (len << 8) | values[k];
      }
    }
    maxCode[len] = counts[len - 1] ? code - 1 : -1;
    code <<= 1;
  }
  return { fast, maxCode, minCode, valPtr, values };
}

/** Decode one frame to stored values (before rescale), sign-extended where needed. */
export function decodeFrame(parsed, info) {
  const { dataset, syntax } = parsed;
  if (!syntax.codec) {
    throw new DicomError('unsupported-syntax', `The images are compressed with ${syntax.name}, which this viewer cannot decode. Export the series as uncompressed DICOM and open it again.`);
  }
  const { rows, cols, bitsAllocated, bitsStored, highBit, signed, frameIndex, frameCount } = info;
  const count = rows * cols;
  const bytesPerPixel = bitsAllocated / 8;
  const element = dataset.elements.get('7fe00010');
  const data = dataset.bytes('7fe00010');
  let raw;
  if (syntax.codec === 'raw') {
    if (element.encapsulated) throw new DicomError('corrupt', 'The image data is compressed but the header says it is not.');
    const at = frameIndex * count * bytesPerPixel;
    if (at + count * bytesPerPixel > data.length) {
      throw new DicomError('truncated', `The image data is too short for a ${cols}×${rows} image.`);
    }
    raw = new Uint16Array(count);
    if (bytesPerPixel === 1) raw.set(data.subarray(at, at + count));
    else {
      const view = new DataView(data.buffer, data.byteOffset + at, count * 2);
      const little = syntax.little;
      for (let i = 0; i < count; i++) raw[i] = view.getUint16(i * 2, little);
    }
  } else {
    if (!element.encapsulated) throw new DicomError('corrupt', 'The header says the image data is compressed, but it is not.');
    const frame = compressedFrame(data, frameIndex, frameCount);
    raw = syntax.codec === 'rle' ? decodeRle(frame, count, bytesPerPixel) : decodeJpegLossless(frame, rows, cols);
  }
  const shift = highBit + 1 - bitsStored;
  const mask = 2 ** bitsStored - 1;
  const signBit = 2 ** (bitsStored - 1);
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const v = (raw[i] >> shift) & mask;
    out[i] = signed && v & signBit ? v - mask - 1 : v;
  }
  return out;
}
