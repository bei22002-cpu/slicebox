// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Extracts surfaces off the main thread so the page stays responsive.
import { largestPiece, marchingCubes, meshArea, meshVolume } from '../mesh.js';

let volume = null;

self.onmessage = ({ data: message }) => {
  if (message.type === 'volume') { volume = message.volume; return; }
  const { id, iso, largestOnly } = message;
  try {
    const began = performance.now();
    let mesh = marchingCubes(volume, iso);
    if (largestOnly && mesh.indices.length) mesh = largestPiece(mesh);
    const info = {
      triangles: mesh.indices.length / 3,
      volumeMl: meshVolume(mesh) / 1000,
      areaCm2: meshArea(mesh) / 100,
      ms: performance.now() - began,
    };
    self.postMessage({ id, mesh, info }, [mesh.positions.buffer, mesh.normals.buffer, mesh.indices.buffer]);
  } catch (e) {
    const memory = e instanceof RangeError && !/triangles/.test(e.message);
    self.postMessage({ id, error: memory ? 'Not enough memory for this surface. Use half detail or raise the threshold.' : e.message });
  }
};
