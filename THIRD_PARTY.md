# Third-party material

The code is copyright 2026 John Beimfohr, all rights reserved (see the README). These parts have their own terms.

| Part | Source | License | Changes |
| --- | --- | --- | --- |
| `samples/ct-plastic-skull.zip.part1`, `.part2` | [neurolabusc/dcm_qa_ct](https://github.com/neurolabusc/dcm_qa_ct), folder `In/Philips/S21570/S2020`, commit `e8b61b7`. © 2019 Chris Rorden. Scan courtesy of Paul Morgan, Nottingham. | BSD 2-Clause, `licenses/dcm_qa_ct-BSD-2-Clause.txt` | Files are byte-for-byte copies, renamed with `.dcm`, zipped, and the ZIP split in two |
| `samples/mr-head-defaced.zip` | [datalad/example-dicom-structural](https://github.com/datalad/example-dicom-structural), commit `f077bcc`. Hanke et al., *Scientific Data* 1:140003 (2014) | PDDL public domain dedication, `licenses/example-dicom-structural-PDDL.txt` | Files are byte-for-byte copies, zipped |
| `assets/barlow-*.woff2` | [Barlow](https://github.com/jpt/barlow) via Fontsource. © 2017 The Barlow Project Authors | SIL Open Font License 1.1, `licenses/Barlow-OFL.txt` | None |

**About the CT.** It is a real scan from a Philips Ingenuity CT, but the object is a plastic teaching skull with test inserts. The header says so (patient name `HEAD`, ID `PLASTIC`). No patient is involved, and the HU values are those of plastic. The BSD license covers the whole source repository, which has no separate license for the scan data.

**About the MRI.** It is a scan of a real research volunteer. The publishers removed the face, replaced the identifying header fields and released it for reuse. Details are in `licenses/example-dicom-structural-README.md`. The name, birth date and similar fields in the files are made-up replacements. The publishers converted the data from NIfTI back to DICOM, so these are not the scanner's original files.

**Test fixtures** in `tests/fixtures` are small synthetic images made by `tools/make_fixtures.py`. The thumbnails and screenshots were made with this app from the scans above.

No runtime libraries are used. `playwright-core` (Apache 2.0) is needed only for the browser tests and is not included.
