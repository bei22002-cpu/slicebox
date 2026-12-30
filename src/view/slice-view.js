// Copyright (c) 2026 John Beimfohr. All rights reserved.
// One 2D plane: draws a slice, crosshair, measurements, scale bar and orientation letters.
import { distanceMm, voxelIndex } from '../volume.js';
import { windowGrey } from '../window.js';

// h and v are the volume axes across and down the screen, d is the scroll axis.
// Radiology convention: patient left is on the right of the screen, head is up.
export const PLANES = {
  axial: { h: 0, v: 1, d: 2, flipV: false, sides: ['R', 'L', 'A', 'P'] },
  coronal: { h: 0, v: 2, d: 1, flipV: true, sides: ['R', 'L', 'S', 'I'] },
  sagittal: { h: 1, v: 2, d: 0, flipV: true, sides: ['A', 'P', 'S', 'I'] },
};
const GRAB = 18; // px, how close a press must be to pick up a measurement end

export class SliceView {
  constructor(canvas, name, app) {
    this.canvas = canvas;
    this.name = name;
    this.plane = PLANES[name];
    this.app = app;
    this.ctx = canvas.getContext('2d');
    this.image = document.createElement('canvas');
    this.zoom = 1;
    this.pan = [0, 0];
    this.pointers = new Map();
    this.bind();
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  reset() { this.zoom = 1; this.pan = [0, 0]; this.key = ''; }

  size() { return [this.canvas.clientWidth, this.canvas.clientHeight]; }

  /** Screen pixels per millimetre when the whole slice fits. */
  scale() {
    const { dims, spacing } = this.app.volume;
    const [w, h] = this.size();
    const { h: a, v: b } = this.plane;
    return Math.min((w - 12) / (dims[a] * spacing[a]), (h - 12) / (dims[b] * spacing[b])) * this.zoom;
  }

  toScreen(voxel) {
    const { dims, spacing } = this.app.volume;
    const { h, v, flipV } = this.plane;
    const [w, hh] = this.size();
    const s = this.scale();
    const x = (voxel[h] - (dims[h] - 1) / 2) * spacing[h] * s;
    const y = (voxel[v] - (dims[v] - 1) / 2) * spacing[v] * s * (flipV ? -1 : 1);
    return [w / 2 + this.pan[0] + x, hh / 2 + this.pan[1] + y];
  }

  toVoxel([x, y]) {
    const { dims, spacing } = this.app.volume;
    const { h, v, d, flipV } = this.plane;
    const [w, hh] = this.size();
    const s = this.scale();
    const out = [0, 0, 0];
    out[h] = (x - w / 2 - this.pan[0]) / (spacing[h] * s) + (dims[h] - 1) / 2;
    out[v] = ((y - hh / 2 - this.pan[1]) / (spacing[v] * s)) * (flipV ? -1 : 1) + (dims[v] - 1) / 2;
    out[d] = this.app.cursor[d];
    return out;
  }

  inside(p) {
    const { dims } = this.app.volume;
    return [this.plane.h, this.plane.v].every((a) => p[a] >= -0.5 && p[a] <= dims[a] - 0.5);
  }

  clamp(p) {
    return p.map((value, a) => Math.min(this.app.volume.dims[a] - 1, Math.max(0, value)));
  }

  renderSlice() {
    const { volume: vol, cursor, window: win } = this.app;
    const { h, v, d, flipV } = this.plane;
    const key = [vol.id, cursor[d], win.center, win.width].join();
    if (key === this.key) return;
    this.key = key;
    const W = vol.dims[h];
    const H = vol.dims[v];
    this.image.width = W;
    this.image.height = H;
    const ctx = this.image.getContext('2d');
    const pixels = ctx.createImageData(W, H);
    const out = new Uint32Array(pixels.data.buffer);
    const strides = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
    for (let y = 0; y < H; y++) {
      let p = cursor[d] * strides[d] + (flipV ? H - 1 - y : y) * strides[v];
      for (let x = 0; x < W; x++, p += strides[h]) {
        let grey = Math.round(windowGrey(vol.data[p], win.center, win.width));
        if (vol.inverted) grey = 255 - grey;
        out[y * W + x] = 0xff000000 | (grey * 0x010101);
      }
    }
    ctx.putImageData(pixels, 0, 0);
  }

  draw() {
    const { canvas, ctx } = this;
    const { volume: vol, cursor } = this.app;
    const [w, h] = this.size();
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (!vol) return;
    this.renderSlice();
    const { h: a, v: b, d, sides } = this.plane;
    const s = this.scale();
    const width = vol.dims[a] * vol.spacing[a] * s;
    const height = vol.dims[b] * vol.spacing[b] * s;
    ctx.imageSmoothingEnabled = vol.spacing[a] * s < 8;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.image, w / 2 + this.pan[0] - width / 2, h / 2 + this.pan[1] - height / 2, width, height);

    // Crosshair with a gap, so it does not cover what it points at.
    const [cx, cy] = this.toScreen(cursor);
    ctx.strokeStyle = 'rgba(120, 200, 255, .75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of [[0, cy, cx - 10, cy], [cx + 10, cy, w, cy], [cx, 0, cx, cy - 10], [cx, cy + 10, cx, h]]) {
      ctx.moveTo(Math.round(x0) + 0.5, Math.round(y0) + 0.5);
      ctx.lineTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
    }
    ctx.stroke();

    for (const m of this.app.measurements) {
      if (m.plane === this.name && m.slice === cursor[d]) this.drawMeasurement(m);
    }

    ctx.font = '600 15px "Barlow Semi Condensed", sans-serif';
    ctx.fillStyle = '#dcebf5';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 4;
    ctx.textAlign = 'center';
    for (const [text, x, y] of [[sides[0], 13, h / 2], [sides[1], w - 13, h / 2], [sides[2], w / 2, 13], [sides[3], w / 2, h - 13]]) {
      // Break the crosshair where it would run through a letter.
      ctx.fillStyle = '#000';
      if (Math.abs(cx - x) < 9 || Math.abs(cy - y) < 10) ctx.fillRect(x - 8, y - 10, 16, 20);
      ctx.fillStyle = '#dcebf5';
      ctx.fillText(text, x, y + 1);
    }

    // Scale bar
    const mm = [200, 100, 50, 20, 10, 5, 2, 1].find((n) => n * s < Math.min(140, w * 0.3)) || 1;
    ctx.strokeStyle = '#dcebf5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(10, h - 16); ctx.lineTo(10, h - 10); ctx.lineTo(10 + mm * s, h - 10); ctx.lineTo(10 + mm * s, h - 16);
    ctx.stroke();
    ctx.font = '400 13px "Barlow Semi Condensed", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(mm >= 10 ? `${mm / 10} cm` : `${mm} mm`, 14, h - 23);
    ctx.shadowBlur = 0;
  }

  drawMeasurement(m) {
    const { ctx } = this;
    const [a, b] = [this.toScreen(m.a), this.toScreen(m.b)];
    ctx.save();
    ctx.strokeStyle = '#ffd84d';
    ctx.fillStyle = '#ffd84d';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 3;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
    const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [ux, uy] = [(-(b[1] - a[1]) / n) * 6, ((b[0] - a[0]) / n) * 6];
    ctx.beginPath();
    for (const [x, y] of [a, b]) { ctx.moveTo(x - ux, y - uy); ctx.lineTo(x + ux, y + uy); }
    ctx.stroke();
    ctx.font = '600 16px "Barlow Semi Condensed", sans-serif';
    const text = `${distanceMm(this.app.volume, m.a, m.b).toFixed(1)} mm`;
    const [w, h] = this.size();
    const right = b[0] >= a[0] ? b : a;
    const tw = ctx.measureText(text).width;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, Math.max(4, Math.min(w - tw - 6, right[0] + 10)), Math.max(12, Math.min(h - 12, right[1])));
    ctx.restore();
  }

  valueAt(voxel) {
    const vol = this.app.volume;
    return vol.data[voxelIndex(vol, ...voxel.map(Math.round))];
  }

  zoomAt([x, y], factor) {
    const next = Math.min(20, Math.max(0.5, this.zoom * factor));
    const f = next / this.zoom;
    const [w, h] = this.size();
    this.pan = [x - w / 2 - (x - w / 2 - this.pan[0]) * f, y - h / 2 - (y - h / 2 - this.pan[1]) * f];
    this.zoom = next;
    this.draw();
  }

  bind() {
    const { canvas, app } = this;
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let drag = null;

    canvas.addEventListener('pointerdown', (e) => {
      if (!app.volume) return;
      canvas.setPointerCapture(e.pointerId);
      const p = at(e);
      this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 2) {
        // A second finger always means zoom and pan, whatever the tool.
        if (drag?.measurement && drag.isNew) app.removeMeasurement(drag.measurement);
        const [a, b] = [...this.pointers.values()];
        drag = { kind: 'pinch', distance: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
        return;
      }
      const tool = e.button === 1 || e.button === 2 ? (e.button === 2 ? 'window' : 'pan') : app.tool;
      if (tool === 'measure') {
        const hit = this.hitMeasurement(p);
        if (hit) { drag = { kind: 'end', ...hit }; return; }
        const v = this.toVoxel(p);
        if (!this.inside(v)) return;
        const start = this.clamp(v);
        const m = { plane: this.name, slice: app.cursor[this.plane.d], a: start, b: [...start] };
        app.addMeasurement(m);
        drag = { kind: 'end', measurement: m, end: 'b', isNew: true, from: p };
      } else if (tool === 'window') drag = { kind: 'window', from: p, start: { ...app.window } };
      else if (tool === 'pan') drag = { kind: 'pan', from: p, start: [...this.pan] };
      else { drag = { kind: 'cross' }; this.placeCrosshair(p); }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!app.volume) return;
      const p = at(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
      if (e.pointerType === 'mouse') {
        const v = this.toVoxel(p);
        app.hover(this.inside(v) ? { view: this.name, voxel: this.clamp(v) } : null);
      }
      if (!drag) return;
      if (drag.kind === 'pinch' && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        this.pan = [this.pan[0] + mid[0] - drag.mid[0], this.pan[1] + mid[1] - drag.mid[1]];
        this.zoomAt(mid, distance / (drag.distance || 1));
        drag = { kind: 'pinch', distance, mid };
      } else if (drag.kind === 'end') {
        drag.measurement[drag.end] = this.clamp(this.toVoxel(p));
        app.measurementsChanged();
      } else if (drag.kind === 'window') {
        // Right widens, down darkens, scaled to the data so CT and MR both feel right.
        const step = Math.max(0.05, drag.start.width / 300);
        app.setWindow(drag.start.center + (p[1] - drag.from[1]) * step, Math.max(1, drag.start.width + (p[0] - drag.from[0]) * step * 1.5));
      } else if (drag.kind === 'pan') {
        this.pan = [drag.start[0] + p[0] - drag.from[0], drag.start[1] + p[1] - drag.from[1]];
        this.draw();
      } else if (drag.kind === 'cross') this.placeCrosshair(p);
    });

    const release = (e) => {
      this.pointers.delete(e.pointerId);
      if (drag?.isNew && drag.measurement) {
        const [a, b] = [this.toScreen(drag.measurement.a), this.toScreen(drag.measurement.b)];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 4) {
          app.removeMeasurement(drag.measurement);
          app.say('Drag from one point to the other to measure.');
        }
      }
      drag = null;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('pointerleave', () => app.hover(null));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('dblclick', () => { if (app.volume) { this.reset(); this.draw(); } });

    let wheel = 0;
    canvas.addEventListener('wheel', (e) => {
      if (!app.volume) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { this.zoomAt(at(e), Math.exp(-e.deltaY * 0.004)); return; }
      wheel += e.deltaMode ? e.deltaY * 40 : e.deltaY;
      const steps = Math.trunc(wheel / 40);
      if (steps) { wheel -= steps * 40; app.moveSlice(this.name, Math.sign(steps) * Math.min(10, Math.abs(steps))); }
    }, { passive: false });

    canvas.addEventListener('keydown', (e) => {
      const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (steps && app.volume) { e.preventDefault(); app.moveSlice(this.name, steps); }
      else if ((e.key === '+' || e.key === '=') && app.volume) this.zoomAt(this.size().map((v) => v / 2), 1.25);
      else if (e.key === '-' && app.volume) this.zoomAt(this.size().map((v) => v / 2), 0.8);
    });
  }

  placeCrosshair(p) {
    const v = this.clamp(this.toVoxel(p)).map(Math.round);
    this.app.setCursor(v);
  }

  hitMeasurement(p) {
    for (const m of [...this.app.measurements].reverse()) {
      if (m.plane !== this.name || m.slice !== this.app.cursor[this.plane.d]) continue;
      for (const end of ['b', 'a']) {
        const q = this.toScreen(m[end]);
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) < GRAB) return { measurement: m, end };
      }
    }
    return null;
  }
}
