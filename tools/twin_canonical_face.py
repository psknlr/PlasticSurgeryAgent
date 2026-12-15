"""Extract MediaPipe's canonical face mesh from a Face Landmarker bundle into plasticraft/twin/data.

    python tools/twin_canonical_face.py face_landmarker.task

The bundle (Apache-2.0) carries the canonical face model the landmark model is defined on: 468 vertices with
positions (centimetres) and texture coordinates, the triangles, and the landmark weights MediaPipe uses for head
pose. The twin uses it as its template, so vertex i of every twin is landmark i of the model. Standard library only.
"""
import hashlib
import json
import struct
import sys
import zipfile
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "plasticraft" / "twin" / "data" / "canonical_face.json"
ENTRY = "geometry_pipeline_metadata_landmarks.binarypb"


def varint(b, i):
    shift = v = 0
    while True:
        c = b[i]
        i += 1
        v |= (c & 0x7F) << shift
        if not c & 0x80:
            return v, i
        shift += 7


def fields(b):
    i, out = 0, []
    while i < len(b):
        key, i = varint(b, i)
        f, wt = key >> 3, key & 7
        if wt == 0:
            v, i = varint(b, i)
        elif wt == 2:
            n, i = varint(b, i)
            v, i = b[i:i + n], i + n
        elif wt == 5:
            v, i = b[i:i + 4], i + 4
        elif wt == 1:
            v, i = b[i:i + 8], i + 8
        else:
            raise ValueError(f"unsupported wire type {wt}")
        out.append((f, wt, v))
    return out


def parse(data: bytes) -> dict:
    top = fields(data)
    mesh = next(v for f, wt, v in top if f == 1)
    floats, index = [], []
    for f, wt, v in fields(mesh):
        if f == 3 and wt == 2:
            floats += struct.unpack(f"<{len(v) // 4}f", v)
        elif f == 3 and wt == 5:
            floats.append(struct.unpack("<f", v)[0])
        elif f == 4 and wt == 2:
            j = 0
            while j < len(v):
                x, j = varint(v, j)
                index.append(x)
        elif f == 4 and wt == 0:
            index.append(v)
    weights = []
    for f, wt, v in top:
        if f == 2 and wt == 2:
            d = {ff: vv for ff, _, vv in fields(v)}
            weights.append([d.get(1, 0), round(struct.unpack("<f", d[2])[0], 6) if 2 in d else 0.0])
    n = len(floats) // 5
    return {
        "source": "MediaPipe Face Landmarker canonical face model (geometry_pipeline_metadata_landmarks), Apache-2.0",
        "units": "cm", "axes": "x towards the subject's left, y up, z out of the face; uv origin top-left",
        "positions": [[round(floats[5 * k + c], 6) for c in range(3)] for k in range(n)],
        "uvs": [[round(floats[5 * k + 3], 6), round(floats[5 * k + 4], 6)] for k in range(n)],
        "triangles": [index[3 * k:3 * k + 3] for k in range(len(index) // 3)],
        "procrustes_landmarks": weights,
    }


def main() -> int:
    bundle = Path(sys.argv[1])
    with zipfile.ZipFile(bundle) as z:
        data = z.read(next(n for n in z.namelist() if n.endswith(ENTRY)))
    model = parse(data)
    model["bundle_sha256"] = hashlib.sha256(bundle.read_bytes()).hexdigest()
    OUT.write_text(json.dumps(model, separators=(",", ":")) + "\n")
    print(f"{len(model['positions'])} vertices, {len(model['triangles'])} triangles, "
          f"{len(model['procrustes_landmarks'])} pose landmarks -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
