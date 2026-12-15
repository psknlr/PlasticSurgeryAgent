# Demo twin (synthetic)

A 3D twin that PlastiCraft's photo-to-twin pipeline (`plasticraft/twin`) reconstructed from the bench's synthetic phone capture: 36 handheld photographs and 3 hold-outs of a public reference head scan, rendered with a printed scale card and check strip. In demo mode the API seeds it into case SYN-01, so the twin viewer has something to show without the reconstruction toolchain installed.

**Source and licence.** The subject is **Infinite, 3D Head Scan** by Lee Perry-Smith (Infinite Realities), licensed under the [Creative Commons Attribution 3.0 Unported License](https://creativecommons.org/licenses/by/3.0/), via the three.js distribution (`../lee-perry-smith/`). This twin is a derivative of it under the same licence.

The changes:
- the scan was scaled to an adult face;
- it was rendered as 39 phone photographs with a simulated camera pipeline (`plasticraft/twin/bench`);
- it was reconstructed from those photographs alone.

This is not patient data.

**Files**

| File | What it is |
|---|---|
| `twin.glb` | The twin: glTF 2.0 in metres, 28,881 vertices on the canonical face topology. It carries per-vertex confidence, provenance and region, a delit albedo, and occlusion and roughness. |
| `twin.json` | The report (`plasticraft.twin/1`): grade, hold-out evidence, scale check, bench accuracy against the scan, timings. |
| `qa/holdout_*.jpg` | Evidence for each hold-out: photograph, twin, colour difference, parallax depth error. |
| `textures/observed.jpg` | The blended photographs, unlit, as the cameras saw them. |

**Making it again**

```bash
python -m plasticraft.twin.bench --out BENCH          # render the capture and its ground truth
```

```bash
python -m plasticraft.twin run BENCH/capture --out TWIN --truth BENCH/truth
```

You need the reconstruction toolchain from `deploy/requirements-twin.txt` and `python -m plasticraft.twin fetch-models`.
