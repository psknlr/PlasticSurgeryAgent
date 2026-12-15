# Offline preview from ordinary photographs

Use this local research tool for a textured **face surface** when there is no scale card. All geometry is inferred. The model stops at the edge of the facial template. It excludes hair, ears, the back of the head and internal anatomy. It cannot support physical measurements, surgical planning, outcome forecasts or diagnosis.

## Prepare a capture

- Use 5–9 distinct views of one consenting adult in a single sitting. The tool accepts 3–12 JPEG or PNG files with the same orientation and dimensions, each at most 32 MiB and at least 640 pixels on its shorter edge. Use one lens and zoom setting.
- Include a straight-on view and both obliques. Aim for approximately 25–45° either side. Keep the head still with a relaxed expression. Move the camera, use diffuse light and keep the eyes, nose and mouth in focus. Avoid filters, digital retouching, mirrored selfies and cropped screenshots.
- The operator must verify the same person appears throughout. Face detection checks the number of faces in each image and cannot verify identity. The output can identify someone even without metadata. Keep both source and output private. This tool does not upload files or delete a local export.

## Run

From the repository root using the same CPython 3.12 worker setup as the main project, install the pinned dependencies and obtain the verified landmark model once. The model download uses the network. Reconstruction runs locally without network access.

```bash
python -m pip install --require-hashes -r deploy/requirements-twin.txt
python -m plasticraft.twin fetch-models
python tools/photo_preview.py --authorized --out preview.glb front.jpg left25.jpg left40.jpg right25.jpg right40.jpg
```

Use `--authorized` only when you have permission for both processing the photographs and retaining the preview. Select a fresh filename on a private local filesystem supporting hard links. The default atlas is 1024 × 1024. Add `--size 768` to reduce memory demand. Import the output in Blender with **File → Import → glTF 2.0**. View in material preview, then inspect the geometry in solid mode. Compare both sides to the original photographs.

## What the file represents

The worker uses anonymous in-memory view keys, rechecks exposure and sharpness, and compares downsampled luminance to flag likely duplicate views. It detects face landmarks, estimates poses using PnP with RANSAC and refines the inliers. It assumes a centered pinhole camera with focal length 1.25 × the longer image side. This is a prior. Large perspective changes, extreme angles or lens distortion may produce convincing but wrong depth.

The pose check requires a view within 12° of frontal and a view at least 15° to either side. The fit requires 60 or more landmarks supported in at least three views. These are engineering checks. Template visibility and robust triangulation constrain a smooth deformation of the canonical face. UV baking combines visible samples with exposure adjustment. Colour gaps are filled, and the material uses estimated occlusion and regional roughness priors. The custom `_OBSERVED` attribute describes image colour coverage only.

The exported GLB centers the mesh and normalizes its largest extent to 1. A viewer may attach a default physical unit to this value. It has no physical interpretation. The file carries `extras.metric=false`, no physical dimensions, no clinical grade, no source filenames and no original camera metadata. It is independent of the calibrated reconstruction workflow. For physical-scale research, collect a new calibrated set using the [full protocol](photo_to_twin.md).

## Synthetic smoke test

From a generated benchmark capture, the following uses only eight image files. The rendered cards are incidental scene pixels. The tool does not read a manifest, card dimensions or ground truth.

```bash
python tools/photo_preview.py --authorized --out preview.glb bench/capture/f0{14..21}.jpg
```

In a handheld synthetic run the output contained 28,881 vertices, 57,472 triangles and two embedded 1024 × 1024 images. This checks delivery, not accuracy in human subjects. Source for this test only is *Infinite, 3D Head Scan* by Lee Perry-Smith, Infinite Realities, distributed through three.js under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The scan was rendered into test images and fitted to a new normalized face template. Keep this attribution with any distributed test derivative.

## Self-contained viewer

Run `python tools/offline_viewer/pack.py preview.glb review.html` from the repository root to create a [portable HTML viewer](../tools/offline_viewer/README.md). The HTML contains a recognizable surface and the appearance texture. Protect it just like the GLB. Its colour-source overlay cannot establish depth accuracy.
