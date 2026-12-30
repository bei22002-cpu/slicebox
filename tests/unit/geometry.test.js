import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildVolume, distanceMm, halve, patientToVoxel, scanSources, voxelIndex, voxelToPatient } from '../../src/volume.js';
import { checkPhantom, phantomSources } from '../../src/phantom.js';
import { reference, sampleZip, sliceFile } from './helpers.js';

const near = (a, b, tolerance) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tolerance, `${a} vs ${b}`));
const load = async (sources, index = 0) => {
  const { stacks, problems } = await scanSources(sources);
  assert.deepEqual(problems, []);
  return { stacks, vol: await buildVolume(stacks[index]) };
};

test('slices are ordered by position, not by file order or instance number', async () => {
  const files = [];
  for (const [n, k] of [3, 0, 4, 1, 2].entries()) {
    files.push(await sliceFile({ rows: 4, cols: 5, position: [0, 0, k * 2], value: () => 100 + k, id: n + 1, extra: [['00200013', 'IS', 9 - n]] }));
  }
  const { vol } = await load(files);
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => vol.data[voxelIndex(vol, 1, 1, k)]), [100, 101, 102, 103, 104]);
  assert.equal(vol.spacing[2], 2);
});

test('sagittal acquisition is turned to body axes and keeps each voxel in its place', async () => {
  // Rows run anterior to posterior, columns run head to foot, slices run left to right.
  const files = [];
  for (let k = 0; k < 6; k++) files.push(await sliceFile({ rows: 7, cols: 8, position: [30 - k * 3, -10, 50], orientation: [0, 1, 0, 0, 0, -1], spacing: [1.5, 0.5], value: (i, j) => 1000 * k + 10 * j + i, id: k + 1 }));
  const { vol } = await load(files);
  assert.deepEqual(vol.dims, [6, 8, 7]);
  near(vol.spacing, [3, 0.5, 1.5], 1e-9);
  for (const [k, j, i] of [[0, 0, 0], [5, 6, 7], [2, 3, 4]]) {
    const patient = [30 - 3 * k, -10 + 0.5 * i, 50 - 1.5 * j];
    const v = patientToVoxel(vol, patient).map(Math.round);
    assert.equal(vol.data[voxelIndex(vol, ...v)], 1000 * k + 10 * j + i);
    near(voxelToPatient(vol, v), patient, 1e-6);
  }
});

test('gantry tilt is straightened: a rod along z stays along z', async () => {
  const tilt = (20 * Math.PI) / 180;
  const files = [];
  const orientation = [1, 0, 0, 0, Math.cos(tilt), Math.sin(tilt)].map((v) => v.toFixed(8));
  for (let k = 0; k < 40; k++) {
    // The table moves 2 mm along z; the image plane is tilted by 20 degrees.
    files.push(await sliceFile({
      rows: 80, cols: 40, position: [-20, -40 * Math.cos(tilt), k * 2 - 40 * Math.sin(tilt)].map((v) => v.toFixed(6)), orientation, id: k + 1,
      value: (i, j) => Math.round(1000 * Math.max(0, 1 - Math.hypot(i - 20, (j - 40) * Math.cos(tilt)) / 5)),
    }));
  }
  const { vol } = await load(files);
  assert.match(vol.notes.join(' '), /tilted by 20\.0°/);
  assert.ok(Math.abs(vol.spacing[2] - 2 * Math.cos(tilt)) < 1e-6);
  // Follow the rod axis (x = 0, y = 0) through the volume in patient space.
  for (const z of [10, 30, 50, 70]) {
    const [i, j, k] = patientToVoxel(vol, [0, 0, z]).map(Math.round);
    assert.ok(vol.data[voxelIndex(vol, i, j, k)] > 750, `z=${z}: ${vol.data[voxelIndex(vol, i, j, k)]}`);
  }
});

test('missing slices are filled at the right position and reported', async () => {
  const files = [];
  for (const k of [0, 1, 2, 3, 6, 7, 8, 9]) files.push(await sliceFile({ rows: 4, cols: 4, position: [0, 0, k * 2], value: () => 100 * k, id: k + 1 }));
  const { vol } = await load(files);
  assert.equal(vol.dims[2], 10);
  assert.deepEqual(Array.from({ length: 10 }, (_, k) => vol.data[voxelIndex(vol, 1, 1, k)]), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  assert.match(vol.notes.join(' '), /uneven.*missing/);
});

test('two phases in one series become two volumes', async () => {
  const files = [];
  for (let k = 0; k < 3; k++) for (let t = 0; t < 2; t++) files.push(await sliceFile({ rows: 3, cols: 3, position: [0, 0, k], value: () => 10 * t + k, id: `${t}.${k + 1}`, extra: [['00200012', 'IS', t + 1]] }));
  const { stacks } = await load(files);
  assert.equal(stacks.length, 2);
  assert.deepEqual(Array.from((await buildVolume(stacks[1])).data.filter((_, i) => i % 9 === 0)), [10, 11, 12]);
});

test('distances use the right spacing on every axis', () => {
  const vol = { spacing: [0.5, 0.8, 2.5] };
  assert.equal(distanceMm(vol, [0, 0, 0], [10, 0, 0]), 5);
  assert.equal(distanceMm(vol, [0, 0, 0], [0, 10, 0]), 8);
  assert.equal(distanceMm(vol, [0, 0, 0], [0, 0, 10]), 25);
  assert.ok(Math.abs(distanceMm(vol, [1, 2, 3], [7, 7, 3]) - 5) < 1e-12);
});

test('half detail keeps physical positions', () => {
  const vol = { data: Float32Array.from({ length: 512 }, (_, i) => i % 8), dims: [8, 8, 8], spacing: [1, 1, 1], origin: [0, 0, 0], dirs: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
  const half = halve(vol);
  assert.deepEqual(half.dims, [4, 4, 4]);
  const p = voxelToPatient(half, [2, 0, 0]);
  assert.equal(half.data[2], p[0]); // the value equals x, so it must still match the x position
});

test('synthetic phantom: distances and sphere volume match the design', async () => {
  const { vol } = await load(phantomSources());
  near(vol.spacing, [0.8, 1, 1.5], 1e-9);
  assert.equal(vol.unit, 'HU');
  for (const r of checkPhantom(vol)) {
    console.log(`    ${r.name}: measured ${r.measured.toFixed(3)} ${r.unit}, true ${r.truth.toFixed(3)} (${r.errorPercent.toFixed(2)}%)`);
    if (r.unit === 'mm') assert.ok(Math.abs(r.measured - r.truth) < 0.1);
    else assert.ok(Math.abs(r.errorPercent) < 1);
  }
});

for (const name of ['ct-plastic-skull', 'mr-head-defaced']) {
  test(`sample ${name}: the whole volume is identical to pydicom's`, async () => {
    const ref = reference(name);
    const { vol } = await load([sampleZip(name)]);
    assert.deepEqual([vol.dims[0], vol.dims[1], vol.dims[2]], [ref.cols, ref.rows, ref.slices]);
    assert.deepEqual([vol.stats.min, vol.stats.max], [ref.min, ref.max]);
    assert.equal(createHash('sha256').update(new Uint8Array(vol.data.buffer)).digest('hex'), ref.sha256_int16le);
    near(vol.spacing.slice(0, 2), [ref.pixelSpacing[1], ref.pixelSpacing[0]], 1e-9);
    near(voxelToPatient(vol, [0, 0, 0]), ref.firstPosition, 1e-3);
    near(voxelToPatient(vol, [0, 0, ref.slices - 1]), ref.lastPosition, 1e-2);
  });
}
