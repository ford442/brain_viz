# Licences of the files in this directory

Every derived file here is listed with its sources, their terms and how to
rebuild it. **Do not add an anatomical file without settling its licence and
adding it here first.** `tests/test_anatomy_assets.js` fails on a file that is not
listed, or whose checksum differs from the one below.

These files are illustrative, not diagnostic.

## `mni152-cortex.glb`

The outer surface of an average brain (cerebrum, cerebellum and brainstem), with
sulcal depth and the parcel of the cortex under each vertex.

sha256 `de7c162f6fe58cb1788416128141fe2707eba2003457425e3d8b33dd3cbbbc48`

| Made from | Used for | Terms |
|---|---|---|
| ICBM 152 Nonlinear Asymmetrical template, version 2009c (Fonov, Evans, Botteron, Almli, McKinstry, Collins; [RRID:SCR_008796](https://scicrunch.org/resolver/RRID:SCR_008796)): grey-matter and white-matter probability at 1 mm | Surface, sulcal depth | MNI licence, below |
| Schaefer 2018 parcellation, 100 parcels in 7 networks (Schaefer et al., *Cerebral Cortex* 2018), at 1 mm in the space above | Region labels and names | MIT, below |

Both were taken from [TemplateFlow](https://www.templateflow.org/),
`https://templateflow.s3.amazonaws.com/tpl-MNI152NLin2009cAsym/`, where each file
name starts with `tpl-MNI152NLin2009cAsym_`:

| File | sha256 |
|---|---|
| `res-01_label-GM_probseg.nii.gz` | `662b18e83dddc554b19c621d9750af3454b54d4e103df03633eacced3884805a` |
| `res-01_label-WM_probseg.nii.gz` | `b2f80e29f5a1ef55325215d1716ef611f5b1a3cd97b4a49ef4e9564e9564e945` |
| `res-01_atlas-Schaefer2018_desc-100Parcels7Networks_dseg.nii.gz` | `6451253870267d695bce91b292feb60d4805eb3817fb1bd4f8dc626f901f3def` |
| `atlas-Schaefer2018_desc-100Parcels7Networks_dseg.tsv` | `ebec2446f6e6f14d0741eb9e22c516512ce957bb672c7a2c351771b71480c843` |

Rebuild it, from a directory `$SRC` that holds the four files without their common
prefix:

```bash
node scripts/build_anatomy_assets.mjs --out public/anatomy/mni152-cortex.glb --triangles 100000 \
  --volume $SRC/res-01_label-GM_probseg.nii.gz --volume $SRC/res-01_label-WM_probseg.nii.gz \
  --labels $SRC/res-01_atlas-Schaefer2018_desc-100Parcels7Networks_dseg.nii.gz \
  --names $SRC/atlas-Schaefer2018_desc-100Parcels7Networks_dseg.tsv \
  --source "MNI ICBM 152 2009c nonlinear asymmetric average brain; Schaefer 2018 parcels, 100 in 7 networks" \
  --license "See public/anatomy/LICENSES.md"
```

### MNI licence (`LicenseRef-HPND-MNI`)

> Copyright (C) 1993-2004 Louis Collins, McConnell Brain
> Imaging Centre, Montreal Neurological Institute, McGill University.
> Permission to use, copy, modify, and distribute this software and
> its documentation for any purpose and without fee is hereby granted,
> provided that the above copyright notice appear in all copies.  The
> authors and McGill University make no representations about the
> suitability of this software for any purpose.  It is provided "as
> is" without express or implied warranty.  The authors are not
> responsible for any data loss, equipment damage, property loss, or
> injury to subjects or patients resulting from the use or misuse of
> this software package.

### Schaefer 2018 parcellation (MIT)

> Copyright (c) 2016 Computational Brain Imaging Group (CBIG)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Considered, and not shipped

- **FreeSurfer's fsaverage surfaces and Desikan-Killiany labels.** Under the
  FreeSurfer Software License, which is not a standard open licence. What it means
  for a derived mesh was not settled, so nothing here is made from them. Import
  your own copy instead.
