// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Reads the image description (size, position, scaling) for each frame of a parsed file.
import { DicomError } from './parser.js';

const first = (...values) => values.find((v) => v !== undefined);
const finite = (list, n) => list.length >= n && list.slice(0, n).every(Number.isFinite);

/** Returns one entry per frame. Throws a DicomError that says what is missing. */
export function describeImages(parsed) {
  const ds = parsed.dataset;
  if (!ds.has('7fe00010')) {
    const kind = ds.string('00080060');
    throw new DicomError('no-image', `This DICOM file has no image in it${kind ? ` (type ${kind})` : ''}.`);
  }
  if (!parsed.syntax.codec) {
    throw new DicomError('unsupported-syntax', `The images are compressed with ${parsed.syntax.name}, which this viewer cannot decode. Export the series as uncompressed DICOM and open it again.`);
  }
  const rows = ds.us('00280010');
  const cols = ds.us('00280011');
  const bitsAllocated = ds.us('00280100');
  const bitsStored = first(ds.us('00280101'), bitsAllocated);
  const highBit = first(ds.us('00280102'), bitsStored - 1);
  const samples = first(ds.us('00280002'), 1);
  const photometric = ds.string('00280004') || 'MONOCHROME2';
  if (!rows || !cols) throw new DicomError('corrupt', 'The image size is missing from the header.');
  if (samples !== 1 || !photometric.startsWith('MONOCHROME')) {
    throw new DicomError('unsupported-image', `Color images (${photometric}) are not supported, only grayscale CT and MR.`);
  }
  if (bitsAllocated !== 8 && bitsAllocated !== 16) {
    throw new DicomError('unsupported-image', `${bitsAllocated}-bit pixels are not supported, only 8 and 16.`);
  }
  if (!(bitsStored >= 1 && bitsStored <= bitsAllocated && highBit < bitsAllocated && highBit + 1 >= bitsStored)) {
    throw new DicomError('corrupt', 'The pixel format in the header is contradictory.');
  }

  const frameCount = Math.max(1, ds.decimal('00280008') || 1);
  const shared = ds.items('52009229')[0];
  const perFrame = ds.items('52009230');
  // Enhanced CT/MR keeps geometry in functional groups; classic files keep it at the top level.
  const group = (i, sequence) => perFrame[i]?.items(sequence)[0] || shared?.items(sequence)[0] || ds;

  if (frameCount > 1 && !perFrame.length) {
    throw new DicomError('no-geometry', 'This multi-frame file does not give a position for each frame, so it cannot be placed in 3D.');
  }

  const modality = ds.string('00080060') || 'unknown';
  const common = {
    rows, cols, bitsAllocated, bitsStored, highBit, photometric, modality, frameCount,
    signed: ds.us('00280103') === 1,
    inverted: photometric === 'MONOCHROME1',
    seriesUID: ds.string('0020000e') || 'no-series-uid',
    sopUID: ds.string('00080018') || '',
    seriesNumber: ds.decimal('00200011'),
    seriesDescription: ds.string('0008103e') || '',
    studyDescription: ds.string('00081030') || '',
    acquisition: first(ds.decimal('00200012'), 0),
    echo: first(ds.decimal('00180086'), 0),
    temporal: first(ds.decimal('00200100'), 0),
    instance: first(ds.decimal('00200013'), 0),
    petUnits: ds.string('00541001'),
    transferSyntaxName: parsed.syntax.name,
  };

  const images = [];
  for (let i = 0; i < frameCount; i++) {
    const position = group(i, '00209113').decimals('00200032');
    const orientation = group(i, '00209116').decimals('00200037');
    const spacing = group(i, '00289110').decimals('00280030');
    const scale = group(i, '00289145');
    const voi = group(i, '00289132');
    if (!finite(position, 3) || !finite(orientation, 6)) {
      throw new DicomError('no-geometry', `This ${modality} image has no position or orientation, so it cannot be placed in 3D.`);
    }
    if (!finite(spacing, 2) || spacing[0] <= 0 || spacing[1] <= 0) {
      throw new DicomError('no-geometry', 'This image has no pixel spacing, so nothing in it could be measured in millimetres.');
    }
    const slope = scale.decimal('00281053');
    const center = voi.decimal('00281050');
    const width = voi.decimal('00281051');
    images.push({
      ...common,
      frameIndex: i,
      position: position.slice(0, 3),
      rowDir: orientation.slice(0, 3), // direction along a row (increasing column)
      colDir: orientation.slice(3, 6), // direction down a column (increasing row)
      rowSpacing: spacing[0], // mm between rows
      colSpacing: spacing[1], // mm between columns
      rescaled: slope !== undefined,
      slope: slope === undefined || slope === 0 ? 1 : slope,
      intercept: first(scale.decimal('00281052'), 0),
      rescaleType: scale.string('00281054') || '',
      window: center !== undefined && width >= 1 ? { center, width } : null,
    });
  }
  return images;
}

/** What the numbers mean, stated only when the file supports it. */
export function valueUnit(image) {
  if (image.modality === 'CT' && image.rescaled && (!image.rescaleType || image.rescaleType === 'HU')) return 'HU';
  if (image.modality === 'PT' && image.petUnits) return image.petUnits;
  if (image.modality === 'MR') return 'signal';
  return 'value';
}
