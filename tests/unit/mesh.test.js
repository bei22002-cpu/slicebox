import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES, largestPiece, marchingCubes, meshArea, meshVolume, toStl } from '../../src/mesh.js';
import { analytic } from './helpers.js';

/** On a closed surface every directed edge is matched by one going the other way. */
function openEdges({ positions, indices }) {
  const n = positions.length / 3;
  const count = new Map();
  for (let i = 0; i < indices.length; i += 3) for (let e = 0; e < 3; e++) {
    const a = indices[i + e];
    const b = indices[i + ((e + 1) % 3)];
    const key = Math.min(a, b) * n + Math.max(a, b);
    count.set(key, (count.get(key) || 0) + (a < b ? 1 : -1));
  }
  return [...count.values()].filter((v) => v !== 0).length;
}
const sphere = (r, c = [0, 0, 0]) => (p) => r - Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);

test('case table: 254 patterns make triangles, the empty and full ones do not', () => {
  assert.equal(CASES.filter((c) => c.length).length, 254);
  assert.ok(CASES.every((c) => c.length % 3 === 0 && c.length <= 15));
});

test('sphere with unequal spacing: volume and area match the formulas', () => {
  const r = 20;
  const mesh = marchingCubes(analytic([60, 50, 34], [0.8, 1, 1.5], sphere(r)), 0);
  const volume = (4 / 3) * Math.PI * r ** 3;
  const area = 4 * Math.PI * r ** 2;
  const dv = (meshVolume(mesh) / volume - 1) * 100;
  const da = (meshArea(mesh) / area - 1) * 100;
  console.log(`    sphere r=20 mm: volume ${meshVolume(mesh).toFixed(1)} mm³ vs ${volume.toFixed(1)} (${dv.toFixed(3)}%), area ${da.toFixed(3)}%`);
  assert.ok(Math.abs(dv) < 0.5);
  assert.ok(Math.abs(da) < 0.5);
  assert.equal(openEdges(mesh), 0);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = mesh.positions.subarray(i, i + 3);
    assert.ok(Math.abs(Math.hypot(...p) - r) < 0.05);
    const n = mesh.normals.subarray(i, i + 3);
    assert.ok((p[0] * n[0] + p[1] * n[1] + p[2] * n[2]) / r > 0.98, 'normals point outward');
  }
});

test('finer sampling gives a smaller volume error', () => {
  const error = (h) => { const n = Math.ceil(26 / h); return Math.abs(meshVolume(marchingCubes(analytic([n, n, n], [h, h, h], sphere(10)), 0)) / ((4 / 3) * Math.PI * 1000) - 1); };
  assert.ok(error(1) < error(2) / 3);
  assert.ok(error(0.5) < error(1) / 3);
});

test('rotated volume far from the origin gives the same sphere', () => {
  const [c, s] = [Math.cos(0.4), Math.sin(0.4)];
  const dirs = [[c, s, 0], [-s, c, 0], [0, 0, 1]];
  const origin = [300, -200, 900];
  const spacing = [0.7, 0.9, 1.1];
  const dims = [50, 40, 32];
  const centre = [0, 1, 2].map((r) => origin[r] + [0, 1, 2].reduce((t, a) => t + (dirs[a][r] * spacing[a] * dims[a]) / 2, 0));
  const mesh = marchingCubes(analytic(dims, spacing, sphere(12, centre), { origin, dirs }), 0);
  assert.ok(Math.abs(meshVolume(mesh) / ((4 / 3) * Math.PI * 12 ** 3) - 1) < 0.01);
});

test('no cracks on random noise, which hits every ambiguous case', () => {
  let seed = 11;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (const iso of [0.3, 0.5, 0.7]) {
    const mesh = marchingCubes(analytic([24, 23, 22], [1, 1, 1], random), iso);
    assert.ok(mesh.indices.length > 10000);
    assert.equal(openEdges(mesh), 0);
    assert.ok(meshVolume(mesh) > 0);
  }
});

test('a box filling the whole scan is closed at the borders', () => {
  const mesh = marchingCubes(analytic([10, 10, 10], [1, 1, 1], () => 100), 50);
  assert.equal(openEdges(mesh), 0);
});

test('largest piece drops the smaller sphere', () => {
  const f = (p) => Math.max(sphere(8, [-10, 0, 0])(p), sphere(4, [10, 0, 0])(p));
  const all = marchingCubes(analytic([60, 40, 40], [0.7, 0.7, 0.7], f), 0);
  const big = largestPiece(all);
  assert.ok(Math.abs(meshVolume(big) / ((4 / 3) * Math.PI * 512) - 1) < 0.02);
  assert.ok(big.indices.length < all.indices.length);
  assert.equal(openEdges(big), 0);
});

test('triangle limit is reported', () => {
  assert.throws(() => marchingCubes(analytic([60, 60, 60], [1, 1, 1], sphere(25)), 0, { maxTriangles: 1000 }), /triangles/);
});

test('STL: size, triangle count, units and winding survive a round trip', () => {
  const mesh = marchingCubes(analytic([30, 30, 30], [1, 1, 1], sphere(10)), 0);
  const stl = toStl(mesh, 'test');
  const view = new DataView(stl);
  const n = view.getUint32(80, true);
  assert.equal(n, mesh.indices.length / 3);
  assert.equal(stl.byteLength, 84 + 50 * n);
  let volume = 0;
  for (let i = 0; i < n; i++) {
    const v = Array.from({ length: 9 }, (_, f) => view.getFloat32(84 + i * 50 + 12 + f * 4, true));
    volume += (v[0] * (v[4] * v[8] - v[5] * v[7]) + v[1] * (v[5] * v[6] - v[3] * v[8]) + v[2] * (v[3] * v[7] - v[4] * v[6])) / 6;
  }
  assert.ok(Math.abs(volume - meshVolume(mesh)) < 0.5);
});
