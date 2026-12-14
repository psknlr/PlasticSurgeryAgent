"""R4 dynamic facial function tools.

``motion.segment`` finds baseline, onset, peak and return phases and the frames to exclude
(dropped frames, blinks). ``motion.measure`` removes head motion by fitting stable landmarks
(canthi and nasion) to the baseline frame by frame, then reports each side's excursion as a
fraction of the intercanthal distance, the noise floor from baseline jitter, and the
asymmetry index |L - R| / (|L| + |R|), or "unmeasurable" near the noise floor. The model
measures; grading belongs to the reviewer.
"""

from __future__ import annotations

import math
from typing import Any

from ..geometry import apply_fit, asymmetry_index, dist, mean, rigid_fit_2d, sd
from ..schema import REF, obj
from ..synthetic.fixtures import motion_clip
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

STABLE = ["en_R", "en_L", "ex_R", "ex_L", "n"]
MOVERS = {"smile": ("ch_R", "ch_L"), "brow": ("br_R", "br_L"), "eye_closure": ("ps_R", "ps_L")}
BASELINE_S = 0.6


def _clip(rec: dict) -> dict:
    # Accept the output of an offline tracker, never silently turn an untracked video into a fixture.
    payload = rec.get("payload") or {}
    if "tracking" not in payload:
        if not all(k in payload for k in ("seed", "task", "peak_R", "peak_L")):
            raise ToolInputError("tracking_required", "supply a tracked clip")
        return motion_clip(rec)
    clip = payload["tracking"]
    if not isinstance(clip, dict) or not isinstance(clip.get("frames"), list) or not clip.get("tracker"):
        raise ToolInputError("invalid_tracking", "expected tracked frames with a tracker version")
    fps = clip.get("fps")
    if type(fps) is not int or not 1 <= fps <= 240 or not 5 <= len(clip["frames"]) <= fps * 120:
        raise ToolInputError("invalid_tracking", "invalid frame rate or duration")
    needed = set(STABLE + ["ps_R", "pi_R", "ps_L", "pi_L"]) | set(MOVERS.get(payload.get("task"), ()))
    frames = []
    for i, frame in enumerate(clip["frames"]):
        points = frame.get("landmarks") if isinstance(frame, dict) else None
        valid = (isinstance(points, dict) and not frame.get("occluded") and not frame.get("dropped")
                 and all(isinstance(points.get(k), (list, tuple)) and len(points[k]) == 2
                         and all(type(v) in (int, float) and math.isfinite(v) for v in points[k]) for k in needed))
        frames.append({"i": i, "t": i / fps, "dropped": not valid,
                       "landmarks": {k: points[k] for k in needed} if valid else None})
    return {"frames": frames, "fps": fps, "n_frames": len(frames)}


def _signals(clip: dict, task: str) -> dict[str, Any]:
    if task not in MOVERS:
        raise ToolInputError("unsupported_task", f"task {task} is not supported")
    frames = clip["frames"]
    good = [f for f in frames if not f["dropped"]]
    base = [f for f in good if f["t"] < BASELINE_S]
    if len(base) < 5:
        raise ToolInputError("no_baseline", "fewer than five usable baseline frames")
    ref = {k: (mean(f["landmarks"][k][0] for f in base), mean(f["landmarks"][k][1] for f in base))
           for k in base[0]["landmarks"]}
    ic = dist(ref["en_R"], ref["en_L"])
    if ic <= 1e-6:
        raise ToolInputError("invalid_baseline", "intercanthal reference is degenerate")
    ap0 = mean((dist(f["landmarks"]["ps_R"], f["landmarks"]["pi_R"]) + dist(f["landmarks"]["ps_L"], f["landmarks"]["pi_L"])) / 2
               for f in base)
    kR, kL = MOVERS[task]
    series, excluded, head = [], [], []
    for f in frames:
        if f["dropped"]:
            excluded.append({"i": f["i"], "t": f["t"], "reason": "dropped frame"})
            series.append({"i": f["i"], "t": f["t"], "R": None, "L": None})
            continue
        L = f["landmarks"]
        fit = rigid_fit_2d([tuple(L[k]) for k in STABLE], [ref[k] for k in STABLE], allow_scale=True)
        mR, mL = apply_fit([tuple(L[kR]), tuple(L[kL])], fit)
        ap = (dist(L["ps_R"], L["pi_R"]) + dist(L["ps_L"], L["pi_L"])) / 2
        blink = task != "eye_closure" and ap * fit["scale"] < 0.5 * ap0
        if fit["rmsd"] > 0.08 * ic or abs(math.degrees(fit["theta"])) > 25:
            excluded.append({"i": f["i"], "t": f["t"], "reason": "unstable head alignment"})
            series.append({"i": f["i"], "t": f["t"], "R": None, "L": None})
            continue
        if blink:
            excluded.append({"i": f["i"], "t": f["t"], "reason": "blink"})
        head.append({"t": f["t"], "rotation_deg": math.degrees(fit["theta"]), "translation_px": math.hypot(fit["tx"], fit["ty"]),
                     "scale": fit["scale"]})
        if task == "eye_closure":
            def excursion(side):
                upper, lower = "ps_" + side, "pi_" + side
                return max(0.0, dist(ref[upper], ref[lower]) - fit["scale"] * dist(L[upper], L[lower])) / ic
            right, left = excursion("R"), excursion("L")
        else:
            right, left = dist(mR, ref[kR]) / ic, dist(mL, ref[kL]) / ic
        series.append({"i": f["i"], "t": f["t"], "R": right, "L": left, "blink": blink})
    return {"series": series, "excluded": excluded, "head": head, "intercanthal_px": ic}


def _usable(series: list[dict], task: str) -> list[dict]:
    usable = [s for s in series if s["R"] is not None and not s.get("blink")]
    if (sum(s["t"] < BASELINE_S for s in usable) < 5 or
            sum(s["t"] >= BASELINE_S for s in usable) < 5):
        raise ToolInputError("insufficient_tracking", "retake with visible rest and movement phases")
    return usable


def motion_segment(ctx: ToolContext, inputs: dict) -> dict:
    rec = ctx.record(inputs["artifact_ref"], kinds=["video"])
    task = inputs.get("task") or rec["payload"].get("task")
    if task != rec["payload"].get("task"):
        raise ToolInputError("task_mismatch", "clip and requested movement disagree")
    clip = _clip(rec)
    sig = _signals(clip, task)
    use = _usable(sig["series"], task)
    comb = [(s["i"], s["t"], (s["R"] + s["L"]) / 2) for s in use]
    base = [c for _, t, c in comb if t < BASELINE_S]
    floor = mean(base) + 3 * sd(base)
    # light smoothing (centred moving average over 5 usable frames)
    sm = []
    for k in range(len(comb)):
        win = [c for _, _, c in comb[max(0, k - 2): k + 3]]
        sm.append((comb[k][0], comb[k][1], sum(win) / len(win)))
    peak = max(c for _, t, c in sm if t >= BASELINE_S)
    phases: dict[str, Any] = {}
    if peak <= floor * 1.5:
        status = "no movement above the noise floor"
    else:
        status = "segmented"
        lo, hi = floor + 0.1 * (peak - floor), floor + 0.9 * (peak - floor)
        onset = next(k for k, (_, t, c) in enumerate(sm) if t >= BASELINE_S and c > lo)
        p0 = next(k for k in range(onset, len(sm)) if sm[k][2] >= hi)
        p1 = max(k for k in range(p0, len(sm)) if sm[k][2] >= hi)
        r1 = next((k for k in range(p1, len(sm)) if sm[k][2] < lo), len(sm) - 1)
        phases = {"baseline": [sm[0][1], sm[onset - 1][1]], "onset": [sm[onset][1], sm[p0][1]],
                  "peak": [sm[p0][1], sm[p1][1]], "return": [sm[p1][1], sm[r1][1]]}
        phases["key_frames"] = {"baseline": sm[max(0, onset // 2)][0], "peak": sm[(p0 + p1) // 2][0]}
    return {"ref": rec["ref"], "task": task, "fps": clip["fps"], "n_frames": clip["n_frames"], "status": status,
            "phases": phases, "excluded_frames": sig["excluded"], "noise_floor": round(floor, 5),
            "peak_signal": round(peak, 5)}


def motion_measure(ctx: ToolContext, inputs: dict) -> dict:
    rec = ctx.record(inputs["artifact_ref"], kinds=["video"])
    seg = inputs["segments"]
    task = seg.get("task") or rec["payload"].get("task")
    if task != rec["payload"].get("task") or seg.get("ref") != rec["ref"]:
        raise ToolInputError("task_mismatch", "clip and requested movement disagree")
    clip = _clip(rec)
    sig = _signals(clip, task)
    use = _usable(sig["series"], task)
    base = [s for s in use if s["t"] < BASELINE_S]
    floors = {side: mean(s[side] for s in base) + 3 * sd([s[side] for s in base]) for side in ("R", "L")}
    floor = max(floors.values())
    out: dict[str, Any] = {"ref": rec["ref"], "task": task, "noise_floor": round(floor, 5),
                           "noise_floor_by_side": {k: round(v, 5) for k, v in floors.items()},
                           "intercanthal_px": round(sig["intercanthal_px"], 3),
                           "head_motion_removed": {
                               "max_rotation_deg": round(max(abs(h["rotation_deg"]) for h in sig["head"]), 3),
                               "max_translation_px": round(max(h["translation_px"] for h in sig["head"]), 2)},
                           "excluded_frames": sig["excluded"]}
    if not seg.get("phases"):
        out.update(peak={"R": None, "L": None}, asymmetry_index=None, status="unmeasurable",
                   reason="no movement above the noise floor")
    else:
        t0, t1 = seg["phases"]["peak"]
        pk = [s for s in use if t0 <= s["t"] <= t1]
        if len(pk) < 2:
            raise ToolInputError("insufficient_peak", "a single frame cannot establish peak excursion")
        peak = {side: sorted(s[side] for s in pk)[len(pk) // 2] for side in ("R", "L")}
        ai, status = asymmetry_index(peak["L"], peak["R"], floor)
        out.update(peak={k: round(v, 5) for k, v in peak.items()}, asymmetry_index=None if ai is None else round(ai, 4),
                   status=status, peak_frames=len(pk),
                   reason=None if status == "ok" else "movement too close to the noise floor to compare sides")
        if status == "ok" and min(peak.values()) <= floor:
            out.update(status="unmeasurable", asymmetry_index=None, reason="one side does not exceed the noise floor")
    traj = [{"t": s["t"], "R": None if s["R"] is None else round(s["R"], 5),
             "L": None if s["L"] is None else round(s["L"], 5)} for s in sig["series"]]
    out["trajectory_artifact"] = ctx.put_artifact("series", {"task": task, "fps": clip["fps"], "points": traj,
                                                             "phases": seg.get("phases"), "noise_floor": floor,
                                                             "label": "measured"})
    out["trajectory_preview"] = traj[::5]
    out["grading"] = "not assigned: clinical grading belongs to the reviewer"
    return out


def _motion_self_test() -> None:
    from ..synthetic import motion
    clip = motion.generate_clip(task="smile", seed=11, peak_R=0.12, peak_L=0.08, jitter_px=0.0)
    sig = _signals(clip, "smile")
    peak_frames = [s for s in sig["series"] if s["R"] is not None and 1.7 <= s["t"] <= 2.5]
    r = sorted(s["R"] for s in peak_frames)[len(peak_frames) // 2]
    l_ = sorted(s["L"] for s in peak_frames)[len(peak_frames) // 2]
    ai, status = asymmetry_index(l_, r, 0.01)
    assert status == "ok" and abs(ai - 0.20) < 0.01, (r, l_, ai)


def _segment_self_test() -> None:
    def clip(ref, seed, peak_r, peak_l):
        return {"ref": ref, "kind": "video", "event_at": "2026-11-28T10:05:00+08:00",
                "payload": {"task": "smile", "seed": seed, "peak_R": peak_r, "peak_L": peak_l}}
    moving, still = clip("SYN-T-V1", 11, 0.12, 0.08), clip("SYN-T-V2", 12, 0.0, 0.0)
    ctx = make_test_context([moving, still])
    out = motion_segment(ctx, {"artifact_ref": "SYN-T-V1"})
    ph = out["phases"]
    assert out["status"] == "segmented", out["status"]
    assert ph["baseline"][1] < ph["onset"][0] <= ph["onset"][1] <= ph["peak"][0] <= ph["peak"][1] <= ph["return"][1], ph
    out = motion_segment(ctx, {"artifact_ref": "SYN-T-V2"})
    assert out["status"] == "no movement above the noise floor" and out["phases"] == {}, out["status"]


def specs() -> list[ToolSpec]:
    task = {"enum": list(MOVERS)}
    return [
        ToolSpec(name="motion.segment", version="1.3.0", routes=["R4"],
                 description="Segment a standardized movement into baseline, onset, peak and return; mark dropped "
                             "frames and blinks.",
                 func=motion_segment, input_schema=obj({"artifact_ref": REF, "task": task}, ["artifact_ref"]),
                 output_schema=obj({"ref": REF, "task": {"type": "string"}, "fps": {"type": "integer"},
                                    "n_frames": {"type": "integer"}, "status": {"type": "string"},
                                    "phases": {"type": "object"}, "excluded_frames": {"type": "array"},
                                    "noise_floor": {"type": "number"}, "peak_signal": {"type": "number"}},
                                   ["status", "phases", "excluded_frames"]),
                 permitted_uses=["followup", "preop_review"], artifact_kinds=["video"], output_label="measured",
                 self_test=_segment_self_test, gpu_seconds=3.5, stop_conditions=["no movement above noise -> unmeasurable"]),
        ToolSpec(name="motion.measure", version="1.4.0", routes=["R4"],
                 description="Head-motion-corrected bilateral excursion (fraction of intercanthal distance), noise "
                             "floor and asymmetry index; no clinical grade.",
                 func=motion_measure,
                 input_schema=obj({"artifact_ref": REF, "segments": {"type": "object"}}, ["artifact_ref", "segments"]),
                 output_schema=obj({"ref": REF, "task": {"type": "string"}, "noise_floor": {"type": "number"},
                                    "peak": {"type": "object"}, "asymmetry_index": {"type": ["number", "null"]},
                                    "status": {"enum": ["ok", "unmeasurable"]}, "trajectory_artifact": {"type": ["string", "null"]}},
                                   ["peak", "asymmetry_index", "status"], extra=True),
                 permitted_uses=["followup", "preop_review"], artifact_kinds=["video"], output_label="measured",
                 self_test=_motion_self_test, gpu_seconds=2.0,
                 stop_conditions=["near noise floor -> unmeasurable", "one frame never suffices"]),
    ]
