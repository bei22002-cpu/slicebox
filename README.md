# Slicebox

A CT and MR viewer with 3D reconstruction that runs entirely in the browser. Plain JavaScript and WebGL 2, with no libraries, no build step and no server code.

Built with AI assistance (Claude).

**This is a student portfolio and learning project. It is not a medical device and must not be used for diagnosis.**

![Four views of a plastic skull CT](screenshots/02-ct-surface.png)

| MRI, cut along the sagittal slice | Skull with the top cut away | On a phone |
| --- | --- | --- |
| ![MRI](screenshots/06-mri.png) | ![Cutaway](screenshots/05-ct-cutaway.png) | ![Phone](screenshots/11-phone-ct-3d.png) |

## What it does

- Opens a folder, loose files or a ZIP of DICOM files. They are read in the page and never uploaded. A content security policy limits connections to the site itself.
- Shows linked axial, coronal and sagittal views with window and level presets, a crosshair, zoom, and a readout of value (HU for CT), patient position and voxel.
- Measures distances in millimetres.
- Builds a surface with marching cubes at any threshold, reports its volume and area, and exports it as STL in millimetres.
- Renders the volume directly by ray marching, with a cut plane and maximum intensity projection.
- Explains which files it could not read, and why.

There is no AI, segmentation or detection. "Keep only the largest connected piece" is a connectivity filter on the surface.

## Run it

```sh
node tools/serve.js        # then open http://localhost:8080
```

Any static server works. Opening `index.html` directly from disk does not, because browsers block JavaScript modules on `file://`.

**GitHub Pages:** push this folder to a repository, then choose Settings, Pages, Deploy from a branch, `main`, `/ (root)`. All paths are relative, so it works under `/repository-name/`. The CT sample is stored in two parts (`samples/*.part1`, `.part2`) to stay under GitHub's upload limit; the app joins them.

It needs a browser with WebGL 2 for 3D and `DecompressionStream` for ZIP files (from around Chrome 103, Safari 16.4 and Firefox 113).

## Bundled scans

| Button | What it is | Source and license |
| --- | --- | --- |
| Plastic skull, real CT | 140 slices, 0.45 × 0.45 × 1 mm. A teaching skull on a hospital scanner. No patient. | [dcm_qa_ct](https://github.com/neurolabusc/dcm_qa_ct), © 2019 Chris Rorden, scan courtesy of Paul Morgan. BSD 2-Clause |
| Human head, real MRI | 384 slices, 0.70 × 0.67 × 0.67 mm. De-identified and de-faced volunteer. | [example-dicom-structural](https://github.com/datalad/example-dicom-structural), Hanke et al. 2014. PDDL |
| Synthetic test object | Generated in the browser. Not a scan. | This project |

More detail is in [THIRD_PARTY.md](THIRD_PARTY.md).

## File support

| Can open | Cannot open |
| --- | --- |
| Implicit VR Little Endian | JPEG Baseline and Extended (lossy) |
| Explicit VR Little Endian | JPEG-LS |
| Explicit VR Big Endian | JPEG 2000 |
| Deflated Explicit VR Little Endian | High-Throughput JPEG 2000 |
| RLE Lossless | Anything else |
| JPEG Lossless (Process 14, including SV1) | |

Images must be 8 or 16-bit grayscale with position, orientation and pixel spacing. Classic and Enhanced multi-frame files both work. Color images, single images and files without geometry are refused with a reason.

## How it works

1. **Parse** (`src/dicom/`). Read the file meta, elements and nested sequences, then decode pixels and apply rescale slope and intercept per slice.
2. **Place** (`src/volume.js`). Project each slice's position onto the slice normal and sort by that. File names and instance numbers are ignored. Uneven gaps are interpolated and reported. Tilted-gantry CT is sheared back onto a straight grid. Axes are then ordered left, posterior, superior.
3. **Surface** (`src/mesh.js`). Marching cubes with a case table generated in code. Ambiguous cube faces always follow the same rule, so neighbouring cubes agree and the surface has no cracks.
4. **Volume** (`src/view/scene3d.js`). A fragment shader steps through a 3D texture and blends front to back.

## Tests

```sh
npm test                # needs only Node 20 or newer
npm install && npm run test:browser   # needs Chrome or Chromium
```

- **Parsing:** pixel values match those from pydicom for every supported transfer syntax, on files written by pydicom, GDCM and DCMTK. Both bundled scans match pydicom across the entire volume (SHA-256).
- **Geometry:** slice order, sagittal acquisition, gantry tilt, missing slices, multi-phase series.
- **Measurement:** the synthetic object has three true 60 mm distances, one per plane, on unequal voxel spacing (0.8 × 1.0 × 1.5 mm).
- **Mesh:** a 20 mm radius sphere is within 0.5% of the exact volume and area. Surfaces from random noise are closed.
- **Damaged files:** 900 corrupted or shortened files either decode or give a readable error.
- **Browser:** real mouse and touch input on desktop and phone-size screens, STL export, folder drop, error messages, no outside requests.

Results from the last run on 29 December 2026, in headless Chromium with software rendering:

| Check | True | Measured |
| --- | --- | --- |
| Ruler drawn with the mouse, each of three planes | 60 mm | 60.0 mm |
| Sphere volume, exported STL | 33,510 mm³ | 33,420 mm³ (-0.27%) |

`tools/make_fixtures.py` and `tools/make_samples.py` rebuild the fixtures and sample ZIPs.

## Known limits

- A ruler is only as exact as where you put its ends. Expect an error of about one pixel.
- Walls thinner than a voxel can show holes in the surface, as at the temples of the plastic skull. A lower threshold or full detail closes most of them.
- For scans rotated from the body axes, the views follow the scan grid and the app says so.
- MR values have no standard unit, so MR thresholds differ from scan to scan.
- Everything is held in memory. A series needing more than 1.2 GB is refused, and phones may stop earlier.
- Large scans are shown at reduced resolution in volume mode, and the app says when.
- Not tested in Firefox or Safari, on a physical phone, or on JPEG Lossless files with restart markers.

## Copyright

Copyright (c) 2026 John Beimfohr. All rights reserved.

The code may not be copied, modified or reused without written permission. The bundled scans and the font are third-party material and keep their own licenses (see [THIRD_PARTY.md](THIRD_PARTY.md)).
