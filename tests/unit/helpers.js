import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const fixture = (name) => new Uint8Array(readFileSync(`${root}tests/fixtures/${name}`));
export const expected = JSON.parse(readFileSync(`${root}tests/fixtures/expected.json`, 'utf8'));
export const reference = (name) => JSON.parse(readFileSync(`${root}tests/reference/${name}.json`, 'utf8'));
export const source = (name, bytes) => ({ name, read: async () => bytes });
// A large sample is stored as .zip.part1, .zip.part2, ... and joined here.
const sampleBytes = (name) => {
  const file = `${root}samples/${name}.zip`;
  if (existsSync(file)) return readFileSync(file);
  const parts = [];
  for (let i = 1; existsSync(`${file}.part${i}`); i++) parts.push(readFileSync(`${file}.part${i}`));
  return Buffer.concat(parts);
};
export const sampleZip = (name) => source(`${name}.zip`, new Uint8Array(sampleBytes(name)));
export const fixtureNames = () => readdirSync(`${root}tests/fixtures`);

/** Synthetic volume from a function of patient millimetres. */
export function analytic(dims, spacing, f, { origin, dirs } = {}) {
  const d = dirs || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const o = origin || dims.map((n, a) => (-(n - 1) * spacing[a]) / 2);
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  let q = 0;
  for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++) {
    data[q++] = f([0, 1, 2].map((r) => o[r] + d[0][r] * i * spacing[0] + d[1][r] * j * spacing[1] + d[2][r] * k * spacing[2]));
  }
  return { data, dims, spacing, origin: o, dirs: d };
}

/** Classic DICOM slice for geometry tests. */
export async function sliceFile({ rows, cols, position, orientation = [1, 0, 0, 0, 1, 0], spacing = [1, 1], value, series = '1.9.9', id, extra = [] }) {
  const { writeDicom } = await import('../../src/dicom/writer.js');
  const pixels = new Uint8Array(rows * cols * 2);
  const view = new DataView(pixels.buffer);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) view.setUint16((j * cols + i) * 2, value(i, j), true);
  const bytes = writeDicom([
    ['00080016', 'UI', '1.2.840.10008.5.1.4.1.1.2'], ['00080018', 'UI', `${series}.${id}`], ['00080060', 'CS', 'CT'],
    ['0020000e', 'UI', series], ['00200032', 'DS', position], ['00200037', 'DS', orientation], ['00280002', 'US', 1],
    ['00280004', 'CS', 'MONOCHROME2'], ['00280010', 'US', rows], ['00280011', 'US', cols], ['00280030', 'DS', spacing],
    ['00280100', 'US', 16], ['00280101', 'US', 16], ['00280102', 'US', 15], ['00280103', 'US', 0],
    ['00281052', 'DS', 0], ['00281053', 'DS', 1], ['7fe00010', 'OW', pixels], ...extra,
  ]);
  return source(`${id}.dcm`, bytes);
}
