"""Build an offline preview of the normalized GLB emitted by tools/photo_preview.py."""
from pathlib import Path
import argparse
import base64
import hashlib
import json
import os
import re
import struct
import tempfile

HERE = Path(__file__).resolve().parent
VENDOR = HERE.parents[1] / "plasticraft/api/static/vendor/three"
BUNDLE_SHA256 = "fcc30cc45305de1e402c2e795453d6de54f0199c1fd2a5214a550c9ce0ff0e2d"


def b64(x):
    return base64.b64encode(x).decode("ascii")


def read_asset(path):
    data = path.read_bytes()
    magic, version, length, size, code = struct.unpack_from("<4sIII4s", data)
    if (magic, version, length, code) != (b"glTF", 2, len(data), b"JSON"):
        raise ValueError("expected a binary glTF 2.0 asset")
    d = json.loads(data[20:20+size])
    if d["extras"]["units"] != "normalized" or d["extras"]["metric"] is not False:
        raise ValueError("only unscaled preview assets are supported")
    prim = d["meshes"][0]["primitives"][0]
    length, code = struct.unpack_from("<I4s", data, 20 + size)
    payload = data[28+size:]
    if code != b"BIN\0" or len(payload) != length:
        raise ValueError("invalid GLB payload")

    # Only the attributes needed for display are included. No scene notes, paths, file names or source images.
    def view(i):
        v = d["bufferViews"][i]
        start = v.get("byteOffset", 0)
        end = start + v["byteLength"]
        if start < 0 or start >= end or end > len(payload) or v.get("buffer", 0) != 0 or v.get("byteStride"):
            raise ValueError("expected packed vertex data")
        return payload[start:end]

    def array(name, layout, width):
        idx = prim["indices"] if name == "indices" else prim["attributes"][name]
        a = d["accessors"][idx]
        raw = view(a["bufferView"])
        if (a["componentType"] != (5125 if name == "indices" else 5126) or a["type"] != layout or
                a.get("byteOffset") or len(raw) != 4 * width * a["count"]):
            raise ValueError("unsupported accessor for " + name)
        return b64(raw)

    def tex(name, mime):
        i = d["materials"][0]["pbrMetallicRoughness"][name]["index"]
        img = d["images"][d["textures"][i]["source"]]
        if img["mimeType"] != mime or "uri" in img:
            raise ValueError("expected embedded image")
        return b64(view(img["bufferView"]))

    return json.dumps(dict(position=array("POSITION","VEC3",3), normal=array("NORMAL","VEC3",3),
                           uv=array("TEXCOORD_0","VEC2",2), observed=array("_OBSERVED","SCALAR",1),
                           indices=array("indices","SCALAR",1), color=tex("baseColorTexture","image/jpeg"),
                           orm=tex("metallicRoughnessTexture","image/png")), separators=(",",":"))


def bundle():
    source = (VENDOR / "three.min.js").read_bytes().replace(b"\r\n", b"\n")
    if hashlib.sha256(source).hexdigest() != BUNDLE_SHA256:
        raise ValueError("Unexpected three.js bundle")
    js, exports = source.decode("utf-8").split("export{")
    names = []
    for item in exports.split("};", 1)[0].split(","):
        local, public = item.split(" as ")
        names.append(public + ":" + local)
    return "/*!\n" + (VENDOR / "LICENSE").read_text() + "\n*/\nconst THREE=(()=>{" + js + "\nreturn {" + ",".join(names) + "};})();"


def pack(asset, output):
    if output.suffix.lower() != ".html" or output.exists():
        raise ValueError("choose an unused .html output")
    template = (HERE / "viewer.html").read_text(encoding="utf-8")
    runtime = bundle() + "\n" + (HERE / "viewer.js").read_text(encoding="utf-8")
    if re.search("</script", runtime, re.I):
        raise ValueError("Invalid inline script")
    digest = b64(hashlib.sha256(runtime.encode("utf-8")).digest())
    html = template.replace("::JS_HASH::",digest).replace("::RUNTIME::",runtime).replace("::MODEL::",read_asset(asset))
    with tempfile.TemporaryDirectory(dir=output.parent) as folder:
        p = Path(folder) / "preview.html"
        p.write_bytes(html.encode("utf-8"))
        p.chmod(0o600)
        os.link(p, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    try:
        pack(options.input, options.output)
    except (ValueError, OSError, KeyError, IndexError, TypeError, struct.error) as exc:
        parser.error(f"cannot pack preview: {exc}")
