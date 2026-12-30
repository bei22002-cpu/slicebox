// The fixtures and their expected values were written by pydicom, GDCM and DCMTK, not by this project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDicom } from '../../src/dicom/parser.js';
import { describeImages } from '../../src/dicom/images.js';
import { decodeFrame } from '../../src/dicom/pixels.js';
import { buildVolume, scanSources } from '../../src/volume.js';
import { expected, fixture, source } from './helpers.js';

const readable = {
  'explicit-le.dcm': 'Explicit VR Little Endian', 'implicit-le.dcm': 'Implicit VR Little Endian', 'explicit-be.dcm': 'Explicit VR Big Endian',
  'deflated.dcm': 'Deflated Explicit VR Little Endian', 'rle.dcm': 'RLE Lossless', 'uint8.dcm': 'Explicit VR Little Endian', 'uint8-rle.dcm': 'RLE Lossless',
  'signed16.dcm': 'Explicit VR Little Endian', 'signed12-overlay-bits.dcm': 'Explicit VR Little Endian', 'no-preamble.dcm': 'Implicit VR Little Endian',
  'jpeg-lossless-57.dcm': 'JPEG Lossless (Process 14)', 'jpeg-lossless-70.dcm': 'JPEG Lossless SV1 (Process 14, Selection Value 1)',
  'jpeg-lossless-signed16.dcm': 'JPEG Lossless SV1 (Process 14, Selection Value 1)',
};
for (let p = 2; p <= 7; p++) readable[`jpeg-lossless-dcmtk-predictor${p}.dcm`] = 'JPEG Lossless (Process 14)';

for (const [name, syntax] of Object.entries(readable)) {
  test(`${name}: every rescaled pixel equals pydicom's`, async () => {
    const parsed = await parseDicom(fixture(name));
    assert.equal(parsed.syntax.name, syntax);
    const [image] = describeImages(parsed);
    assert.deepEqual([image.rows, image.cols, image.rowSpacing, image.colSpacing], [20, 28, 0.9, 0.7]);
    const values = Array.from(decodeFrame(parsed, image), (v) => v * image.slope + image.intercept);
    assert.deepEqual(values, expected[name]);
  });
}

for (const name of ['enhanced-ct.dcm', 'enhanced-ct-rle.dcm']) {
  test(`${name}: per-frame positions and rescale are applied, frames are sorted`, async () => {
    const { stacks, problems } = await scanSources([source(name, fixture(name))]);
    assert.equal(problems.length, 0);
    const vol = await buildVolume(stacks[0]);
    assert.deepEqual(vol.dims, [28, 20, 5]);
    assert.deepEqual(vol.spacing.map((v) => +v.toFixed(6)), [0.7, 0.9, 2.5]);
    assert.deepEqual(Array.from(vol.data), expected['enhanced-ct']);
  });
}

const refused = {
  'unsupported-j2k.dcm': ['unsupported-syntax', /JPEG 2000 Lossless/],
  'unsupported-jpegls.dcm': ['unsupported-syntax', /JPEG-LS Lossless/],
  'bad-rgb.dcm': ['unsupported-image', /Color/],
  'bad-no-position.dcm': ['no-geometry', /position/],
  'bad-no-spacing.dcm': ['no-geometry', /pixel spacing/],
  'bad-no-pixels.dcm': ['no-image', /type SR/],
  'bad-truncated.dcm': ['truncated', /cut off/],
  'bad-not-dicom.txt': ['not-dicom', /not a DICOM file/],
};
for (const [name, [code, message]] of Object.entries(refused)) {
  test(`${name}: refused with a specific reason`, async () => {
    const { stacks, problems } = await scanSources([source(name, fixture(name))]);
    assert.equal(stacks.length, 0);
    assert.equal(problems[0].code, code);
    assert.match(problems[0].message, message);
  });
}

test('one bad file does not stop the good ones', async () => {
  const { stacks, problems } = await scanSources(['bad-truncated.dcm', 'explicit-le.dcm', 'bad-not-dicom.txt'].map((n) => source(n, fixture(n))));
  assert.equal(stacks.length, 1);
  assert.equal(problems.length, 2);
  await assert.rejects(buildVolume(stacks[0]), /only one image/);
});

test('damaged files give a readable error and never hang or crash', async () => {
  // Cut and corrupt valid files in many places. Any outcome is fine except an unexpected error type.
  const names = ['explicit-le.dcm', 'implicit-le.dcm', 'enhanced-ct.dcm', 'rle.dcm', 'jpeg-lossless-70.dcm', 'deflated.dcm'];
  let seed = 1;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (const name of names) {
    const original = fixture(name);
    for (let i = 0; i < 150; i++) {
      let bytes = original.slice();
      if (i % 2) bytes = bytes.slice(0, random(bytes.length));
      else for (let c = 0; c < 4; c++) bytes[132 + random(bytes.length - 132)] = random(256);
      try {
        const parsed = await parseDicom(bytes);
        const images = describeImages(parsed);
        if (images[0].rows * images[0].cols < 1e6) decodeFrame(parsed, images[0]);
      } catch (e) {
        assert.equal(e.name, 'DicomError', `${name} #${i}: ${e.stack}`);
      }
    }
  }
});
