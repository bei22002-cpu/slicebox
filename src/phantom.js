// Copyright (c) 2026 John Beimfohr. All rights reserved.
// A computer-generated test object with exactly known dimensions. Not a scan of anything.
// It is written out as DICOM files and read back by the normal loader.
import { writeDicom } from './dicom/writer.js';
import { distanceMm, patientToVoxel, voxelIndex } from './volume.js';
import { largestPiece, marchingCubes, meshVolume } from './mesh.js';

// Deliberately unequal spacing, so a viewer that ignored it would fail.
const GRID = { cols: 160, rows: 160, slices: 80, colSpacing: 0.8, rowSpacing: 1.0, sliceSpacing: 1.5 };
const HALF = [(GRID.cols - 1) * 0.4, (GRID.rows - 1) * 0.5, (GRID.slices - 1) * 0.75];

const sphere = (c, r) => (p) => Math.sqrt((p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2) - r;
const box = (c, h) => (p) => Math.max(Math.abs(p[0] - c[0]) - h[0], Math.abs(p[1] - c[1]) - h[1], Math.abs(p[2] - c[2]) - h[2]);
const rod = (c, r, h) => (p) => Math.max(Math.sqrt((p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2) - r, Math.abs(p[2] - c[2]) - h);

export const POINTS = {
  rodA: [-45, -60, 0], rodB: [-9, -12, 0],
  beadA: [10, -60, -24], beadB: [46, -60, 24], beadC: [10, -24, 24],
};
export const SPHERE_RADIUS = 20;

// Later shapes replace earlier ones. Values are in HU.
const SHAPES = [
  { hu: 0, at: box([0, 0, 0], [56, 72, 54]) },
  { hu: 1000, at: sphere([25, 35, 0], SPHERE_RADIUS) },
  { hu: 300, at: box([-32, 40, 0], [12, 12, 12]) },
  { hu: 1500, at: rod(POINTS.rodA, 3, 50) },
  { hu: 1500, at: rod(POINTS.rodB, 3, 50) },
  { hu: 1500, at: sphere(POINTS.beadA, 4) },
  { hu: 1500, at: sphere(POINTS.beadB, 4) },
  { hu: 1500, at: sphere(POINTS.beadC, 4) },
];

export const KNOWN = [
  { id: 'axial', name: 'Rod to rod (axial)', truth: 60, unit: 'mm' },
  { id: 'coronal', name: 'Bead to bead (coronal)', truth: 60, unit: 'mm' },
  { id: 'sagittal', name: 'Bead to bead (sagittal)', truth: 60, unit: 'mm' },
  { id: 'sphere', name: 'Volume of 40 mm sphere', truth: (4 / 3) * Math.PI * SPHERE_RADIUS ** 3 / 1000, unit: 'mL' },
];

const huAt = (p) => { let v = -1000; for (const s of SHAPES) if (s.at(p) <= 0) v = s.hu; return v; };

/** HU averaged over the voxel, the way a scanner blurs an edge that crosses a voxel. */
function voxelValue(centre) {
  const reach = 1.01; // half the voxel diagonal, in mm
  let plain = true;
  let value = -1000;
  for (const s of SHAPES) {
    const d = s.at(centre);
    if (Math.abs(d) <= reach) plain = false;
    if (d <= 0) value = s.hu;
  }
  if (plain) return value;
  const n = 5;
  let sum = 0;
  for (let c = 0; c < n; c++) for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
    sum += huAt([
      centre[0] + ((a + 0.5) / n - 0.5) * GRID.colSpacing,
      centre[1] + ((b + 0.5) / n - 0.5) * GRID.rowSpacing,
      centre[2] + ((c + 0.5) / n - 0.5) * GRID.sliceSpacing,
    ]);
  }
  return sum / n ** 3;
}

/** Returns loader sources, deliberately not in slice order. */
export function phantomSources() {
  const { cols, rows, slices, colSpacing, rowSpacing, sliceSpacing } = GRID;
  const make = (k) => {
    const pixels = new Uint8Array(cols * rows * 2);
    const view = new DataView(pixels.buffer);
    let o = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++, o += 2) {
      const hu = voxelValue([i * colSpacing - HALF[0], j * rowSpacing - HALF[1], k * sliceSpacing - HALF[2]]);
      view.setUint16(o, Math.round(hu) + 1024, true);
    }
    const uid = '2.25.99887766554433221100';
    return writeDicom([
      ['00080008', 'CS', ['DERIVED', 'SECONDARY']],
      ['00080016', 'UI', '1.2.840.10008.5.1.4.1.1.2'],
      ['00080018', 'UI', `${uid}.3.${k + 1}`],
      ['00080060', 'CS', 'CT'],
      ['00081030', 'LO', 'SYNTHETIC TEST OBJECT, NOT A SCAN'],
      ['0008103e', 'LO', 'Synthetic phantom'],
      ['00100010', 'PN', 'SYNTHETIC^PHANTOM'],
      ['00100020', 'LO', 'SYNTHETIC'],
      ['00180050', 'DS', sliceSpacing],
      ['0020000d', 'UI', `${uid}.1`],
      ['0020000e', 'UI', `${uid}.2`],
      ['00200013', 'IS', ((k * 37) % slices) + 1], // shuffled on purpose: only position is reliable
      ['00200032', 'DS', [-HALF[0], -HALF[1], k * sliceSpacing - HALF[2]].map((v) => v.toFixed(4))],
      ['00200037', 'DS', [1, 0, 0, 0, 1, 0]],
      ['00280002', 'US', 1],
      ['00280004', 'CS', 'MONOCHROME2'],
      ['00280010', 'US', rows],
      ['00280011', 'US', cols],
      ['00280030', 'DS', [rowSpacing, colSpacing]],
      ['00280100', 'US', 16],
      ['00280101', 'US', 12],
      ['00280102', 'US', 11],
      ['00280103', 'US', 0],
      ['00281050', 'DS', 300],
      ['00281051', 'DS', 2400],
      ['00281052', 'DS', -1024],
      ['00281053', 'DS', 1],
      ['00281054', 'LO', 'HU'],
      ['7fe00010', 'OW', pixels],
    ]);
  };
  const cache = new Map();
  return Array.from({ length: slices }, (_, n) => (n * 37) % slices).map((k) => ({
    name: `phantom/slice-${String(k + 1).padStart(3, '0')}.dcm`,
    async read() {
      if (!cache.has(k)) cache.set(k, make(k));
      return cache.get(k);
    },
  }));
}

/** Find the centre of a bright object near `guess` (patient mm) from the voxel values alone. */
export function brightCentre(vol, guess, radius, planar = false) {
  const g = patientToVoxel(vol, guess);
  const reach = vol.spacing.map((s) => Math.ceil(radius / s));
  if (planar) { g[2] = Math.round(g[2]); reach[2] = 0; }
  const sum = [0, 0, 0];
  let total = 0;
  for (let k = Math.round(g[2]) - reach[2]; k <= Math.round(g[2]) + reach[2]; k++)
    for (let j = Math.round(g[1]) - reach[1]; j <= Math.round(g[1]) + reach[1]; j++)
      for (let i = Math.round(g[0]) - reach[0]; i <= Math.round(g[0]) + reach[0]; i++) {
        const w = Math.max(0, vol.data[voxelIndex(vol, i, j, k)]);
        total += w; sum[0] += w * i; sum[1] += w * j; sum[2] += w * k;
      }
  return sum.map((s) => s / total);
}

/** Measure the phantom from its voxels and compare with the design values. */
export function checkPhantom(vol) {
  const between = (a, b, planar) => distanceMm(vol, brightCentre(vol, a, 6, planar), brightCentre(vol, b, 6, planar));
  const mesh = largestPiece(marchingCubes(vol, 500)); // halfway between water (0) and the sphere (1000)
  const measured = {
    axial: between(POINTS.rodA, POINTS.rodB, true),
    coronal: between(POINTS.beadA, POINTS.beadB),
    sagittal: between(POINTS.beadA, POINTS.beadC),
    sphere: meshVolume(mesh) / 1000,
  };
  return KNOWN.map((k) => ({ ...k, measured: measured[k.id], errorPercent: (measured[k.id] / k.truth - 1) * 100 }));
}
