"""The capture manifest (``plasticraft.capture/1``): what a phone sends, checked with the standard library alone.

The API checks a manifest before it accepts a single frame, and the pipeline reads every capture through the same
checks. ``contracts/capture.schema.json`` is the contract; this module is the server's executable form of it, plus
the rules a schema cannot state (unique names, the right number of hold-outs, consent that names who recorded it).

It also holds what a capture app needs to guide a capture without asking the reconstruction toolchain: the printed
kit's dimensions and the protocol (rings, hold-outs, distances).
"""
from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime

SCHEMA = "plasticraft.capture/1"
TWIN_SCHEMA = "plasticraft.twin/1"

FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.jpe?g$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
LIMITS = {"min_capture_frames": 20, "max_frames": 240, "max_frame_bytes": 25 * 2 ** 20,
          "min_side_px": 960, "max_side_px": 8192}
HOLDOUT_VIEWS = ("front", "oblique", "side")
CONSENT_SCOPES = ("reconstruction", "case_record", "research", "teaching")

# The printed kit (plasticraft/twin/kit.py draws it; these numbers are what the manifest must carry).
KIT = {
    "scale_card": {"type": "charuco", "dictionary": "DICT_4X4_50", "squares": [7, 5], "square_mm": 15.0,
                   "marker_mm": 11.0, "margin_mm": 10.0},
    "check_bar": {"type": "aruco-pair", "dictionary": "DICT_4X4_50", "ids": [40, 41], "marker_mm": 20.0,
                  "centre_distance_mm": 120.0, "card_mm": [36.0, 160.0]},
}

# What each grade demands (plasticraft/twin/qa.py applies it; design/photo_to_twin.md explains it). A = measurement,
# B = planning, C = viewing only. Missing evidence fails a limit.
# holdout_region_p90_mm is the worst of the nose, eyes, lips and chin (90th percentile of the hold-out depth error,
# each region at its worst view): a face-wide median would hide a sunken nasal tip.
GRADES = {
    "A": {"check_error_mm": 0.5, "holdout_depth_mm": 0.5, "holdout_region_p90_mm": 1.0, "holdout_ssim": 0.80,
          "holdout_landmark_mm": 3.0, "measured_fraction": 0.60, "registered_fraction": 0.90},
    "B": {"check_error_mm": 1.0, "holdout_depth_mm": 1.0, "holdout_region_p90_mm": 2.0, "holdout_ssim": 0.70,
          "holdout_landmark_mm": 4.0, "measured_fraction": 0.40, "registered_fraction": 0.75},
}
AT_LEAST = ("holdout_ssim", "measured_fraction", "registered_fraction")   # the others are upper limits

# The guided capture the app walks through (design/photo_to_twin.md, "Capture protocol").
PROTOCOL = {
    "id": "face-rings-v1",
    "subject": "Seated, head upright and still, eyes closed or fixed on one point, neutral expression, hair off the "
               "forehead and ears. No glasses. Even, diffuse light; no flash.",
    "kit": "Scale card on the chest, below the chin, facing forward and up; check strip on the shoulder. Print at "
           "100 % and confirm the 100 mm rule on each sheet with a ruler before the first capture.",
    "distance_m": [0.45, 0.7],
    "rings": [
        {"name": "low", "pitch_deg": -16, "shots": 12, "yaw_deg": [-78, 78],
         "say": "Camera at chin height, tilted slightly up: ear to ear in 12 steps."},
        {"name": "level", "pitch_deg": 4, "shots": 12, "yaw_deg": [-78, 78],
         "say": "Camera at eye height: ear to ear in 12 steps."},
        {"name": "high", "pitch_deg": 24, "shots": 12, "yaw_deg": [-78, 78],
         "say": "Camera above the forehead, tilted down: ear to ear in 12 steps."},
    ],
    "holdouts": [
        {"view": "front", "say": "Straight on, at eye height. This photo checks the twin; it is not used to build it."},
        {"view": "oblique", "say": "Half-way round (about 40°), slightly below eye height."},
        {"view": "side", "say": "Full profile (about 75°), at eye height."},
    ],
    "overlap": "Each shot shares at least 70 % with the one before: steps of about 14° round the face.",
    "repeat": "For measurement, capture three times on the same visit: the spread between the twins is reported.",
}


# Every key a manifest may carry. Anything else is refused, at every level: the manifest is the only metadata that
# travels with the photographs, so it has no room for a name, a date of birth, a location or a device serial.
KEYS = {
    "": {"schema", "capture_id", "subject", "consent", "device", "protocol", "kit", "frames"},
    "subject": {"kind", "synthetic", "source"},
    "consent": {"scope", "recorded_by", "recorded_at", "statement", "synthetic"},
    "device": {"model", "camera", "width", "height"},
    "frame": {"file", "sha256", "bytes", "role", "holdout_view", "t_ms", "orientation"},
}
INTEGER_LISTS = ("squares", "ids")          # kit lists of counts and marker ids; the other kit numbers are millimetres


def _unknown(obj: dict, allowed: set, where: str) -> list[str]:
    extra = sorted(set(obj) - allowed)
    return [f"{where}{k}: not part of {SCHEMA} (a manifest carries nothing else)" for k in extra]


def _ts_ok(v) -> bool:
    if not isinstance(v, str):
        return False
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).tzinfo is not None
    except ValueError:
        return False


def _num(v) -> bool:
    return (isinstance(v, int) and not isinstance(v, bool)) or (isinstance(v, float) and math.isfinite(v))


def _fields(obj: dict, where: str, **lengths: int) -> list[str]:
    """Constrain optional metadata as in the contract, including synthetic access flags."""
    errors = []
    for key, limit in lengths.items():
        if key in obj and (not isinstance(obj[key], str) or len(obj[key]) > limit):
            errors.append(f"{where}.{key}: expected text of at most {limit} characters")
    if "synthetic" in obj and not isinstance(obj["synthetic"], bool):
        errors.append(f"{where}.synthetic: expected a boolean")
    return errors


def _kit_errors(kit, protocol) -> list[str]:
    if not isinstance(kit, dict):
        return ["kit: an object with scale_card and check_bar"]
    out = _unknown(kit, set(KIT), "kit.")
    for part, spec in KIT.items():
        got = kit.get(part)
        if not isinstance(got, dict):
            out.append(f"kit.{part}: missing")
            continue
        out += _unknown(got, set(spec), f"kit.{part}.")
        for k, v in spec.items():
            g = got.get(k)
            if isinstance(v, list):
                item = ((lambda x: type(x) is int and (x >= 2 if k == "squares" else 0 <= x <= 49)) if k in INTEGER_LISTS
                        else (lambda x: _num(x) and x > 0))
                ok = isinstance(g, list) and len(g) == len(v) and all(item(x) for x in g)
            elif isinstance(v, str):
                ok = g == v
            else:
                ok = _num(g) and g > 0
            if not ok:
                out.append(f"kit.{part}.{k}: expected {v!r}" if isinstance(v, str) else f"kit.{part}.{k}: invalid")
            elif protocol == PROTOCOL["id"] and g != v:
                out.append(f"kit.{part}.{k}: expected {v!r} for {protocol}")
    if not out:
        # A custom target still needs distinct check markers outside the ChArUco board's id space.
        card, bar = kit["scale_card"], kit["check_bar"]
        count = math.prod(card["squares"]) // 2
        if min(bar["ids"]) < count or len(set(bar["ids"])) != 2:
            out.append("kit.check_bar.ids: two distinct markers outside the scale card")
        if card["marker_mm"] >= card["square_mm"]:
            out.append("kit.scale_card: each marker must fit inside a square")
        if not (bar["marker_mm"] < min(bar["card_mm"][0], bar["centre_distance_mm"])
                and bar["marker_mm"] + bar["centre_distance_mm"] < bar["card_mm"][1]):
            out.append("kit.check_bar: the two markers must fit on the strip without overlap")
    return out


def _consent_errors(c) -> list[str]:
    if not isinstance(c, dict) or not c:
        return ["consent: the capture carries no consent record"]
    out = _unknown(c, KEYS["consent"], "consent.")
    out += _fields(c, "consent", recorded_by=120, statement=2000)
    scope = c.get("scope")
    if (not isinstance(scope, list) or "reconstruction" not in scope or not all(s in CONSENT_SCOPES for s in scope)
            or len(set(scope)) != len(scope)):
        out.append(f"consent.scope: a list that includes 'reconstruction', from {', '.join(CONSENT_SCOPES)}, "
                   "each once")
    real = c.get("synthetic") is not True
    if (real or "recorded_by" in c) and (not isinstance(c.get("recorded_by"), str) or not c["recorded_by"].strip()):
        out.append("consent.recorded_by: who recorded the consent (a user id)")
    if (real or "recorded_at" in c) and not _ts_ok(c.get("recorded_at")):
        out.append("consent.recorded_at: when, with a time zone (ISO 8601)")
    return out


def validate(m) -> list[str]:
    """Every reason the manifest is not an acceptable ``plasticraft.capture/1`` (empty when it is)."""
    if not isinstance(m, dict):
        return ["the manifest must be a JSON object"]
    errs = _unknown(m, KEYS[""], "")
    if m.get("schema") != SCHEMA:
        errs.append(f"schema: expected {SCHEMA!r}")
    if not isinstance(m.get("capture_id"), str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}", m["capture_id"]):
        errs.append("capture_id: 1–80 letters, digits, '_', '.', ':' or '-'")
    subj = m.get("subject")
    if not isinstance(subj, dict) or subj.get("kind") != "face":
        errs.append("subject.kind: 'face' (the only subject this protocol reconstructs)")
    else:
        errs += _unknown(subj, KEYS["subject"], "subject.")
        errs += _fields(subj, "subject", source=300)
    if "protocol" in m and (not isinstance(m["protocol"], str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", m["protocol"])):
        errs.append("protocol: the protocol's id, such as 'face-rings-v1'")
    errs += _consent_errors(m.get("consent"))
    dev = m.get("device")
    if isinstance(dev, dict):
        errs += _unknown(dev, KEYS["device"], "device.")
        errs += _fields(dev, "device", model=120, camera=120)
    if not isinstance(dev, dict) or not all(isinstance(dev.get(k), int) and not isinstance(dev.get(k), bool)
                                            for k in ("width", "height")):
        errs.append("device: an object with the frames' width and height in pixels")
    elif not (LIMITS["min_side_px"] <= min(dev["width"], dev["height"]) and
              max(dev["width"], dev["height"]) <= LIMITS["max_side_px"]):
        errs.append(f"device: each side must be between {LIMITS['min_side_px']} and {LIMITS['max_side_px']} px")
    errs += _kit_errors(m.get("kit"), m.get("protocol"))
    frames = m.get("frames")
    if not isinstance(frames, list) or not frames:
        return errs + ["frames: a non-empty list"]
    if len(frames) > LIMITS["max_frames"]:
        errs.append(f"frames: at most {LIMITS['max_frames']}")
    names, views, digests = set(), [], {}
    n_capture = 0
    for i, fr in enumerate(frames):
        where = f"frames[{i}]"
        if not isinstance(fr, dict):
            errs.append(f"{where}: an object")
            continue
        errs += _unknown(fr, KEYS["frame"], f"{where}.")
        if "t_ms" in fr and not (isinstance(fr["t_ms"], int) and not isinstance(fr["t_ms"], bool) and fr["t_ms"] >= 0):
            errs.append(f"{where}.t_ms: milliseconds from the first frame")
        o = fr.get("orientation")
        if "orientation" in fr and not (isinstance(o, dict) and set(o) == {"yaw", "pitch"} and _num(o["yaw"]) and _num(o["pitch"])
                                  and -180 <= o["yaw"] <= 180 and -90 <= o["pitch"] <= 90):
            errs.append(f"{where}.orientation: yaw (−180…180°) and pitch (−90…90°) of the camera round the face")
        name = fr.get("file")
        if not isinstance(name, str) or not FILE_RE.fullmatch(name):
            errs.append(f"{where}.file: a plain .jpg name (letters, digits, '_', '.', '-'; no folders)")
        elif name in names:
            errs.append(f"{where}.file: {name} appears twice")
        else:
            names.add(name)
        if not isinstance(fr.get("sha256"), str) or not SHA_RE.fullmatch(fr["sha256"]):
            errs.append(f"{where}.sha256: 64 lowercase hex digits")
        elif fr["sha256"] in digests:
            errs.append(f"{where}: duplicate photograph of frames[{digests[fr['sha256']]}], "
                        "each frame including a hold-out must be a separate photograph")
        else:
            digests[fr["sha256"]] = i
        b = fr.get("bytes")
        if "bytes" in fr and not (type(b) is int and 0 < b <= LIMITS["max_frame_bytes"]):
            errs.append(f"{where}.bytes: 1 to {LIMITS['max_frame_bytes']}")
        role = fr.get("role")
        if role == "capture":
            n_capture += 1
            if "holdout_view" in fr:
                errs.append(f"{where}: a capture frame has no holdout_view")
        elif role == "holdout":
            if fr.get("holdout_view") not in HOLDOUT_VIEWS:
                errs.append(f"{where}.holdout_view: one of {', '.join(HOLDOUT_VIEWS)}")
            else:
                views.append(fr["holdout_view"])
        else:
            errs.append(f"{where}.role: 'capture' or 'holdout'")
    if n_capture < LIMITS["min_capture_frames"]:
        errs.append(f"frames: at least {LIMITS['min_capture_frames']} capture frames (the protocol takes 36)")
    if sorted(views) != sorted(set(views)):
        errs.append("frames: each hold-out view at most once")
    return errs


_SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}


_NEXT_MARKER = re.compile(rb"\xff(?![\x00\xd0-\xd7])")


def jpeg_info(data: bytes) -> dict:
    """Inspect the JPEG container without decoding. Check metadata even between progressive scans.

    A frame header by itself is insufficient: EXIF may follow it. Entropy-coded 0xff bytes are stuffed
    with zero and restart markers can occur inside each scan, so neither ends the scan. The worker still
    decodes the pixels independently before fitting.
    """
    if not data.startswith(b"\xff\xd8"):
        raise ValueError("not a JPEG")
    i, n, exif, size, scan = 2, len(data), False, None, False
    while i + 2 <= n:
        if data[i] != 0xFF:
            raise ValueError("a malformed JPEG header")
        marker = data[i + 1]
        if marker == 0xFF:
            i += 1
            continue
        if marker == 0xD9:
            if not scan or i + 2 != n:
                raise ValueError("missing JPEG scan or trailing bytes after image")
            return {"height": size[0], "width": size[1], "exif": exif}
        if marker in (0, 1, 0xD8) or 0xD0 <= marker <= 0xD7:
            raise ValueError("unexpected JPEG marker")
        length = int.from_bytes(data[i + 2:i + 4], "big")
        if length < 2 or i + 2 + length > n:
            raise ValueError("a truncated JPEG header")
        body = data[i + 4:i + 2 + length]
        i += 2 + length
        if marker == 0xE1 and body.startswith(b"Exif\x00"):
            exif = True
        elif marker == 0xFE or 0xE0 <= marker <= 0xEF:
            # Browser re-encoding may emit JFIF, ICC colour profiles and the Adobe colour transform.
            if not ((marker == 0xE0 and body.startswith(b"JFIF\x00") and len(body) == 14 and body[-2:] == b"\0\0")
                    or (marker == 0xE2 and body.startswith(b"ICC_PROFILE\x00"))
                    or (marker == 0xEE and body.startswith(b"Adobe") and len(body) == 12)):
                raise ValueError("JPEG contains unexpected metadata (possibly XMP, IPTC or a comment): re-encode it")
        if marker in _SOF:
            if size is not None or len(body) < 6 or body[5] == 0 or len(body) != 6 + 3 * body[5]:
                raise ValueError("missing or ambiguous JPEG dimensions")
            size = int.from_bytes(body[1:3], "big"), int.from_bytes(body[3:5], "big")
        if marker == 0xDA:
            if size is None or len(body) < 6 or len(body) != 4 + 2 * body[0]:
                raise ValueError("a malformed JPEG scan header")
            end = _NEXT_MARKER.search(data, i)
            if not end or end.start() == i:
                raise ValueError("empty or truncated JPEG scan")
            i, scan = end.start(), True
    raise ValueError("missing JPEG end marker")


def check_frame(data: bytes, entry: dict, device: dict) -> None:
    """Enforce the same file integrity and camera geometry on API uploads and local runs."""
    name = entry["file"]
    if not 0 < len(data) <= LIMITS["max_frame_bytes"] or entry.get("bytes", len(data)) != len(data):
        raise ValueError(f"{name}: file size outside limits or different from the manifest")
    if hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise ValueError(f"{name}: content does not match the manifest's digest")
    info = jpeg_info(data)
    if (info["width"], info["height"]) != (device["width"], device["height"]):
        raise ValueError(f"{name} is {info['width']}×{info['height']} px, expected {device['width']}×{device['height']}. "
                         "Every frame must come from the same camera, held the same way")
    if info["exif"]:
        raise ValueError(f"{name} carries EXIF metadata (it can hold a location and a rotation): re-encode it")


def frames_by_role(m: dict) -> tuple[list[str], list[str], dict[str, str]]:
    """Capture frames, hold-out frames, and each hold-out's view, in manifest order."""
    cap = [f["file"] for f in m["frames"] if f["role"] == "capture"]
    held = [f["file"] for f in m["frames"] if f["role"] == "holdout"]
    return cap, held, {f["file"]: f["holdout_view"] for f in m["frames"] if f["role"] == "holdout"}
