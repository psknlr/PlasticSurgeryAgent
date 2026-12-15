# Offline viewer for an unscaled face preview

Run from the repository root with Python 3.10 or newer. The packer uses the standard library and the bundled three.js renderer. Choose a new destination outside the checkout and pass a GLB produced by `tools/photo_preview.py`.

```sh
python tools/offline_viewer/pack.py INPUT.glb OUTPUT.html
```

Open the resulting file locally in a browser with WebGL 2. The Chinese interface offers nine viewpoints. Drag or use the arrow keys to orbit. Scroll, pinch or use the plus and minus buttons to zoom. Home restores the frontal view. The four display modes show fused texture, simulated soft lighting, untextured geometry and texture provenance. Lighting direction is adjustable in the two shaded modes. The mask uses the nearest UV sample for each vertex. Teal indicates a photo sample and amber indicates missing or filled colour.

The model has no physical scale. Its depth is a template estimate. Colour coverage cannot establish geometric accuracy. The viewer provides no measurements, diagnosis or surgical outcome prediction. Left and right follow the model coordinate frame. Mirroring in source images may reverse the apparent sides.

The HTML contains identifiable geometry and textures. Keep it as private as the input. No source photographs, input paths or GLB scene notes are added. The browser performs all rendering locally. The file includes the three.js MIT license. The packer checks the vendored bundle digest, refuses a metric GLB and never overwrites an existing output. It requires a destination filesystem that supports hard links.

To verify a fresh package, open the file with network access disabled, cycle through the four modes and nine viewpoints, and confirm no external requests in the browser. Check that changing the light affects the shaded modes and leaves the texture mask unchanged.
