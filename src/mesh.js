// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Marching cubes surface extraction, mesh measurements and STL export.
//
// The case table is generated rather than copied. For each of the 256 corner patterns we draw
// the cut line on every cube face, then join the lines into loops. On faces with two possible
// cuts (diagonal corners inside) we always cut the inside corners off separately. The rule only
// looks at the shared face, so neighbouring cubes agree and the surface has no cracks.

// Corner c sits at (c & 1, c >> 1 & 1, c >> 2 & 1).
const EDGES = [];
for (let a = 0; a < 8; a++) for (let bit = 1; bit < 8; bit <<= 1) if (!(a & bit)) EDGES.push([a, a | bit]);
const edgeBetween = (a, b) => EDGES.findIndex(([p, q]) => (p === a && q === b) || (p === b && q === a));
// Corners of each face, counter-clockwise seen from outside.
const FACES = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];

export const CASES = Array.from({ length: 256 }, (_, pattern) => {
  const inside = (c) => (pattern >> c) & 1;
  const next = new Map();
  for (const face of FACES) {
    for (let i = 0; i < 4; i++) {
      // A run of inside corners starts where we step in and ends where we step out.
      if (inside(face[i]) || !inside(face[(i + 1) % 4])) continue;
      let j = (i + 1) % 4;
      while (inside(face[(j + 1) % 4])) j = (j + 1) % 4;
      next.set(edgeBetween(face[i], face[(i + 1) % 4]), edgeBetween(face[j], face[(j + 1) % 4]));
    }
  }
  const triangles = [];
  while (next.size) {
    const loop = [];
    let e = next.keys().next().value;
    while (next.has(e)) { loop.push(e); const n = next.get(e); next.delete(e); e = n; }
    for (let i = 1; i + 1 < loop.length; i++) triangles.push(loop[0], loop[i], loop[i + 1]);
  }
  return triangles;
});

class Grow {
  constructor(Type, size) { this.Type = Type; this.data = new Type(size); this.length = 0; }
  need(n) {
    if (this.length + n <= this.data.length) return;
    const bigger = new this.Type(Math.max(this.data.length * 2, this.length + n));
    bigger.set(this.data);
    this.data = bigger;
  }
  trimmed() { return this.data.slice(0, this.length); }
}

/**
 * Surface where the volume crosses `iso`; values >= iso are inside.
 * The volume is treated as surrounded by low values, so the surface is closed
 * where an object touches the edge of the scan.
 * Returns positions and normals in patient millimetres (LPS).
 */
export function marchingCubes(vol, iso, { maxTriangles = 8e6 } = {}) {
  const { data, dims: [nx, ny, nz], spacing, origin, dirs } = vol;
  let low = iso;
  for (let i = 0; i < data.length; i++) if (data[i] < low) low = data[i];
  const outside = Math.min(low, iso - 1e-3 * Math.max(1, Math.abs(iso)));
  const px = nx + 2;
  const py = ny + 2;
  const layer = px * py;
  const readLayer = (k, into) => {
    into.fill(outside);
    if (k < 0 || k >= nz) return into;
    for (let j = 0; j < ny; j++) {
      const from = nx * (j + ny * k);
      into.set(data.subarray(from, from + nx), (j + 1) * px + 1);
    }
    return into;
  };
  const at = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? outside : data[i + nx * (j + ny * k)]);
  const slope = (i, j, k, a) => (a === 0 ? at(i + 1, j, k) - at(i - 1, j, k) : a === 1 ? at(i, j + 1, k) - at(i, j - 1, k) : at(i, j, k + 1) - at(i, j, k - 1));

  const positions = new Grow(Float32Array, 3 << 16);
  const normals = new Grow(Float32Array, 3 << 16);
  const indices = new Grow(Uint32Array, 3 << 17);
  let below = readLayer(-1, new Float32Array(layer));
  let above = new Float32Array(layer);
  // Vertex ids already made on x-edges, y-edges (per layer) and z-edges (between layers).
  let xBelow = new Int32Array(layer).fill(-1);
  let yBelow = new Int32Array(layer).fill(-1);
  let xAbove = new Int32Array(layer).fill(-1);
  let yAbove = new Int32Array(layer).fill(-1);
  const zEdges = new Int32Array(layer).fill(-1);

  const makeVertex = (i, j, k, axis, va, vb) => {
    const t = (iso - va) / (vb - va);
    const v = [i, j, k];
    const end = [i, j, k];
    end[axis]++;
    const local = [v[0], v[1], v[2]];
    local[axis] += t;
    // Normal: downhill direction of the image values, interpolated along the edge.
    const g = [0, 0, 0];
    for (let a = 0; a < 3; a++) g[a] = (slope(i, j, k, a) * (1 - t) + slope(end[0], end[1], end[2], a) * t) / spacing[a];
    const m = -1 / (Math.hypot(g[0], g[1], g[2]) || 1);
    positions.need(3);
    normals.need(3);
    for (let r = 0; r < 3; r++) {
      positions.data[positions.length++] = origin[r] + dirs[0][r] * spacing[0] * local[0] + dirs[1][r] * spacing[1] * local[1] + dirs[2][r] * spacing[2] * local[2];
      normals.data[normals.length++] = (dirs[0][r] * g[0] + dirs[1][r] * g[1] + dirs[2][r] * g[2]) * m;
    }
    return positions.length / 3 - 1;
  };

  const ids = new Int32Array(12);
  const value = new Float64Array(8);
  for (let k = -1; k < nz; k++) {
    readLayer(k + 1, above);
    xAbove.fill(-1);
    yAbove.fill(-1);
    zEdges.fill(-1);
    for (let j = -1; j < ny; j++) {
      let c = (j + 1) * px;
      for (let i = -1; i < nx; i++, c++) {
        value[0] = below[c]; value[1] = below[c + 1]; value[2] = below[c + px]; value[3] = below[c + px + 1];
        value[4] = above[c]; value[5] = above[c + 1]; value[6] = above[c + px]; value[7] = above[c + px + 1];
        let pattern = 0;
        for (let q = 0; q < 8; q++) if (value[q] >= iso) pattern |= 1 << q;
        if (pattern === 0 || pattern === 255) continue;
        const triangles = CASES[pattern];
        ids.fill(-1);
        for (const e of triangles) {
          if (ids[e] >= 0) continue;
          const [a, b] = EDGES[e];
          const axis = b - a === 1 ? 0 : b - a === 2 ? 1 : 2;
          const cell = c + (a & 1) + (a & 2 ? px : 0);
          const store = axis === 2 ? zEdges : a & 4 ? (axis ? yAbove : xAbove) : axis ? yBelow : xBelow;
          if (store[cell] < 0) store[cell] = makeVertex(i + (a & 1), j + ((a >> 1) & 1), k + (a >> 2), axis, value[a], value[b]);
          ids[e] = store[cell];
        }
        indices.need(triangles.length);
        for (const e of triangles) indices.data[indices.length++] = ids[e];
      }
    }
    if (indices.length / 3 > maxTriangles) {
      throw new RangeError(`The surface has more than ${(maxTriangles / 1e6).toFixed(0)} million triangles. Raise the threshold or use half detail.`);
    }
    [below, above] = [above, below];
    [xBelow, xAbove] = [xAbove, xBelow];
    [yBelow, yAbove] = [yAbove, yBelow];
  }
  return { positions: positions.trimmed(), normals: normals.trimmed(), indices: indices.trimmed() };
}

/** Enclosed volume in mm³. Positive when triangles face outward. */
export function meshVolume({ positions: p, indices }) {
  // Measure from the first vertex: scanner coordinates can be far from zero.
  const [ox, oy, oz] = p;
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ax = p[a] - ox; const ay = p[a + 1] - oy; const az = p[a + 2] - oz;
    const bx = p[b] - ox; const by = p[b + 1] - oy; const bz = p[b + 2] - oz;
    const cx = p[c] - ox; const cy = p[c + 1] - oy; const cz = p[c + 2] - oz;
    sum += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return sum / 6;
}

export function meshArea({ positions: p, indices }) {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return sum;
}

/** Keep only the connected piece with the most triangles. */
export function largestPiece(mesh) {
  const { positions, normals, indices } = mesh;
  const count = positions.length / 3;
  const parent = new Uint32Array(count).map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = find(indices[i]);
    parent[find(indices[i + 1])] = a;
    parent[find(indices[i + 2])] = a;
  }
  const size = new Uint32Array(count);
  for (let i = 0; i < indices.length; i += 3) size[find(indices[i])]++;
  let best = 0;
  for (let i = 1; i < count; i++) if (size[i] > size[best]) best = i;
  const remap = new Int32Array(count).fill(-1);
  let kept = 0;
  for (let i = 0; i < count; i++) if (find(i) === best) remap[i] = kept++;
  const out = { positions: new Float32Array(kept * 3), normals: new Float32Array(kept * 3), indices: new Uint32Array(size[best] * 3 || 0) };
  for (let i = 0; i < count; i++) {
    if (remap[i] < 0) continue;
    for (let r = 0; r < 3; r++) {
      out.positions[remap[i] * 3 + r] = positions[i * 3 + r];
      out.normals[remap[i] * 3 + r] = normals[i * 3 + r];
    }
  }
  let q = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (remap[indices[i]] < 0) continue;
    for (let r = 0; r < 3; r++) out.indices[q++] = remap[indices[i + r]];
  }
  return out;
}

/** Binary STL in millimetres. */
export function toStl({ positions: p, indices }, title = 'surface') {
  const count = indices.length / 3;
  const buffer = new ArrayBuffer(84 + count * 50);
  const header = new TextEncoder().encode(`Slicebox ${title}. Units: mm. Not for clinical use.`.replace(/[^\x20-\x7e]/g, '?')).subarray(0, 80);
  new Uint8Array(buffer).set(header);
  const view = new DataView(buffer);
  view.setUint32(80, count, true);
  let o = 84;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const ux = p[b] - p[a]; const uy = p[b + 1] - p[a + 1]; const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a]; const vy = p[c + 1] - p[a + 1]; const vz = p[c + 2] - p[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const m = Math.hypot(...n) || 1;
    for (const value of [n[0] / m, n[1] / m, n[2] / m]) { view.setFloat32(o, value, true); o += 4; }
    for (const at of [a, b, c]) for (let r = 0; r < 3; r++) { view.setFloat32(o, p[at + r], true); o += 4; }
    o += 2;
  }
  return buffer;
}
