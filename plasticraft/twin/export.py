"""The twin's files: binary glTF (three levels of detail), PLY and the manifest's file list.

* ``twin.glb``: level 3 (~29k vertices), the measured surface, with its PBR material: base colour (the
  delit albedo, sRGB JPEG), an ORM texture (occlusion in red, roughness in green, metal 0 in blue,
  regional specular strength in alpha),
  ``KHR_materials_specular`` and ``KHR_materials_ior`` (skin, 1.4), and the skin's scattering profile in the
  material's extras. Per-vertex ``_CONFIDENCE`` (0–1), ``_PROVENANCE`` (0 measured, 1 inferred, 2 prior),
  ``_OBSERVED`` (nearest UV texel colour sampled directly = 1, filled or outside = 0) and
  ``_REGION`` ride along as custom attributes, which any glTF viewer ignores and the twin viewer shows.
* ``twin_lod1.glb`` and ``twin_lod2.glb``: levels 2 and 1, with tangent-space normal maps baked from level 3.
* ``twin.ply``: level 3 in millimetres with normals, albedo colours, confidence, provenance and region.

glTF positions are metres; the twin's frame is the face's own: +y up, +z out of the face, +x to the subject's
left (glTF's convention for a model's front), origin at the canonical face's origin.
"""
from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path

import cv2
import numpy as np

from . import bake, topo

SKIN_SCATTER = {"radius_mm": [3.67, 1.37, 0.68], "note": "per-channel mean free path (RGB) for subsurface scattering"}


class _Glb:
    def __init__(self):
        self.bin = bytearray()
        self.views, self.accessors, self.images, self.textures, self.samplers = [], [], [], [], []

    def _view(self, data: bytes, target: int | None = None) -> int:
        while len(self.bin) % 4:
            self.bin.append(0)
        v = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target:
            v["target"] = target
        self.bin += data
        self.views.append(v)
        return len(self.views) - 1

    def accessor(self, a: np.ndarray, kind: str, ctype: int, target: int | None = 34962, minmax: bool = False,
                 normalized: bool = False) -> int:
        dtype = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}[ctype]
        arr = np.ascontiguousarray(a, dtype=dtype)
        acc = {"bufferView": self._view(arr.tobytes(), target), "componentType": ctype,
               "count": int(arr.shape[0]) if kind != "SCALAR" or arr.ndim == 1 else int(arr.size), "type": kind}
        if kind == "SCALAR":
            acc["count"] = int(arr.size)
        if normalized:
            acc["normalized"] = True
        if minmax:
            acc["min"] = [float(x) for x in arr.reshape(arr.shape[0], -1).min(0)]
            acc["max"] = [float(x) for x in arr.reshape(arr.shape[0], -1).max(0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def texture(self, data: bytes, mime: str) -> int:
        self.images.append({"bufferView": self._view(data), "mimeType": mime})
        if not self.samplers:
            self.samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})
        self.textures.append({"sampler": 0, "source": len(self.images) - 1})
        return len(self.textures) - 1

    def write(self, path: Path, gltf: dict):
        gltf.update({"asset": {"version": "2.0", "generator": "PlastiCraft twin"},
                     "buffers": [{"byteLength": len(self.bin)}], "bufferViews": self.views, "accessors": self.accessors})
        for k in ("images", "textures", "samplers"):
            if getattr(self, k):
                gltf[k] = getattr(self, k)
        js = json.dumps(gltf, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        while len(self.bin) % 4:
            self.bin.append(0)
        body = struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(self.bin), b"BIN\x00") + bytes(self.bin)
        path.write_bytes(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)


def _jpeg(rgb01: np.ndarray, quality: int = 95) -> bytes:
    bgr = cv2.cvtColor((np.clip(rgb01, 0, 1) * 255 + 0.5).astype(np.uint8), cv2.COLOR_RGB2BGR)
    params = [cv2.IMWRITE_JPEG_QUALITY, quality]
    if hasattr(cv2, "IMWRITE_JPEG_SAMPLING_FACTOR_444"):
        # Preserve colour edges at the lips and eyelids.
        params += [cv2.IMWRITE_JPEG_SAMPLING_FACTOR, cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444]
    return cv2.imencode(".jpg", bgr, params)[1].tobytes()


def _png(rgb8: np.ndarray) -> bytes:
    order = cv2.COLOR_RGBA2BGRA if rgb8.shape[2] == 4 else cv2.COLOR_RGB2BGR
    return cv2.imencode(".png", cv2.cvtColor(rgb8, order), [cv2.IMWRITE_PNG_COMPRESSION, 9])[1].tobytes()


def to_twin_frame(V: np.ndarray, similarity: tuple) -> np.ndarray:
    """Scene millimetres → the face's frame (canonical orientation and origin), still millimetres."""
    s, R, t = similarity
    return (V - t) @ R


def write(out: Path, mesh: topo.Mesh, similarity: tuple, baked: bake.Baked, confidence: np.ndarray,
          provenance: np.ndarray, texture_size: int | None = None) -> dict:
    """Write the twin's files into ``out``; returns {file: sha256}."""
    out.mkdir(parents=True, exist_ok=True)
    Vmm = to_twin_frame(mesh.positions, similarity)
    F = mesh.triangles
    if not np.isfinite(Vmm).all() or not np.isfinite(mesh.uvs).all():
        raise ValueError("cannot export a twin with non-finite geometry or UVs")
    if (confidence.shape != (mesh.n,) or not np.isfinite(confidence).all() or
            np.any((confidence < 0) | (confidence > 1)) or provenance.shape != (mesh.n,) or
            not np.isin(provenance, [0, 1, 2]).all()):
        raise ValueError("invalid per-vertex confidence or provenance")
    T = baked.size
    seen = baked.mask & (baked.coverage > 0)
    uvpx = np.clip((mesh.uvs * T).astype(int), 0, T - 1)
    observed = seen[uvpx[:, 1], uvpx[:, 0]]
    size = texture_size or baked.size
    albedo = baked.albedo if size == baked.size else cv2.resize(
        baked.albedo.astype(np.float32), (size, size), interpolation=cv2.INTER_AREA)
    albedo_srgb = bake.linear_to_srgb(albedo)
    orm = np.stack([baked.occlusion, baked.roughness, np.zeros_like(baked.roughness), baked.specular], axis=-1)
    orm8 = (np.clip(cv2.resize(orm.astype(np.float32), (size // 2, size // 2), interpolation=cv2.INTER_AREA), 0, 1) * 255 + 0.5).astype(np.uint8)
    albedo_bytes, orm_bytes = _jpeg(albedo_srgb), _png(orm8)
    files = {}

    def mesh_glb(path: Path, V: np.ndarray, Fm: np.ndarray, uvs: np.ndarray, normal_png: bytes | None, extra_attrs: bool):
        g = _Glb()
        Vm = V / 1000.0
        N = topo.vertex_normals(V, Fm)
        attrs = {"POSITION": g.accessor(Vm, "VEC3", 5126, minmax=True), "NORMAL": g.accessor(N, "VEC3", 5126),
                 "TEXCOORD_0": g.accessor(uvs, "VEC2", 5126)}
        if normal_png is not None:
            attrs["TANGENT"] = g.accessor(bake.vertex_tangents(V, Fm, uvs, N), "VEC4", 5126)
        if extra_attrs:
            attrs["_CONFIDENCE"] = g.accessor(confidence.astype(np.float32), "SCALAR", 5126)
            # floats: glTF aligns every vertex attribute's elements to 4 bytes, so bytes would cost as much
            attrs["_PROVENANCE"] = g.accessor(provenance.astype(np.float32), "SCALAR", 5126)
            attrs["_REGION"] = g.accessor(mesh.region.astype(np.float32), "SCALAR", 5126)
            attrs["_OBSERVED"] = g.accessor(observed, "SCALAR", 5126)
        idx_type = 5123 if len(V) < 65536 else 5125
        ind = g.accessor(Fm.reshape(-1), "SCALAR", idx_type, target=34963)
        base = g.texture(albedo_bytes, "image/jpeg")
        ormt = g.texture(orm_bytes, "image/png")
        mat = {"name": "skin", "pbrMetallicRoughness": {"baseColorTexture": {"index": base}, "metallicFactor": 0.0,
                                                       "roughnessFactor": 1.0, "metallicRoughnessTexture": {"index": ormt}},
               "occlusionTexture": {"index": ormt, "strength": 1.0},
               "extensions": {"KHR_materials_specular": {"specularFactor": 1.0, "specularTexture": {"index": ormt}},
                              "KHR_materials_ior": {"ior": 1.4}},
               "extras": {"subsurface": SKIN_SCATTER, "roughness_and_specular": "regional priors, not measured"}}
        if normal_png is not None:
            mat["normalTexture"] = {"index": g.texture(normal_png, "image/png"), "scale": 1.0}
        gltf = {"scene": 0, "scenes": [{"nodes": [0]}],
                "nodes": [{"mesh": 0, "name": "twin"}],
                "meshes": [{"name": "twin", "primitives": [{"attributes": attrs, "indices": ind, "material": 0}]}],
                "materials": [mat], "extensionsUsed": ["KHR_materials_specular", "KHR_materials_ior"],
                "extras": {"units": "metres", "frame": "face: +y up, +z out of the face, +x to the subject's left",
                           "level": int(round(np.log2(max(len(Fm) // 898, 1)) / 2)), "vertices": int(len(V)),
                           "purpose": "Research visualisation. No clinical accuracy established.",
                           "colour": "Appearance may include filled texels. See textures/coverage.png."}}
        g.write(path, gltf)
        files[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()

    mesh_glb(out / "twin.glb", Vmm, F, mesh.uvs, None, True)
    for lod, level in ((1, 2), (2, 1)):
        coarse = topo.dense(level)
        n = coarse.n
        nm = bake.normal_map(mesh.with_positions(Vmm), Vmm[:n], coarse.triangles, 1024)
        mesh_glb(out / f"twin_lod{lod}.glb", Vmm[:n], coarse.triangles, mesh.uvs[:n], _png(nm), False)

    # PLY: millimetres, with albedo colours sampled at the vertices
    col = (np.clip(bake.linear_to_srgb(baked.albedo[uvpx[:, 1], uvpx[:, 0]]), 0, 1) * 255 + 0.5).astype(np.uint8)
    N = topo.vertex_normals(Vmm, F)
    vdt = np.dtype([("x", "<f4"), ("y", "<f4"), ("z", "<f4"), ("nx", "<f4"), ("ny", "<f4"), ("nz", "<f4"),
                    ("red", "u1"), ("green", "u1"), ("blue", "u1"), ("confidence", "<f4"), ("provenance", "u1"), ("region", "u1"),
                    ("observed", "u1")])
    v = np.zeros(len(Vmm), vdt)
    for k, a in zip("xyz", Vmm.T):
        v[k] = a
    for k, a in zip(("nx", "ny", "nz"), N.T):
        v[k] = a
    v["red"], v["green"], v["blue"] = col.T
    v["confidence"], v["provenance"], v["region"] = confidence, provenance, mesh.region
    v["observed"] = observed
    fdt = np.dtype([("n", "u1"), ("i", "<i4", (3,))])
    f = np.zeros(len(F), fdt)
    f["n"], f["i"] = 3, F
    header = ("ply\nformat binary_little_endian 1.0\ncomment PlastiCraft twin, millimetres, face frame\n"
              f"element vertex {len(v)}\n" + "".join(f"property {t} {n}\n" for n, t in [
                  ("x", "float"), ("y", "float"), ("z", "float"), ("nx", "float"), ("ny", "float"), ("nz", "float"),
                  ("red", "uchar"), ("green", "uchar"), ("blue", "uchar"), ("confidence", "float"),
                  ("provenance", "uchar"), ("region", "uchar"), ("observed", "uchar")]) +
              f"element face {len(f)}\nproperty list uchar int vertex_indices\nend_header\n").encode()
    (out / "twin.ply").write_bytes(header + v.tobytes() + f.tobytes())
    files["twin.ply"] = hashlib.sha256((out / "twin.ply").read_bytes()).hexdigest()
    # the textures on their own, for tools that want them
    tex = out / "textures"
    tex.mkdir(exist_ok=True)
    (tex / "albedo.jpg").write_bytes(albedo_bytes)
    (tex / "observed.jpg").write_bytes(_jpeg(bake.linear_to_srgb(baked.observed)))
    (tex / "orm.png").write_bytes(orm_bytes)
    (tex / "coverage.png").write_bytes(cv2.imencode(".png", seen.astype(np.uint8) * 255)[1].tobytes())
    for k in ("albedo.jpg", "observed.jpg", "orm.png", "coverage.png"):
        files[f"textures/{k}"] = hashlib.sha256((tex / k).read_bytes()).hexdigest()
    return files


_PLY_TYPES = {"float": "<f4", "uchar": "u1", "int": "<i4", "double": "<f8", "uint": "<u4", "short": "<i2", "ushort": "<u2"}


def read_ply(path: Path) -> dict:
    """A twin's ``twin.ply`` (binary little-endian, as :func:`write` makes it): ``V`` in mm, ``F``, and the
    per-vertex ``confidence``, ``provenance`` and ``region``."""
    data = Path(path).read_bytes()
    end = data.index(b"end_header\n") + len(b"end_header\n")
    lines = data[:end].decode("ascii").splitlines()
    if "format binary_little_endian 1.0" not in lines:
        raise ValueError("not a binary little-endian PLY")
    elements, cur = [], None
    for ln in lines:
        p = ln.split()
        if p[:1] == ["element"]:
            cur = {"name": p[1], "count": int(p[2]), "props": []}
            elements.append(cur)
        elif p[:1] == ["property"] and cur is not None:
            cur["props"].append(p[1:])
    off, out = end, {}
    for el in elements:
        if el["name"] == "vertex":
            dt = np.dtype([(pr[1], _PLY_TYPES[pr[0]]) for pr in el["props"]])
            v = np.frombuffer(data, dt, el["count"], off)
            off += dt.itemsize * el["count"]
            out["V"] = np.stack([v["x"], v["y"], v["z"]], axis=1).astype(np.float64)
            for k in ("confidence", "provenance", "region", "observed"):
                if k in v.dtype.names:
                    out[k] = v[k].copy()
        elif el["name"] == "face":
            pr = el["props"][0]
            if pr[:3] != ["list", "uchar", "int"]:
                raise ValueError("faces must be 'list uchar int'")
            dt = np.dtype([("n", "u1"), ("i", "<i4", (3,))])
            f = np.frombuffer(data, dt, el["count"], off)
            if (f["n"] != 3).any():
                raise ValueError("only triangles are read")
            off += dt.itemsize * el["count"]
            out["F"] = f["i"].astype(np.int64)
    return out
