// Copyright (c) 2026 John Beimfohr. All rights reserved.
// Window/level: maps values to grey, using the LINEAR function from DICOM PS3.3 C.11.2.1.2.1.

export function windowGrey(value, center, width) {
  if (width <= 1) return value <= center - 0.5 ? 0 : 255;
  const t = (value - (center - 0.5)) / (width - 1) + 0.5;
  return t <= 0 ? 0 : t >= 1 ? 255 : t * 255;
}

export function windowPresets(vol) {
  const { min, max, p2, p995 } = vol.stats;
  const range = (lo, hi) => ({ center: Math.round((lo + hi) / 2), width: Math.max(1, Math.round(hi - lo)) });
  const list = [];
  if (vol.unit === 'HU') {
    list.push(
      { name: 'Bone', center: 500, width: 2000 },
      { name: 'Soft tissue', center: 40, width: 400 },
      { name: 'Brain', center: 40, width: 80 },
      { name: 'Lung', center: -600, width: 1500 },
    );
  } else {
    list.push({ name: 'Auto', ...range(p2, p995) });
  }
  const file = vol.fileWindow;
  if (file && !list.some((p) => p.center === file.center && p.width === file.width)) list.push({ name: 'From file', ...file });
  list.push({ name: 'Full range', ...range(min, max) });
  return list;
}
