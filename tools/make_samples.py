"""Builds samples/*.zip from local clones of the two public source repositories.

The DICOM files inside the zips are byte-for-byte copies of the originals.
Usage: python3 tools/make_samples.py <dcm_qa_ct clone> <example-dicom-structural clone>
"""
import hashlib, json, os, sys, zipfile
import numpy as np, pydicom

ct_repo, mr_repo = sys.argv[1:3]
here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def build(name, folder, keep, rename):
    files = []
    for f in sorted(os.listdir(folder)):
        try:
            d = pydicom.dcmread(os.path.join(folder, f))
        except Exception:
            continue
        if d.get("SOPClassUID") and "PixelData" in d:
            files.append((f, d))
    n = np.cross(*np.array(files[0][1].ImageOrientationPatient, float).reshape(2, 3))
    pos = lambda d: float(n @ np.array(d.ImagePositionPatient, float))
    files.sort(key=lambda t: pos(t[1]))
    files = keep(files)
    out = os.path.join(here, "samples", name + ".zip")
    ref = []
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f, d in sorted(files, key=lambda t: t[0]):
            info = zipfile.ZipInfo(rename(f), (2026, 12, 29, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, open(os.path.join(folder, f), "rb").read(), compresslevel=9)
    # Independent reference values (from pydicom, not from this project's code).
    h = hashlib.sha256()
    lo, hi, total = 1e9, -1e9, 0
    for _, d in files:
        a = (d.pixel_array.astype(np.int32) * int(d.get("RescaleSlope", 1)) + int(d.get("RescaleIntercept", 0))).astype("<i2")
        h.update(a.tobytes()); lo = min(lo, int(a.min())); hi = max(hi, int(a.max())); total += int(a.sum())
    d0, d1 = files[0][1], files[-1][1]
    ref = dict(slices=len(files), rows=int(d0.Rows), cols=int(d0.Columns), min=lo, max=hi, sum=total,
               sha256_int16le=h.hexdigest(),
               pixelSpacing=[float(v) for v in d0.PixelSpacing],
               firstPosition=[float(v) for v in d0.ImagePositionPatient],
               lastPosition=[float(v) for v in d1.ImagePositionPatient],
               orientation=[float(v) for v in d0.ImageOrientationPatient])
    json.dump(ref, open(os.path.join(here, "tests", "reference", name + ".json"), "w"), indent=1)
    print(name, len(files), "slices", round(os.path.getsize(out) / 1e6, 1), "MB")

os.makedirs(os.path.join(here, "tests", "reference"), exist_ok=True)
build("ct-plastic-skull", os.path.join(ct_repo, "In/Philips/S21570/S2020"), lambda fs: fs, lambda f: f + ".dcm")
build("mr-head-defaced", os.path.join(mr_repo, "dicoms"), lambda fs: fs, lambda f: f)

# The CT ZIP is over GitHub's web upload limit, so it is stored in two parts.
big = os.path.join(here, "samples", "ct-plastic-skull.zip")
data = open(big, "rb").read()
for i, start in enumerate(range(0, len(data), 16_000_000), 1):
    open(f"{big}.part{i}", "wb").write(data[start:start + 16_000_000])
os.remove(big)
