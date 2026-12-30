"""Creates small DICOM files with pydicom and GDCM (independent of this project's code)
plus the values those libraries read back. Usage: python3 tools/make_fixtures.py"""
import json, os, copy
import numpy as np, pydicom, gdcm
from pydicom.dataset import Dataset, FileMetaDataset, FileDataset
from pydicom.sequence import Sequence
from pydicom.uid import *

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tests", "fixtures")
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)
ROWS, COLS = 20, 28
expected = {}

def base(px, ts=ExplicitVRLittleEndian, n=1, series="1.2.3.4", signed=False, stored=12):
    m = FileMetaDataset(); m.TransferSyntaxUID = ts
    m.MediaStorageSOPClassUID = CTImageStorage; m.MediaStorageSOPInstanceUID = f"{series}.{n}"
    m.ImplementationClassUID = "1.2.3"
    d = FileDataset(None, {}, file_meta=m, preamble=b"\0" * 128, is_implicit_VR=ts == ImplicitVRLittleEndian, is_little_endian=ts != ExplicitVRBigEndian)
    d.SOPClassUID = CTImageStorage; d.SOPInstanceUID = f"{series}.{n}"; d.SeriesInstanceUID = series
    d.Modality = "CT"; d.SeriesDescription = "Fixture"; d.InstanceNumber = n
    d.ImagePositionPatient = [-10, -20, 30 + 2.5 * n]; d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    d.PixelSpacing = [0.9, 0.7]; d.Rows, d.Columns = px.shape; d.SamplesPerPixel = 1
    d.PhotometricInterpretation = "MONOCHROME2"; d.BitsAllocated = px.dtype.itemsize * 8
    d.BitsStored = min(stored, d.BitsAllocated); d.HighBit = d.BitsStored - 1; d.PixelRepresentation = int(signed)
    d.RescaleSlope = "1"; d.RescaleIntercept = "-1024"
    d.PixelData = px.tobytes()
    return d

def smooth(k=0, top=4095):
    y, x = np.mgrid[:ROWS, :COLS]
    a = top * (0.5 + 0.4 * np.sin(x / 5 + k) * np.cos(y / 4)) + rng.normal(0, top / 60, (ROWS, COLS))
    return np.clip(a, 0, top).astype(np.uint16)

def save(d, name, **kw):
    path = os.path.join(OUT, name)
    d.save_as(path, enforce_file_format=True, **kw)
    return path

def record(name, d=None):
    d = d or pydicom.dcmread(os.path.join(OUT, name))
    a = d.pixel_array.astype(np.float64) * float(d.get("RescaleSlope", 1)) + float(d.get("RescaleIntercept", 0))
    expected[name] = a.ravel().tolist()

def with_icon(d):
    icon = Dataset(); icon.Rows = icon.Columns = 2; icon.BitsAllocated = 8; icon.PixelData = b"\1\2\3\4"
    d.IconImageSequence = Sequence([icon]); d["IconImageSequence"].is_undefined_length = True
    return d

px = smooth()
save(with_icon(base(px)), "explicit-le.dcm"); record("explicit-le.dcm")
save(with_icon(base(px, ImplicitVRLittleEndian)), "implicit-le.dcm"); record("implicit-le.dcm")
d = base(px, ExplicitVRBigEndian); d.PixelData = px.astype(">u2").tobytes()
save(d, "explicit-be.dcm"); record("explicit-be.dcm")
save(base(px, DeflatedExplicitVRLittleEndian), "deflated.dcm"); record("deflated.dcm")
d = base(px); d.compress(RLELossless); save(d, "rle.dcm"); record("rle.dcm")
s16 = (rng.normal(0, 3000, (ROWS, COLS))).astype(np.int16)
d = base(s16.view(np.uint16), signed=True, stored=16); d.RescaleIntercept = "0"; d.RescaleSlope = "0.25"
save(d, "signed16.dcm"); record("signed16.dcm")
s12 = np.clip(rng.normal(0, 700, (ROWS, COLS)), -2048, 2047).astype(np.int16)
d = base((s12.view(np.uint16) & 0x0FFF) | 0xA000, signed=True); d.RescaleIntercept = "0"  # junk in the unused top bits
save(d, "signed12-overlay-bits.dcm"); expected["signed12-overlay-bits.dcm"] = s12.astype(float).ravel().tolist()
u8 = (px >> 4).astype(np.uint8); d = base(u8); d.RescaleIntercept = "0"
save(d, "uint8.dcm"); record("uint8.dcm")
d = base(u8); d.RescaleIntercept = "0"; d.compress(RLELossless); save(d, "uint8-rle.dcm"); record("uint8-rle.dcm")

def transcode(src, name, ts):
    r = gdcm.ImageReader(); r.SetFileName(src); assert r.Read()
    c = gdcm.ImageChangeTransferSyntax(); c.SetTransferSyntax(gdcm.TransferSyntax(ts)); c.SetInput(r.GetImage()); assert c.Change()
    w = gdcm.ImageWriter(); w.SetFile(r.GetFile()); w.SetImage(c.GetOutput()); w.SetFileName(os.path.join(OUT, name)); assert w.Write()

src = os.path.join(OUT, "explicit-le.dcm")
for name, ts in [("jpeg-lossless-57.dcm", gdcm.TransferSyntax.JPEGLosslessProcess14), ("jpeg-lossless-70.dcm", gdcm.TransferSyntax.JPEGLosslessProcess14_1),
                 ("unsupported-j2k.dcm", gdcm.TransferSyntax.JPEG2000Lossless), ("unsupported-jpegls.dcm", gdcm.TransferSyntax.JPEGLSLossless)]:
    transcode(src, name, ts)
    if not name.startswith("unsupported"): record(name)
transcode(os.path.join(OUT, "signed16.dcm"), "jpeg-lossless-signed16.dcm", gdcm.TransferSyntax.JPEGLosslessProcess14_1); record("jpeg-lossless-signed16.dcm")

# Files that must be refused with a clear reason
d = base(px); d.SamplesPerPixel = 3; d.PhotometricInterpretation = "RGB"; d.BitsAllocated = d.BitsStored = 8; d.HighBit = 7; d.PixelData = bytes(ROWS * COLS * 3); save(d, "bad-rgb.dcm")
d = base(px); del d.ImagePositionPatient; save(d, "bad-no-position.dcm")
d = base(px); del d.PixelSpacing; save(d, "bad-no-spacing.dcm")
d = base(px); del d.PixelData; d.Modality = "SR"; save(d, "bad-no-pixels.dcm")
raw = open(src, "rb").read(); open(os.path.join(OUT, "bad-truncated.dcm"), "wb").write(raw[:-300])
open(os.path.join(OUT, "bad-not-dicom.txt"), "w").write("Just some text. " * 40)
rle = open(os.path.join(OUT, "rle.dcm"), "rb").read()

# No preamble (old style)
d = pydicom.dcmread(src); buf = pydicom.filebase.DicomBytesIO(); buf.is_little_endian = True; buf.is_implicit_VR = True
bare = Dataset(); [bare.add(e) for e in d if e.keyword != "IconImageSequence"]
pydicom.filewriter.write_dataset(buf, bare); open(os.path.join(OUT, "no-preamble.dcm"), "wb").write(buf.getvalue()); expected["no-preamble.dcm"] = expected["explicit-le.dcm"]

# Enhanced multi-frame CT: geometry in functional groups, frames stored out of order
frames = np.stack([smooth(k) for k in range(5)]); order = [3, 0, 4, 1, 2]
d = base(frames[0], series="1.2.3.99"); d.SOPClassUID = d.file_meta.MediaStorageSOPClassUID = EnhancedCTImageStorage
for k in ("ImagePositionPatient", "ImageOrientationPatient", "PixelSpacing", "RescaleSlope", "RescaleIntercept"): delattr(d, k)
d.NumberOfFrames = 5
sh = Dataset(); pm = Dataset(); pm.PixelSpacing = [0.9, 0.7]; po = Dataset(); po.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
sh.PixelMeasuresSequence = Sequence([pm]); sh.PlaneOrientationSequence = Sequence([po]); d.SharedFunctionalGroupsSequence = Sequence([sh])
per = []
for k in order:
    g = Dataset(); pp = Dataset(); pp.ImagePositionPatient = [-10, -20, 2.5 * k]; g.PlanePositionSequence = Sequence([pp])
    pt = Dataset(); pt.RescaleSlope = "1"; pt.RescaleIntercept = str(-1000 - k); pt.RescaleType = "HU"; g.PixelValueTransformationSequence = Sequence([pt]); per.append(g)
d.PerFrameFunctionalGroupsSequence = Sequence(per); d.PixelData = np.stack([frames[k] for k in order]).tobytes()
save(d, "enhanced-ct.dcm")
d.compress(RLELossless); save(d, "enhanced-ct-rle.dcm")
expected["enhanced-ct"] = np.stack([frames[k].astype(float) - 1000 - k for k in range(5)]).ravel().tolist()
json.dump(expected, open(os.path.join(OUT, "expected.json"), "w"))
print(len(os.listdir(OUT)), "files")

# Other JPEG Lossless predictors, encoded by DCMTK (needs dcmcjpeg on the PATH)
import shutil, subprocess
if shutil.which("dcmcjpeg"):
    for sv in range(2, 8):
        name = f"jpeg-lossless-dcmtk-predictor{sv}.dcm"
        subprocess.run(["dcmcjpeg", "+el", "+sv", str(sv), src, os.path.join(OUT, name)], check=True)
        d = pydicom.dcmread(os.path.join(OUT, name)); assert d.file_meta.TransferSyntaxUID == JPEGLossless
        a = pydicom.dcmread(src).pixel_array
        assert (d.pixel_array == a).all(); expected[name] = expected["explicit-le.dcm"]
json.dump(expected, open(os.path.join(OUT, "expected.json"), "w"))
print(len(os.listdir(OUT)), "files")
