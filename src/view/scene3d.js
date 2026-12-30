// Copyright (c) 2026 John Beimfohr. All rights reserved.
// WebGL2 scene: shaded surface mesh or ray-marched volume, with an orbiting camera.
// World space is patient millimetres (LPS) relative to the centre of the volume.
import { cross, dot, halve, voxelToPatient } from '../volume.js';

const MESH_VS = `#version 300 es
layout(location=0) in vec3 position; layout(location=1) in vec3 normal;
uniform mat4 viewProjection; uniform vec3 centre; uniform mat3 toLocal;
out vec3 vNormal; out vec3 vWorld; out vec3 vLocal;
void main() { vWorld = position - centre; vLocal = toLocal * vWorld; vNormal = normal; gl_Position = viewProjection * vec4(vWorld, 1.0); }`;

const MESH_FS = `#version 300 es
precision highp float;
in vec3 vNormal; in vec3 vWorld; in vec3 vLocal;
uniform vec3 eye; uniform vec3 up; uniform vec3 clipLow; uniform vec3 clipHigh;
out vec4 color;
void main() {
  if (any(lessThan(vLocal, clipLow)) || any(greaterThan(vLocal, clipHigh))) discard;
  vec3 v = normalize(eye - vWorld);
  vec3 n = normalize(vNormal);
  bool inner = dot(n, v) < 0.0;
  if (inner) n = -n;
  vec3 light = normalize(v + up * 0.55);
  float diffuse = max(dot(n, light), 0.0);
  float shine = pow(max(dot(n, normalize(light + v)), 0.0), 40.0) * 0.18;
  vec3 base = inner ? vec3(0.62, 0.68, 0.74) : vec3(0.93, 0.90, 0.83);
  color = vec4(pow(base * (0.16 + 0.86 * diffuse) + shine, vec3(0.9)), 1.0);
}`;

const VOLUME_VS = `#version 300 es
out vec2 screen;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0; screen = p; gl_Position = vec4(p, 0.0, 1.0); }`;

const VOLUME_FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 screen;
uniform sampler3D volume; uniform sampler2D transfer;
uniform vec3 eye, right, up, back; uniform vec2 lens; uniform mat3 toLocal;
uniform vec3 boxHalf, clipLow, clipHigh, texel;
uniform float stepMm, opacity, edge, cutFloor; uniform bool mip; uniform vec2 greyWindow; uniform vec3 cutSide;
out vec4 color;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 ray = normalize(toLocal * (right * screen.x * lens.x + up * screen.y * lens.y - back));
  vec3 from = toLocal * eye;
  vec3 inverse = 1.0 / ray;
  vec3 a = (clipLow - from) * inverse, b = (clipHigh - from) * inverse;
  vec3 lo = min(a, b), hi = max(a, b);
  float near = max(max(lo.x, max(lo.y, lo.z)), 0.0), far = min(hi.x, min(hi.y, hi.z));
  if (near >= far) { color = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float t = near + stepMm * hash(gl_FragCoord.xy);
  vec3 sum = vec3(0.0); float alpha = 0.0, peak = 0.0;
  // Entering through the cut plane: paint the slice itself there, in the 2D window's greys.
  if (!mip && dot(cutSide, ray) < 0.0 && abs(dot(abs(cutSide), lo) - near) < 1e-3) {
    float value = texture(volume, (from + ray * (near + 0.01) + boxHalf) / (2.0 * boxHalf)).r;
    if (value > cutFloor) {
      sum = 0.92 * vec3(clamp((value - greyWindow.x) / max(greyWindow.y - greyWindow.x, 1e-5), 0.0, 1.0));
      alpha = 0.92;
    }
  }
  vec3 view = -ray, light = normalize(view + toLocal * up * 0.55);
  for (int i = 0; i < 4096; i++) {
    if (t > far || alpha > 0.985) break;
    vec3 local = from + ray * t;
    vec3 uvw = (local + boxHalf) / (2.0 * boxHalf);
    float value = texture(volume, uvw).r;
    if (mip) peak = max(peak, value);
    else {
      vec4 c = texture(transfer, vec2(value, 0.5));
      float strength = c.a * opacity;
      if (strength > 0.002) {
        vec3 mm = 2.0 * boxHalf * texel;
        vec3 g = vec3(
          texture(volume, uvw + vec3(texel.x, 0, 0)).r - texture(volume, uvw - vec3(texel.x, 0, 0)).r,
          texture(volume, uvw + vec3(0, texel.y, 0)).r - texture(volume, uvw - vec3(0, texel.y, 0)).r,
          texture(volume, uvw + vec3(0, 0, texel.z)).r - texture(volume, uvw - vec3(0, 0, texel.z)).r) / mm;
        float size = length(g);
        vec3 n = size > 1e-6 ? -g / size : view;
        if (dot(n, view) < 0.0) n = -n;
        float lit = smoothstep(0.02, 0.16, size * edge); // no real edge, no shading
        float shade = mix(0.75, 0.22 + 0.80 * max(dot(n, light), 0.0), lit);
        float shine = lit * pow(max(dot(n, normalize(light + view)), 0.0), 30.0) * 0.12;
        float w = 1.0 - pow(1.0 - min(strength, 0.999), stepMm);
        sum += (1.0 - alpha) * w * (c.rgb * shade + shine);
        alpha += (1.0 - alpha) * w;
      }
    }
    t += stepMm;
  }
  if (mip) color = vec4(vec3(clamp((peak - greyWindow.x) / max(greyWindow.y - greyWindow.x, 1e-5), 0.0, 1.0)), 1.0);
  else color = vec4(sum, 1.0);
}`;

const FOV = 0.5; // radians, vertical
const rotate = (v, axis, angle) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = cross(axis, v);
  const d = dot(axis, v) * (1 - c);
  return v.map((n, i) => n * c + x[i] * s + axis[i] * d);
};
const normalize = (v) => { const n = Math.hypot(...v); return v.map((c) => c / n); };

export class Scene3D {
  constructor(canvas, { onLabels, onLost, onRestored }) {
    this.canvas = canvas;
    this.onLabels = onLabels;
    this.mode = 'surface';
    this.moving = false;
    this.opacity = 0.5;
    this.cutFloor = 0;
    this.greyWindow = [0, 1];
    this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!this.gl) return;
    this.setup();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; onLost(); });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.setup(); onRestored(); });
    new ResizeObserver(() => this.request()).observe(canvas);
    this.face('front');
    this.bind();
  }

  get available() { return Boolean(this.gl); }

  setup() {
    const gl = this.gl;
    const program = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, text);
        gl.compileShader(s);
        gl.attachShader(p, s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      const uniforms = {};
      for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0); i++) {
        const { name } = gl.getActiveUniform(p, i);
        uniforms[name] = gl.getUniformLocation(p, name);
      }
      return { program: p, u: uniforms };
    };
    this.meshProgram = program(MESH_VS, MESH_FS);
    this.volumeProgram = program(VOLUME_VS, VOLUME_FS);
    this.emptyArray = gl.createVertexArray();
    this.meshBuffers = null;
    this.volumeTexture = null;
    this.transferTexture = gl.createTexture();
  }

  /** Describe the scan box. Must be called before setMesh / uploadVolume. */
  setFrame(vol) {
    this.volumeSource = vol;
    this.boxHalf = vol.dims.map((n, a) => (n * vol.spacing[a]) / 2);
    this.centre = voxelToPatient(vol, vol.dims.map((n) => (n - 1) / 2));
    this.dirs = vol.dirs;
    this.radius = Math.hypot(...this.boxHalf);
    this.dropMesh();
    if (this.volumeTexture) this.gl.deleteTexture(this.volumeTexture);
    this.volumeTexture = null;
    this.setCut(null);
    this.pan = [0, 0];
    this.zoom = 1;
    this.focusRadius = this.radius;
    this.focus = [0, 0, 0];
    this.face('front');
  }

  /** Remove part of the scan: { axis, keepBelow, at } in voxels, or null. */
  setCut(cut) {
    const slack = 2; // mm, so the capped border of the surface is not clipped
    this.clipLow = this.boxHalf.map((h) => -h - slack);
    this.clipHigh = this.boxHalf.map((h) => h + slack);
    if (cut) {
      const at = (cut.at + 0.5) * this.volumeSource.spacing[cut.axis] - this.boxHalf[cut.axis];
      if (cut.keepBelow) this.clipHigh[cut.axis] = at;
      else this.clipLow[cut.axis] = at;
    }
    this.cutSide = [0, 1, 2].map((a) => (cut?.axis === a ? (cut.keepBelow ? 1 : -1) : 0));
    this.request();
  }

  dropMesh() {
    if (!this.meshBuffers) return;
    for (const b of this.meshBuffers.buffers) this.gl.deleteBuffer(b);
    this.gl.deleteVertexArray(this.meshBuffers.array);
    this.meshBuffers = null;
  }

  setMesh({ positions, normals, indices }) {
    const gl = this.gl;
    this.dropMesh();
    if (indices.length) {
      const array = gl.createVertexArray();
      gl.bindVertexArray(array);
      const buffers = [positions, normals].map((data, slot) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 0, 0);
        return b;
      });
      const index = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.meshBuffers = { array, buffers: [...buffers, index], count: indices.length };
    }
    this.request();
  }

  /** Upload voxels as a 3D texture, halving until they fit the graphics limit. Returns the size used. */
  uploadVolume(maxVoxels) {
    if (this.volumeTexture) return this.textureDims;
    const gl = this.gl;
    let vol = this.volumeSource;
    const limit = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
    while (Math.max(...vol.dims) > limit || vol.dims[0] * vol.dims[1] * vol.dims[2] > maxVoxels) vol = halve(vol, Math.max(...vol.dims) > limit);
    const { min, max } = this.volumeSource.stats;
    const scale = 1 / (max - min || 1);
    const [w, h, d] = vol.dims;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16F, w, h, d);
    const layer = new Float32Array(w * h);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (let k = 0; k < d; k++) {
      const from = k * w * h;
      for (let i = 0; i < layer.length; i++) layer[i] = (vol.data[from + i] - min) * scale;
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, k, w, h, 1, gl.RED, gl.FLOAT, layer);
    }
    for (const [name, value] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'CLAMP_TO_EDGE'], ['WRAP_T', 'CLAMP_TO_EDGE'], ['WRAP_R', 'CLAMP_TO_EDGE']]) {
      gl.texParameteri(gl.TEXTURE_3D, gl[`TEXTURE_${name}`], gl[value]);
    }
    if (gl.getError() === gl.OUT_OF_MEMORY) { gl.deleteTexture(texture); throw new Error('The graphics card ran out of memory for volume rendering.'); }
    this.volumeTexture = texture;
    this.textureDims = vol.dims;
    this.textureStep = Math.min(...vol.spacing);
    // Physical box covered by the texture (an odd voxel may be dropped when halving).
    this.textureHalf = vol.dims.map((n, a) => (n * vol.spacing[a]) / 2);
    return vol.dims;
  }

  /** points: [value, r, g, b, opacity per mm] in data units, ascending. */
  setTransfer(points) {
    const gl = this.gl;
    const { min, max } = this.volumeSource.stats;
    const n = 1024;
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const value = min + ((max - min) * i) / (n - 1);
      let k = points.findIndex((p) => p[0] > value);
      if (k < 0) k = points.length;
      const a = points[Math.max(0, k - 1)];
      const b = points[Math.min(points.length - 1, k)];
      const t = a === b ? 0 : (value - a[0]) / (b[0] - a[0]);
      for (let c = 0; c < 4; c++) out[i * 4 + c] = Math.round(255 * (a[c + 1] + (b[c + 1] - a[c + 1]) * t));
    }
    gl.bindTexture(gl.TEXTURE_2D, this.transferTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, out);
    for (const name of ['MIN_FILTER', 'MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], gl.LINEAR);
    for (const name of ['WRAP_S', 'WRAP_T']) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], gl.CLAMP_TO_EDGE);
    this.request();
  }

  face(side) {
    // back points from the scan toward the viewer; patient left is +x, posterior +y, superior +z.
    const [back, up] = { front: [[0, -1, 0], [0, 0, 1]], back: [[0, 1, 0], [0, 0, 1]], left: [[1, 0, 0], [0, 0, 1]], right: [[-1, 0, 0], [0, 0, 1]], top: [[0, 0, 1], [0, -1, 0]] }[side];
    this.back = back;
    this.up = up;
    this.right = cross(up, back);
    this.request();
  }

  turn(dx, dy) {
    // Horizontal drag spins about the screen's vertical, vertical drag about its horizontal.
    this.right = rotate(this.right, this.up, -dx);
    this.back = rotate(this.back, this.up, -dx);
    this.up = rotate(this.up, this.right, -dy);
    this.back = normalize(cross(this.right, this.up));
    this.up = normalize(cross(this.back, this.right));
    this.right = cross(this.up, this.back);
    this.request();
  }

  bind() {
    const { canvas } = this;
    const pointers = new Map();
    let last = null;
    let settle = 0;
    const nudge = () => {
      this.moving = true;
      clearTimeout(settle);
      settle = setTimeout(() => { this.moving = false; this.request(); }, 180);
      this.request();
    };
    const summary = () => {
      const p = [...pointers.values()];
      const mid = [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
      return { mid, spread: p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0, count: p.length };
    };
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      last = summary();
      this.panning = e.button !== 0 || e.shiftKey;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      const now = summary();
      const dx = now.mid[0] - last.mid[0];
      const dy = now.mid[1] - last.mid[1];
      if (now.count > 1 || this.panning) {
        this.pan = [this.pan[0] + dx, this.pan[1] + dy];
        if (now.count > 1 && last.spread) this.setZoom(this.zoom * (now.spread / last.spread));
      } else this.turn(dx * 0.009, dy * 0.009);
      last = now;
      nudge();
    });
    const end = (e) => { pointers.delete(e.pointerId); if (pointers.size) last = summary(); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-(e.deltaMode ? e.deltaY * 30 : e.deltaY) * 0.0015));
      nudge();
    }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      const step = 0.12;
      const turns = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (turns) this.turn(...turns);
      else if (e.key === '+' || e.key === '=') this.setZoom(this.zoom * 1.2);
      else if (e.key === '-') this.setZoom(this.zoom / 1.2);
      else return;
      e.preventDefault();
      nudge();
    });
  }

  setZoom(z) { this.zoom = Math.min(12, Math.max(0.3, z)); this.request(); }

  request() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.draw(); });
  }

  camera(width, height) {
    const distance = this.focusRadius / Math.sin(FOV / 2);
    const tall = Math.tan(FOV / 2) / this.zoom;
    const lens = width >= height ? [tall * (width / height), tall] : [tall, tall * (height / width)];
    // Pan moves the picture by whole screen pixels at the centre depth.
    const perPixel = (2 * distance * lens[1]) / height;
    const eye = [0, 1, 2].map((i) => this.focus[i] + this.back[i] * distance - this.right[i] * this.pan[0] * perPixel + this.up[i] * this.pan[1] * perPixel);
    return { eye, lens, distance };
  }

  draw() {
    const { gl, canvas } = this;
    if (!gl || this.lost || !this.volumeSource) return;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return;
    let ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (this.mode === 'volume') ratio = this.moving ? Math.min(ratio, 1) * 0.5 : Math.min(ratio, 1.5);
    const width = Math.max(1, Math.round(cw * ratio));
    const height = Math.max(1, Math.round(ch * ratio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { eye, lens, distance } = this.camera(cw, ch);
    const { right, up, back, dirs } = this;
    const toLocal = [0, 1, 2].flatMap((c) => [dirs[0][c], dirs[1][c], dirs[2][c]]);

    if (this.mode === 'surface' && this.meshBuffers) {
      const near = Math.max(1, distance - this.radius * 2.2);
      const far = distance + this.radius * 2.2;
      const view = [right, up, back];
      const rows = [
        [...view[0].map((v) => v / lens[0]), -dot(view[0], eye) / lens[0]],
        [...view[1].map((v) => v / lens[1]), -dot(view[1], eye) / lens[1]],
        [...view[2].map((v) => (v * -(far + near)) / (far - near)), (dot(view[2], eye) * (far + near)) / (far - near) - (2 * far * near) / (far - near)],
        [...view[2].map((v) => -v), dot(view[2], eye)],
      ];
      const matrix = [0, 1, 2, 3].flatMap((c) => rows.map((r) => r[c]));
      const { program, u } = this.meshProgram;
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(program);
      gl.uniformMatrix4fv(u.viewProjection, false, matrix);
      gl.uniformMatrix3fv(u.toLocal, false, toLocal);
      gl.uniform3fv(u.centre, this.centre);
      gl.uniform3fv(u.eye, eye);
      gl.uniform3fv(u.up, up);
      gl.uniform3fv(u.clipLow, this.clipLow);
      gl.uniform3fv(u.clipHigh, this.clipHigh);
      gl.bindVertexArray(this.meshBuffers.array);
      gl.drawElements(gl.TRIANGLES, this.meshBuffers.count, gl.UNSIGNED_INT, 0);
    } else if (this.mode !== 'surface' && this.volumeTexture) {
      const { program, u } = this.volumeProgram;
      const { min, max } = this.volumeSource.stats;
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, this.volumeTexture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.transferTexture);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.volume, 0);
      gl.uniform1i(u.transfer, 1);
      gl.uniform3fv(u.eye, eye);
      gl.uniform3fv(u.right, right);
      gl.uniform3fv(u.up, up);
      gl.uniform3fv(u.back, back);
      gl.uniform2fv(u.lens, lens);
      gl.uniformMatrix3fv(u.toLocal, false, toLocal);
      gl.uniform3fv(u.boxHalf, this.textureHalf);
      gl.uniform3fv(u.clipLow, this.clipLow.map((v, i) => Math.max(v, -this.textureHalf[i])));
      gl.uniform3fv(u.clipHigh, this.clipHigh.map((v, i) => Math.min(v, this.textureHalf[i])));
      gl.uniform3fv(u.texel, this.textureDims.map((n) => 1 / n));
      gl.uniform1f(u.stepMm, this.textureStep * (this.moving ? 1.6 : 0.6));
      gl.uniform1f(u.opacity, this.opacity);
      gl.uniform1i(u.mip, this.mip ? 1 : 0);
      gl.uniform1f(u.edge, (this.textureStep * (max - min)) / (this.volumeSource.stats.p995 - min || 1));
      gl.uniform3fv(u.cutSide, this.cutSide);
      gl.uniform1f(u.cutFloor, (this.cutFloor - min) / (max - min || 1));
      gl.uniform2fv(u.greyWindow, this.greyWindow.map((v) => (v - min) / (max - min || 1)));
      gl.bindVertexArray(this.emptyArray);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Orientation letters at the middle of each side of the scan box.
    const labels = [['R', 0, -1], ['L', 0, 1], ['A', 1, -1], ['P', 1, 1], ['I', 2, -1], ['S', 2, 1]].map(([text, axis, sign]) => {
      const p = [0, 1, 2].map((r) => dirs[axis][r] * sign * this.boxHalf[axis] * 1.04 - eye[r]);
      const depth = -dot(p, back);
      return { text, x: (dot(p, right) / (depth * lens[0]) + 1) / 2, y: (1 - dot(p, up) / (depth * lens[1])) / 2, behind: dot(dirs[axis], back) * sign < -0.3, facing: Math.abs(dot(dirs[axis], back)) > 0.92 };
    });
    this.onLabels(labels);
  }
}
