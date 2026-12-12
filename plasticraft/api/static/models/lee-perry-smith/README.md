# Reference head scan

**Infinite, 3D Head Scan** by Lee Perry-Smith (Infinite Realities). It is licensed under the
[Creative Commons Attribution 3.0 Unported License](https://creativecommons.org/licenses/by/3.0/), and the
original notice is in `LICENSE.txt`. It is based on a work at www.triplegangers.com, and the copy here is the
three.js distribution at release r187 (`examples/models/gltf/LeePerrySmith/`).

**Files**

| File | What it is |
|---|---|
| `LeePerrySmith.glb` | The mesh: 9,279 vertices (8,844 once its UV seams are welded) and 17,684 triangles. |
| `Map-COL.jpg` | Colour (1024 × 1024). |
| `Map-SPEC.jpg` | Specular (1024 × 1024). |
| `Infinite-Level_02_Tangent_SmoothUV.jpg` | Tangent-space normal map (1024 × 1024). |

`tools/vendor_3d.sh` fetches the files again and checks their SHA-256 sums.

**Changes made in PlastiCraft**

The files themselves are unchanged. In the browser, the reference-head studio (`js/head.js`, `js/head_math.js`):

- welds the seams for analysis;
- remaps the specular map to roughness and specular level;
- adds procedural fine detail, skin scattering and lighting;
- applies illustrative, reversible nose edits.

**Use**

The scan is for display only. It is not patient data and has no clinical scale: millimetres shown in the studio
use an approximate scale derived from head height.
