// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Builds a 3D volume from image frames.
//
// Patient coordinates are DICOM LPS millimetres: +x = patient left, +y = posterior, +z = superior.
// A finished volume always has perpendicular axes, ordered so that axis 0 is closest to +x,
// axis 1 to +y and axis 2 to +z. Integer voxel coordinates are voxel centres.
import { DicomError, parseDicom } from './dicom/parser.js';
import { decodeFrame } from './dicom/pixels.js';
import { describeImages, valueUnit } from './dicom/images.js';
import { isZip, readZip } from './dicom/zip.js';

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a) => { const n = Math.hypot(...a); return a.map((v) => v / n); };
const close = (a, b, tolerance) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

const MAX_BYTES = 1.2e9;
const deg = (r) => (r * 180) / Math.PI;

export const voxelToPatient = (vol, v) =>
  [0, 1, 2].map((r) => vol.origin[r] + vol.dirs[0][r] * vol.spacing[0] * v[0] + vol.dirs[1][r] * vol.spacing[1] * v[1] + vol.dirs[2][r] * vol.spacing[2] * v[2]);

export const patientToVoxel = (vol, p) => {
  const d = sub(p, vol.origin);
  return [0, 1, 2].map((a) => dot(d, vol.dirs[a]) / vol.spacing[a]);
};

/** Straight-line distance in millimetres between two voxel positions (fractions allowed). */
export const distanceMm = (vol, a, b) => Math.hypot(...[0, 1, 2].map((i) => (a[i] - b[i]) * vol.spacing[i]));

export const voxelIndex = (vol, i, j, k) => i + vol.dims[0] * (j + vol.dims[1] * k);

/**
 * Read headers from sources of the form { name, read(): Promise<Uint8Array> }.
 * Pixels are not kept: each file is read again when its series is opened.
 */
export async function scanSources(sources, onProgress = () => {}) {
  const images = [];
  const problems = [];
  const queue = [...sources];
  let done = 0;
  let total = queue.length;
  while (queue.length) {
    const source = queue.shift();
    try {
      const bytes = await source.read();
      if (isZip(bytes)) {
        const entries = readZip(bytes);
        queue.unshift(...entries);
        total += entries.length;
      } else if (/(^|\/)DICOMDIR$/i.test(source.name)) {
        // An index file. The images it lists are read directly.
      } else {
        const parsed = await parseDicom(bytes);
        for (const image of describeImages(parsed)) images.push({ ...image, source });
      }
    } catch (e) {
      const known = e instanceof DicomError;
      problems.push({ name: source.name, code: known ? e.code : 'read', message: known ? e.message : `The file could not be read (${e.message || e}).` });
    }
    done++;
    if (done % 8 === 0) onProgress(done, total);
  }
  onProgress(done, total);
  return { stacks: groupStacks(images), problems };
}

const normalOf = (image) => unit(cross(image.rowDir, image.colDir));

/** Split images into stacks that can each become one volume. */
export function groupStacks(images) {
  const groups = [];
  const seen = new Set();
  for (const image of images) {
    const id = `${image.sopUID}#${image.frameIndex}`;
    if (image.sopUID && seen.has(id)) continue; // same file twice
    seen.add(id);
    const g = groups.find(({ ref }) => ref.seriesUID === image.seriesUID && ref.rows === image.rows && ref.cols === image.cols
      && Math.abs(ref.rowSpacing - image.rowSpacing) < 1e-3 && Math.abs(ref.colSpacing - image.colSpacing) < 1e-3
      && close(ref.rowDir, image.rowDir, 2e-3) && close(ref.colDir, image.colDir, 2e-3));
    if (g) g.images.push(image);
    else groups.push({ ref: image, images: [image] });
  }

  const stacks = [];
  for (const { ref, images: list } of groups) {
    const normal = normalOf(ref);
    for (const image of list) image.depth = dot(normal, image.position);
    list.sort((a, b) => a.depth - b.depth || a.temporal - b.temporal || a.echo - b.echo || a.acquisition - b.acquisition || a.instance - b.instance || a.frameIndex - b.frameIndex);
    // Several images at the same position means several volumes (phases, echoes) in one series.
    const positions = [];
    for (const image of list) {
      const last = positions[positions.length - 1];
      if (last && image.depth - last[0].depth < 1e-3) last.push(image);
      else positions.push([image]);
    }
    const repeats = Math.min(...positions.map((p) => p.length));
    const even = positions.every((p) => p.length === repeats);
    const volumes = even ? repeats : 1;
    for (let v = 0; v < volumes; v++) {
      const slices = positions.map((p) => p[v]);
      const notes = [];
      if (!even) notes.push('Some slice positions appear more than once. Only the first image at each position is used.');
      stacks.push({ slices, notes, normal, volumeNumber: volumes > 1 ? v + 1 : 0, volumeCount: volumes });
    }
  }
  stacks.sort((a, b) => b.slices.length - a.slices.length);
  return stacks;
}

export function stackLabel(stack) {
  const s = stack.slices[0];
  const name = s.seriesDescription || s.studyDescription || (s.seriesNumber !== undefined ? `Series ${s.seriesNumber}` : 'Unnamed series');
  const part = stack.volumeCount > 1 ? `, volume ${stack.volumeNumber} of ${stack.volumeCount}` : '';
  return `${name}${part} (${s.modality}, ${stack.slices.length} ${stack.slices.length === 1 ? 'image' : 'images'})`;
}

/** Decide the output grid from slice positions alone. Exported for tests. */
export function planGrid(stack) {
  const { slices, normal } = stack;
  const ref = slices[0];
  const n = slices.length;
  if (n < 2) throw new DicomError('too-few', 'This series has only one image. At least two slices at different positions are needed to build a volume.');
  const row = unit(ref.rowDir);
  const col = unit(ref.colDir);
  if (Math.abs(dot(row, col)) > 1e-3) throw new DicomError('corrupt', 'The image axes in the header are not perpendicular.');
  const z = slices.map((s) => dot(normal, sub(s.position, ref.position)));
  // Sideways drift of each slice in pixels. Non-zero for a tilted CT gantry.
  const u = slices.map((s) => dot(row, sub(s.position, ref.position)) / ref.colSpacing);
  const v = slices.map((s) => dot(col, sub(s.position, ref.position)) / ref.rowSpacing);
  const gaps = z.slice(1).map((d, i) => d - z[i]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const span = z[n - 1];
  const step = span / (n - 1);
  const uneven = Math.max(...z.map((d, i) => Math.abs(d - i * step))) > 0.05 * step;
  const drift = Math.max(...u.map(Math.abs), ...v.map(Math.abs));
  const sheared = drift > 0.25;
  const notes = [...stack.notes];
  const plan = { row, col, normal, z, u, v, uneven, sheared, notes, cols: ref.cols, rows: ref.rows, nz: n, dz: step, u0: 0, v0: 0 };
  if (uneven) {
    plan.nz = Math.max(2, Math.round(span / median) + 1);
    plan.dz = span / (plan.nz - 1);
    const largest = sorted[sorted.length - 1];
    notes.push(`Slice spacing is uneven (${sorted[0].toFixed(2)} to ${largest.toFixed(2)} mm). ${largest > 1.5 * median ? 'Slices may be missing. ' : ''}The gaps were filled by linear interpolation, so detail there is estimated.`);
  }
  if (sheared) {
    plan.u0 = Math.floor(Math.min(...u) + 1e-6);
    plan.v0 = Math.floor(Math.min(...v) + 1e-6);
    plan.cols = ref.cols + Math.ceil(Math.max(...u) - 1e-6) - plan.u0;
    plan.rows = ref.rows + Math.ceil(Math.max(...v) - 1e-6) - plan.v0;
    const tilt = deg(Math.atan(Math.hypot((u[n - 1] * ref.colSpacing), (v[n - 1] * ref.rowSpacing)) / span));
    notes.push(`The slices are tilted by ${tilt.toFixed(1)}° (gantry tilt). They were resampled onto a straight grid so proportions and distances are correct.`);
  }
  return plan;
}

/** Decode every slice and assemble the volume. */
export async function buildVolume(stack, onProgress = () => {}) {
  const plan = planGrid(stack);
  const { slices } = stack;
  const ref = slices[0];
  const { cols, rows, nz } = plan;
  const resample = plan.uneven || plan.sheared;

  // Int16 when every rescaled value fits exactly, otherwise Float32.
  const fits = slices.every((s) => {
    const lo = s.signed ? -(2 ** (s.bitsStored - 1)) : 0;
    const hi = s.signed ? 2 ** (s.bitsStored - 1) - 1 : 2 ** s.bitsStored - 1;
    const ends = [lo * s.slope + s.intercept, hi * s.slope + s.intercept];
    return Number.isInteger(s.slope) && Number.isInteger(s.intercept) && Math.min(...ends) >= -32768 && Math.max(...ends) <= 32767;
  });
  const voxels = cols * rows * nz;
  const bytes = voxels * (fits ? 2 : 4);
  if (bytes > MAX_BYTES) {
    throw new DicomError('too-large', `This series needs ${(bytes / 1e9).toFixed(1)} GB of memory. The limit here is ${(MAX_BYTES / 1e9).toFixed(1)} GB.`);
  }
  let data;
  try {
    data = fits ? new Int16Array(voxels) : new Float32Array(voxels);
  } catch {
    throw new DicomError('too-large', 'The browser could not reserve enough memory for this series.');
  }

  let cachedSource = null;
  let cachedParse = null;
  const readSlice = async (k) => {
    const s = slices[k];
    if (cachedSource !== s.source) {
      cachedParse = await parseDicom(await s.source.read());
      cachedSource = s.source;
    }
    let stored;
    try {
      stored = decodeFrame(cachedParse, s);
    } catch (e) {
      if (e instanceof DicomError) e.message = `${s.source.name}: ${e.message}`;
      throw e;
    }
    const out = new Float32Array(stored.length);
    for (let i = 0; i < out.length; i++) out[i] = stored[i] * s.slope + s.intercept;
    if (k % 6 === 0) {
      onProgress(k + 1, slices.length);
      await new Promise((r) => setTimeout(r));
    }
    return out;
  };

  const area = cols * rows;
  if (!resample) {
    for (let k = 0; k < nz; k++) data.set(await readSlice(k), k * area);
  } else {
    let lower = -1;
    let a = null;
    let b = null;
    let fill = Infinity;
    const placed = (k, image) => {
      // Shift one slice sideways into the straight grid (bilinear).
      if (!plan.sheared) return image;
      const out = new Float32Array(area).fill(NaN);
      const du = plan.u[k] - plan.u0;
      const dv = plan.v[k] - plan.v0;
      for (let y = 0; y < rows; y++) {
        const sy = y - dv;
        if (sy < -1e-4 || sy > ref.rows - 1 + 1e-4) continue;
        const y0 = Math.min(ref.rows - 1, Math.max(0, Math.floor(sy + 1e-6)));
        const y1 = Math.min(ref.rows - 1, y0 + 1);
        const fy = Math.max(0, sy - y0);
        for (let x = 0; x < cols; x++) {
          const sx = x - du;
          if (sx < -1e-4 || sx > ref.cols - 1 + 1e-4) continue;
          const x0 = Math.min(ref.cols - 1, Math.max(0, Math.floor(sx + 1e-6)));
          const x1 = Math.min(ref.cols - 1, x0 + 1);
          const fx = Math.max(0, sx - x0);
          const top = image[y0 * ref.cols + x0] * (1 - fx) + image[y0 * ref.cols + x1] * fx;
          const low = image[y1 * ref.cols + x0] * (1 - fx) + image[y1 * ref.cols + x1] * fx;
          out[y * cols + x] = top * (1 - fy) + low * fy;
        }
      }
      return out;
    };
    const load = async (k) => {
      const image = await readSlice(k);
      for (const value of image) if (value < fill) fill = value;
      return placed(k, image);
    };
    for (let k = 0; k < nz; k++) {
      const z = k * plan.dz;
      let i = Math.max(0, lower);
      while (i < slices.length - 2 && plan.z[i + 1] <= z + 1e-6) i++;
      if (i !== lower) {
        a = i === lower + 1 && b ? b : await load(i);
        b = await load(i + 1);
        lower = i;
      }
      const t = Math.min(1, Math.max(0, (z - plan.z[i]) / (plan.z[i + 1] - plan.z[i])));
      const at = k * area;
      for (let q = 0; q < area; q++) {
        let value = t < 1e-6 ? a[q] : t > 1 - 1e-6 ? b[q] : a[q] * (1 - t) + b[q] * t;
        if (Number.isNaN(value)) value = Number.isNaN(a[q]) ? (Number.isNaN(b[q]) ? fill : b[q]) : a[q];
        data[at + q] = fits ? Math.round(value) : value;
      }
    }
  }
  onProgress(slices.length, slices.length);

  const spacing = [ref.colSpacing, ref.rowSpacing, plan.dz];
  const origin = [0, 1, 2].map((r) => ref.position[r] + plan.row[r] * plan.u0 * spacing[0] + plan.col[r] * plan.v0 * spacing[1]);
  let vol = { data, dims: [cols, rows, nz], spacing, origin, dirs: [plan.row, plan.col, plan.normal] };
  vol = toCanonicalAxes(vol);

  const oblique = deg(Math.acos(Math.min(1, Math.min(...[0, 1, 2].map((i) => Math.abs(vol.dirs[i][i]))))));
  if (oblique > 1) plan.notes.push(`This scan is rotated ${oblique.toFixed(1)}° from the body axes. The views follow the scan grid, so “axial” means closest to axial.`);
  return Object.assign(vol, {
    notes: plan.notes,
    oblique,
    unit: valueUnit(ref),
    modality: ref.modality,
    inverted: ref.inverted,
    fileWindow: ref.window,
    label: stackLabel(stack),
    syntax: ref.transferSyntaxName,
    sliceCount: slices.length,
    stats: volumeStats(vol.data),
  });
}

/** Reorder and flip axes so they run closest to left, posterior, superior. No interpolation. */
export function toCanonicalAxes(vol) {
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  let best = orders[0];
  let bestScore = -1;
  for (const order of orders) {
    const score = order.reduce((s, from, to) => s + Math.abs(vol.dirs[from][to]), 0);
    if (score > bestScore + 1e-9) { bestScore = score; best = order; }
  }
  const flip = best.map((from, to) => vol.dirs[from][to] < 0);
  if (best.every((v, i) => v === i) && !flip.some(Boolean)) return vol;
  const stride = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
  const dims = best.map((from) => vol.dims[from]);
  const step = best.map((from, to) => (flip[to] ? -stride[from] : stride[from]));
  const corner = best.map((from, to) => (flip[to] ? vol.dims[from] - 1 : 0));
  const start = best.reduce((s, from, to) => s + corner[to] * stride[from], 0);
  const out = new vol.data.constructor(vol.data.length);
  let q = 0;
  for (let k = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      let p = start + j * step[1] + k * step[2];
      for (let i = 0; i < dims[0]; i++, p += step[0]) out[q++] = vol.data[p];
    }
  }
  const cornerOld = [0, 0, 0];
  best.forEach((from, to) => { cornerOld[from] = corner[to]; });
  return {
    ...vol,
    data: out,
    dims,
    spacing: best.map((from) => vol.spacing[from]),
    dirs: best.map((from, to) => vol.dirs[from].map((c) => (flip[to] ? -c : c))),
    origin: voxelToPatient(vol, cornerOld),
  };
}

export function volumeStats(data) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const bins = new Float64Array(1024);
  const scale = max > min ? 1023 / (max - min) : 0;
  const stride = Math.max(1, Math.floor(data.length / 4e6));
  let n = 0;
  for (let i = 0; i < data.length; i += stride, n++) bins[Math.round((data[i] - min) * scale)]++;
  const percentile = (p) => {
    let sum = 0;
    for (let i = 0; i < 1024; i++) { sum += bins[i]; if (sum >= p * n) return min + i / (scale || 1); }
    return max;
  };
  return { min, max, p2: percentile(0.02), p50: percentile(0.5), p90: percentile(0.9), p995: percentile(0.995) };
}

/** Average 2 voxels along each axis whose spacing is still fine enough. Keeps physical size. */
export function halve(vol, force = false) {
  const finest = Math.min(...vol.spacing.filter((_, a) => vol.dims[a] > 3));
  const f = vol.spacing.map((s, a) => (vol.dims[a] > 3 && (force || s < finest * 1.9) ? 2 : 1));
  const dims = vol.dims.map((d, a) => Math.max(1, Math.floor(d / f[a])));
  const out = new Float32Array(dims[0] * dims[1] * dims[2]);
  const weight = 1 / (f[0] * f[1] * f[2]);
  let q = 0;
  for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++) {
    let sum = 0;
    for (let c = 0; c < f[2]; c++) for (let b = 0; b < f[1]; b++) for (let a = 0; a < f[0]; a++) {
      sum += vol.data[voxelIndex(vol, i * f[0] + a, j * f[1] + b, k * f[2] + c)];
    }
    out[q++] = sum * weight;
  }
  return { ...vol, data: out, dims, spacing: vol.spacing.map((s, a) => s * f[a]), origin: voxelToPatient(vol, f.map((n) => (n - 1) / 2)) };
}
