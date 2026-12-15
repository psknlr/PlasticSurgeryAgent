"""Research-pathway tools: R3 digital twin and R5 breast surface analysis.

These run in isolated compute in a deployment (``isolation='isolated_compute'``) and their
outputs carry the simulation label where they are simulations. Predictions are locked (a
digest stored before any outcome data is read) so calibration cannot be tuned to the answer.
"""

from __future__ import annotations

import math
from typing import Any

from ..geometry import dist, surface_metrics
from ..schema import REF, TS, obj
from ..synthetic import meshes
from ..util import digest, parse_ts, percentile
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

NUM = {"type": "number"}
NUM_OR_NULL = {"type": ["number", "null"]}
STR = {"type": "string"}
RESEARCH = ["simulation_research"]

CALIBRATION_LIMITS = {"mean_surface_distance": 1.0, "hausdorff_95": 2.0, "landmark_error_mean": 2.0}


def _scan(ctx: ToolContext, ref: str) -> dict:
    rec = ctx.record(ref, kinds=["mesh", "scan"])
    m = rec.get("meta") or {}
    if m.get("units") != "mm" or not m.get("scale_verified"):
        raise ToolInputError("uncalibrated_scan", f"{ref}: scan units or scale not verified; absolute geometry withheld")
    return rec


def _round_pts(pts, nd=3):
    return [[round(c, nd) for c in p] for p in pts]


# ----------------------------------------------------------------------------------------
# R3 digital twin
# ----------------------------------------------------------------------------------------

def _reference_surface(rec: dict) -> list:
    pts = rec.get("payload", {}).get("surface")
    grid = meshes.twin_nodes()
    if not isinstance(pts, list) or len(pts) != len(grid):
        raise ToolInputError("grid_mismatch", "register the scan on the study grid before simulation")
    for point, (x, y) in zip(pts, grid):
        if not (isinstance(point, (tuple, list)) and len(point) == 3
                and all(type(t) in (int, float) and math.isfinite(t) for t in point)
                and math.hypot(point[0] - x, point[1] - y) <= 1e-4):
            raise ToolInputError("grid_mismatch", "expected finite xyz in the registered study grid order")
    return pts


def twin_geometry(ctx: ToolContext, inputs: dict) -> dict:
    rec = _scan(ctx, inputs["artifact_ref"])
    pts = _reference_surface(rec)
    xs, ys, zs = [p[0] for p in pts], [p[1] for p in pts], [p[2] for p in pts]
    art = ctx.put_artifact("mesh", {"vertices": _round_pts(pts), "triangles": meshes.twin_triangles(),
                                    "fields": {"height_mm": [round(z, 3) for z in zs]}, "units": "mm",
                                    "label": "measured", "title": "Pre-operative cheek surface"})
    return {"ref": rec["ref"], "units": "mm", "nodes": len(pts), "triangles": len(meshes.twin_triangles()),
            "bbox": [[min(xs), min(ys), round(min(zs), 3)], [max(xs), max(ys), round(max(zs), 3)]],
            "planned_excision": rec["payload"].get("planned_excision"), "landmarks": rec["payload"].get("landmarks"),
            "mesh_digest": digest(pts), "mesh_artifact": art}


def _scenario_metrics(sol: dict) -> dict:
    return {"lid_margin_down_mm": round(sol["lid_margin_down_mm"], 3),
            "ectropion_flag": sol["lid_margin_down_mm"] > meshes.ECTROPION_THRESHOLD_MM,
            "max_strain": round(sol["max_strain"], 4), "max_strain_at_mm": sol["max_strain_at"],
            "converged": sol["converged"], "iterations": sol["iterations"],
            "final_residual": sol["final_residual"], "tension_vector": sol["tension_vector"]}


def twin_simulate(ctx: ToolContext, inputs: dict) -> dict:
    rec = _scan(ctx, inputs["artifact_ref"])
    if parse_ts(rec["event_at"]) >= parse_ts(inputs["procedure_at"]):
        raise ToolInputError("post_operative_input", "post-operative data cannot inform a prediction")
    exc = rec["payload"].get("planned_excision") or {}
    base = {"defect_center": tuple(exc.get("center", (5.0, 2.0))), "defect_radius": float(exc.get("radius_mm", 8.0)),
            **(inputs.get("params") or {})}
    reference = _reference_surface(rec)
    results, predictions, solutions = [], {}, {}
    for sc in inputs["scenarios"]:
        if sc not in meshes.TWIN_SCENARIOS:
            raise ToolInputError("unknown_scenario", f"scenario {sc} is not defined")
        sol = meshes.solve_closure(sc, params=base, reference_surface=reference)
        if not sol["converged"]:
            raise ToolInputError("solver_failed", "non-converged closure simulation withheld")
        solutions[sc] = sol
        hist = sol["residual_history"]
        art = ctx.put_artifact("mesh", {
            "vertices": _round_pts(sol["surface"]), "triangles": meshes.twin_triangles(),
            "fields": {"strain": [round(s, 4) for s in sol["strain"]],
                       "displacement_mm": [round(math.hypot(a, b), 3) for a, b in zip(sol["ux"], sol["uy"])],
                       "vertical_mm": [round(b, 3) for b in sol["uy"]]},
            "units": "mm", "label": "simulation", "title": f"Scenario {sc}: {meshes.TWIN_SCENARIOS[sc]['name']}"})
        predictions[sc] = {"surface": _round_pts(sol["surface"]),
                           "landmarks": {k: [round(c, 3) for c in v] for k, v in sol["landmarks"].items()}}
        results.append({"scenario": sc, "name": meshes.TWIN_SCENARIOS[sc]["name"], **_scenario_metrics(sol),
                        "residual_history": hist[:: max(1, len(hist) // 40)], "mesh_artifact": art,
                        "label": "simulation"})
    diff = None
    if "A" in solutions and "B" in solutions:
        diff = ctx.put_artifact("mesh", {
            "vertices": _round_pts(reference),
            "triangles": meshes.twin_triangles(),
            "fields": {"strain_B_minus_A": [round(b - a, 4) for a, b in zip(solutions["A"]["strain"], solutions["B"]["strain"])]},
            "units": "mm", "label": "simulation", "diverging": True, "title": "Strain difference (B − A)"})
    pred_art = ctx.put_artifact("prediction", predictions)
    lock = {"lock_id": f"LOCK-{ctx.run_id}-r{ctx.revision}", "digest": digest(predictions), "artifact_id": pred_art,
            "locked_at": ctx.now(), "scenarios": list(inputs["scenarios"]), "mesh_digest": digest(reference),
            "procedure_at": inputs["procedure_at"]}
    return {"ref": rec["ref"], "results": results, "difference_artifact": diff, "prediction_lock": lock,
            "assumptions": ["Teaching simulation: in-plane membrane on a registered height field, fixed depth",
                            "lower-eyelid margin is a free edge; canthi anchored",
                            "lid laxity lowers stiffness near the margin",
                            f"review flag when the lid margin moves down by more than {meshes.ECTROPION_THRESHOLD_MM} mm"],
            "label": "simulation"}


def twin_sensitivity(ctx: ToolContext, inputs: dict) -> dict:
    rec = _scan(ctx, inputs["artifact_ref"])
    if parse_ts(rec["event_at"]) >= parse_ts(inputs["procedure_at"]):
        raise ToolInputError("post_operative_input", "post-operative data cannot inform a prediction")
    exc = rec["payload"].get("planned_excision") or {}
    center = tuple(exc.get("center", (5.0, 2.0)))
    reference = _reference_surface(rec)
    out = []
    for sc in inputs["scenarios"]:
        runs = []
        for lax in inputs.get("lid_laxity", [0.3, 0.5, 0.7]):
            for rad in inputs.get("defect_radius", [7.0, 8.0, 9.0]):
                sol = meshes.solve_closure(sc, reference_surface=reference,
                                           params={"lid_laxity": lax, "defect_radius": rad, "defect_center": center})
                runs.append({"lid_laxity": lax, "defect_radius": rad, **_scenario_metrics(sol)})
        lids = [r["lid_margin_down_mm"] for r in runs]
        flags = {r["ectropion_flag"] for r in runs}
        failures = sum(1 for r in runs if not r["converged"])
        out.append({"scenario": sc, "runs": runs, "lid_margin_down_mm_range": [min(lids), max(lids)],
                    "max_strain_range": [min(r["max_strain"] for r in runs), max(r["max_strain"] for r in runs)],
                    "flag_stable": len(flags) == 1, "flag": flags.pop() if len(flags) == 1 else None,
                    "solver_failure_rate": round(failures / len(runs), 4), "n_runs": len(runs)})
    return {"ref": rec["ref"], "scenarios": out, "label": "simulation"}


def twin_calibrate(ctx: ToolContext, inputs: dict) -> dict:
    lock = inputs["prediction_lock"]
    preds = ctx.get_artifact(lock["artifact_id"])
    if preds is None or digest(preds) != lock["digest"]:
        raise ToolInputError("lock_mismatch", "locked predictions are missing or were changed after locking")
    obs_rec = _scan(ctx, inputs["observed_ref"])
    if parse_ts(lock["locked_at"]) > parse_ts(ctx.now()):
        raise ToolInputError("lock_time", "prediction lock is later than calibration")
    sc = inputs.get("scenario", "A")
    if sc not in preds:
        raise ToolInputError("unknown_scenario", f"scenario {sc} was not part of the locked predictions")
    pred = preds[sc]
    if parse_ts(obs_rec["event_at"]) <= parse_ts(lock["procedure_at"]):
        raise ToolInputError("observation_time", "calibration requires a postoperative observation")
    obs_pts = obs_rec["payload"]["surface"]
    if len(obs_pts) != len(pred["surface"]):
        raise ToolInputError("grid_mismatch", "calibration requires corresponding scan nodes")
    pred_pts = [tuple(p) for p in pred["surface"]]
    sm = surface_metrics(pred_pts, [tuple(p) for p in obs_pts], {k: tuple(v) for k, v in pred["landmarks"].items()},
                         {k: tuple(v) for k, v in (obs_rec["payload"].get("landmarks") or {}).items()})
    errs = [dist(a, b) for a, b in zip(pred_pts, obs_pts)]
    art = ctx.put_artifact("mesh", {"vertices": _round_pts(obs_pts), "triangles": meshes.twin_triangles(),
                                    "fields": {"error_mm": [round(e, 3) for e in errs]}, "units": "mm",
                                    "label": "measured", "title": f"Prediction error map (scenario {sc})"})
    checks = {k: {"value": round(sm[k], 3), "limit": lim, "ok": sm[k] <= lim}
              for k, lim in CALIBRATION_LIMITS.items() if sm.get(k) is not None}
    return {"scenario": sc, "observed_ref": obs_rec["ref"], "lock_id": lock["lock_id"], "lock_verified": True,
            "metrics": {k: round(v, 4) for k, v in sm.items() if v is not None}, "checks": checks,
            "within_tolerance": all(c["ok"] for c in checks.values()), "error_artifact": art,
            "error_p95_mm": round(percentile(errs, 95) or 0, 3)}


def _refused(fn, ctx: ToolContext, inputs: dict, code: str) -> None:
    try:
        fn(ctx, inputs)
    except ToolInputError as exc:
        assert exc.code == code, (exc.code, code)
    else:
        raise AssertionError(f"expected refusal {code}")


def _twin_scan(ref: str = "SYN-T-S1", event_at: str = "2026-08-14T10:00:00+08:00", surface=None, landmarks=None,
               **meta) -> dict:
    return {"ref": ref, "kind": "mesh", "event_at": event_at,
            "meta": {"units": "mm", "scale_verified": True, **meta},
            "payload": {"surface": surface or [(x, y, meshes.cheek_height(x, y)) for x, y in meshes.twin_nodes()],
                        "planned_excision": {"center": [5.0, 2.0], "radius_mm": 8.0}, "landmarks": landmarks or {}}}


def _geometry_self_test() -> None:
    ctx = make_test_context([_twin_scan(), _twin_scan("SYN-T-S2", units="px", scale_verified=False)])
    out = twin_geometry(ctx, {"artifact_ref": "SYN-T-S1"})
    assert out["units"] == "mm" and out["nodes"] == len(meshes.twin_nodes()), out
    assert out["mesh_digest"] == twin_geometry(ctx, {"artifact_ref": "SYN-T-S1"})["mesh_digest"]
    _refused(twin_geometry, ctx, {"artifact_ref": "SYN-T-S2"}, "uncalibrated_scan")


def _sensitivity_self_test() -> None:
    ctx = make_test_context([_twin_scan()])
    out = twin_sensitivity(ctx, {"artifact_ref": "SYN-T-S1", "procedure_at": "2026-08-20T09:00:00+08:00",
                                 "scenarios": ["A"], "lid_laxity": [0.3, 0.7], "defect_radius": [8.0]})
    sc = out["scenarios"][0]
    lo, hi = sc["lid_margin_down_mm_range"]
    assert sc["n_runs"] == 2 and sc["solver_failure_rate"] == 0.0 and lo < hi, sc  # laxity moves the lid margin
    _refused(twin_sensitivity, ctx, {"artifact_ref": "SYN-T-S1", "procedure_at": "2026-08-01T09:00:00+08:00",
                                     "scenarios": ["A"]}, "post_operative_input")


def _calibrate_self_test() -> None:
    # An outcome identical to the locked prediction must calibrate perfectly; a changed lock must be refused.
    sim = {"artifact_ref": "SYN-T-S1", "procedure_at": "2026-08-20T09:00:00+08:00", "scenarios": ["A"]}
    first = make_test_context([_twin_scan()])
    pred = first.get_artifact(twin_simulate(first, sim)["prediction_lock"]["artifact_id"])["A"]
    observed = _twin_scan("SYN-T-S9", "2026-11-20T10:00:00+08:00", surface=pred["surface"], landmarks=pred["landmarks"])
    ctx = make_test_context([_twin_scan(), observed])
    lock = twin_simulate(ctx, sim)["prediction_lock"]
    out = twin_calibrate(ctx, {"prediction_lock": lock, "observed_ref": "SYN-T-S9", "scenario": "A"})
    assert out["lock_verified"] and out["within_tolerance"] and out["metrics"]["hausdorff_95"] == 0.0, out["metrics"]
    _refused(twin_calibrate, ctx, {"prediction_lock": {**lock, "digest": "sha256:" + "0" * 64},
                                   "observed_ref": "SYN-T-S9"}, "lock_mismatch")


def _twin_self_test() -> None:
    sol_a = meshes.solve_closure("A")
    sol_b = meshes.solve_closure("B")
    assert sol_a["converged"] and sol_b["converged"]
    assert sol_b["lid_margin_down_mm"] > sol_a["lid_margin_down_mm"], "vertical vector must pull the lid more"
    sm = surface_metrics(sol_a["surface"], sol_a["surface"])
    assert sm["hausdorff_95"] == 0.0


# ----------------------------------------------------------------------------------------
# R5 breast
# ----------------------------------------------------------------------------------------

def _lstsq(rows: list[list[float]], ys: list[float]) -> list[float]:
    """Normal equations with Gaussian elimination (small systems)."""
    k = len(rows[0])
    A = [[0.0] * k for _ in range(k)]
    b = [0.0] * k
    for r, y in zip(rows, ys):
        for i in range(k):
            b[i] += r[i] * y
            for j in range(k):
                A[i][j] += r[i] * r[j]
    for i in range(k):
        piv = max(range(i, k), key=lambda q: abs(A[q][i]))
        A[i], A[piv] = A[piv], A[i]
        b[i], b[piv] = b[piv], b[i]
        for q in range(i + 1, k):
            f = A[q][i] / A[i][i]
            for j in range(i, k):
                A[q][j] -= f * A[i][j]
            b[q] -= f * b[i]
    x = [0.0] * k
    for i in reversed(range(k)):
        x[i] = (b[i] - sum(A[i][j] * x[j] for j in range(i + 1, k))) / A[i][i]
    return x


def analyse_torso(points: list, grid: dict, *, scale_verified: bool, sternal_notch=None,
                  nipples: dict | None = None) -> dict[str, Any]:
    """Relative breast-surface measures. Annotated nipple landmarks are used when present."""
    h = grid["h"]

    def in_band(p, side):
        return (p[0] < -30 if side == "R" else p[0] > 30) and -130 < p[1] < 40

    def fit_baseline(nips):
        far = [p for p in points if all(dist(p[:2], q[:2]) > 115 for q in nips.values())]
        c = _lstsq([[1.0, p[0] ** 2, p[1] ** 2, p[1], p[0]] for p in far], [p[2] for p in far])
        return c, (lambda x, y: c[0] + c[1] * x * x + c[2] * y * y + c[3] * y + c[4] * x)

    # 1) rough nipples (highest points), 2) baseline away from them, 3) nipples as the apex of
    # height above the chest wall, 4) baseline refit around the refined nipples.
    nip = {s: max((p for p in points if in_band(p, s)), key=lambda p: p[2]) for s in ("R", "L")}
    for _ in range(2):
        coef, base = fit_baseline(nip)
        nip = {s: max((p for p in points if in_band(p, s)), key=lambda p: p[2] - base(p[0], p[1])) for s in ("R", "L")}
    nipple_source = "apex of height above the fitted chest wall (estimate)"
    if nipples:
        nip = {s: tuple(nipples[s]) for s in ("R", "L")}
        nipple_source = "annotated scan landmarks"
    coef, base = fit_baseline(nip)
    hb = [p[2] - base(p[0], p[1]) for p in points]
    ind = dist(nip["R"], nip["L"])
    out: dict[str, Any] = {"nipples": {k: [round(c, 2) for c in v] for k, v in nip.items()},
                           "inter_nipple_distance": round(ind, 2), "nipple_source": nipple_source,
                           "baseline_coefficients": [round(c, 6) for c in coef]}
    sides = {}
    for side in ("R", "L"):
        n0 = nip[side]
        proj = max(hv for p, hv in zip(points, hb) if dist(p[:2], n0[:2]) < 40)
        vols = []
        for tau in (2.0, 4.0, 6.0):
            v = sum(hv * h * h for p, hv in zip(points, hb)
                    if hv > tau and dist(p[:2], n0[:2]) < 140 and ((p[0] < 0) == (side == "R")))
            vols.append(v / 1000.0)
        med = sorted(vols)[1]
        spread = (max(vols) - min(vols)) / med if med else float("inf")
        stable = spread <= 0.10
        sides[side] = {"projection_mm": round(proj, 2) if scale_verified else None, "projection_rel": proj / ind,
                       "volume_candidates_ml": [round(v, 1) for v in vols], "boundary_spread": round(spread, 4),
                       "boundary_stable": stable,
                       "volume_ml": round(med, 1) if (stable and scale_verified) else None,
                       "volume_withheld_reason": None if (stable and scale_verified) else (
                           "breast boundary unstable across fold thresholds" if not stable else "scale not verified")}
    out["sides"] = sides
    rel = {"projection_ratio_L_to_R": round(sides["L"]["projection_rel"] / sides["R"]["projection_rel"], 4),
           "nipple_height_difference_rel": round((nip["L"][1] - nip["R"][1]) / ind, 4)}
    if sternal_notch is not None:
        snr, snl = dist(sternal_notch, nip["R"]), dist(sternal_notch, nip["L"])
        rel["sn_nipple_ratio_L_to_R"] = round(snl / snr, 4)
        if scale_verified:
            out["sn_nipple_mm"] = {"R": round(snr, 1), "L": round(snl, 1)}
    out["relative"] = rel
    # 3) mirror symmetry map on the grid (x -> -x)
    nx = grid["nx"]
    diffs, field = [], []
    for idx, p in enumerate(points):
        i, j = idx % nx, idx // nx
        mirror = j * nx + (nx - 1 - i)
        d = hb[idx] - hb[mirror]
        field.append(round(d, 3))
        if abs(p[0]) > 20 and -150 < p[1] < 60:
            diffs.append(d)
    out["symmetry_rms_rel"] = round(math.sqrt(sum(d * d for d in diffs) / len(diffs)) / ind, 5)
    out["_symmetry_field"] = field
    out["_breast_height"] = [round(v, 3) for v in hb]
    return out


def breast_surface(ctx: ToolContext, inputs: dict) -> dict:
    rec = ctx.record(inputs["artifact_ref"], kinds=["mesh", "scan"])
    m = rec.get("meta") or {}
    scale_ok = m.get("units") == "mm" and bool(m.get("scale_verified"))
    lms = rec["payload"].get("landmarks") or {}
    nips = {"R": lms["nipple_R"], "L": lms["nipple_L"]} if lms.get("nipple_R") and lms.get("nipple_L") else None
    res = analyse_torso(rec["payload"]["surface"], m.get("grid") or meshes.TORSO_GRID, scale_verified=scale_ok,
                        sternal_notch=lms.get("sternal_notch"), nipples=nips)
    art = ctx.put_artifact("mesh", {"vertices": _round_pts(rec["payload"]["surface"], 2),
                                    "triangles": meshes.torso_triangles(m.get("grid")),
                                    "fields": {"symmetry_mm": res.pop("_symmetry_field"),
                                               "breast_height_mm": res.pop("_breast_height")},
                                    "units": "mm" if scale_ok else "scan units", "label": "measured", "diverging_field":
                                    "symmetry_mm", "title": "Torso surface and mirror-symmetry map"})
    res.update({"ref": rec["ref"], "scale_verified": scale_ok, "mesh_artifact": art,
                "notes": ["relative measures are normalised by the inter-nipple distance",
                          "patient-reported outcomes (BREAST-Q) are analysed separately"]})
    if not scale_ok:
        res["inter_nipple_distance"] = None
    return res


def breast_simulate(ctx: ToolContext, inputs: dict) -> dict:
    rec = _scan(ctx, inputs["artifact_ref"])
    sc = inputs["scenario"]
    if sc.get("side") not in ("L", "R"):
        raise ToolInputError("side_required", "select the simulated side explicitly")
    if sc.get("type") != "fat_graft":
        raise ToolInputError("unsupported_scenario", "only constrained fat-graft scenarios are available")
    vol = float(sc["volume_ml"])
    if not (10 <= vol <= 150):
        raise ToolInputError("out_of_range", "volume outside the demonstration range (10-150 mL)")
    m = rec.get("meta") or {}
    grid = m.get("grid") or meshes.TORSO_GRID
    lms = rec["payload"].get("landmarks") or {}
    nips = {"R": lms["nipple_R"], "L": lms["nipple_L"]} if lms.get("nipple_R") and lms.get("nipple_L") else None
    base = analyse_torso(rec["payload"]["surface"], grid, scale_verified=True, nipples=nips)
    nip = base["nipples"][sc.get("side", "L")]
    sigma = 35.0
    height = vol * 1000.0 / (math.pi * sigma * sigma)
    cy = nip[1] + (35.0 if sc.get("region", "upper_pole") == "upper_pole" else -25.0)
    pts = [(x, y, z + height * math.exp(-(((x - nip[0]) ** 2 + (y - cy) ** 2) / (sigma * sigma))))
           for x, y, z in rec["payload"]["surface"]]
    after = analyse_torso(pts, grid, scale_verified=True, nipples=nips)
    art = ctx.put_artifact("mesh", {"vertices": _round_pts(pts, 2), "triangles": meshes.torso_triangles(grid),
                                    "fields": {"symmetry_mm": after.pop("_symmetry_field")}, "units": "mm",
                                    "label": "simulation", "diverging_field": "symmetry_mm",
                                    "title": f"SYNTHETIC simulation: {vol:.0f} mL {sc.get('region', 'upper_pole')}"})
    after.pop("_breast_height", None)
    base.pop("_symmetry_field", None)
    base.pop("_breast_height", None)
    return {"ref": rec["ref"], "scenario": sc, "label": "simulation", "synthetic_volume_ml": vol,
            "before": {"projection_ratio_L_to_R": base["relative"]["projection_ratio_L_to_R"],
                       "symmetry_rms_rel": base["symmetry_rms_rel"]},
            "after": {"projection_ratio_L_to_R": after["relative"]["projection_ratio_L_to_R"],
                      "symmetry_rms_rel": after["symmetry_rms_rel"]},
            "mesh_artifact": art,
            "disclaimer": "Synthetic, constrained simulation for discussion. It is not a predicted result, does not "
                          "recommend an implant or volume, and must not be stored as a measurement."}


def _breast_sim_self_test() -> None:
    t = meshes.torso_surface()
    rec = {"ref": "SYN-T-T1", "kind": "mesh", "event_at": "2026-11-18T14:00:00+08:00",
           "meta": {"units": "mm", "scale_verified": True, "grid": meshes.TORSO_GRID},
           "payload": {"surface": t["points"], "landmarks": {"nipple_R": t["nipples"]["R"], "nipple_L": t["nipples"]["L"]}}}
    ctx = make_test_context([rec])
    out = breast_simulate(ctx, {"artifact_ref": "SYN-T-T1",
                                "scenario": {"type": "fat_graft", "side": "L", "volume_ml": 80, "region": "upper_pole"}})
    assert out["label"] == "simulation" and "not a predicted result" in out["disclaimer"], out
    assert out["after"]["projection_ratio_L_to_R"] > out["before"]["projection_ratio_L_to_R"], (out["before"], out["after"])
    _refused(breast_simulate, ctx, {"artifact_ref": "SYN-T-T1", "scenario": {"type": "fat_graft", "side": "L",
                                                                           "volume_ml": 400}}, "out_of_range")
    _refused(breast_simulate, ctx, {"artifact_ref": "SYN-T-T1", "scenario": {"type": "implant", "side": "L",
                                                                           "volume_ml": 300}}, "unsupported_scenario")


def _breast_self_test() -> None:
    t = meshes.torso_surface()
    res = analyse_torso(t["points"], t["grid"], scale_verified=True, sternal_notch=t["sternal_notch"],
                        nipples=t["nipples"])
    assert res["sides"]["R"]["boundary_stable"] is True, res["sides"]["R"]
    assert res["sides"]["L"]["boundary_stable"] is False, res["sides"]["L"]
    assert 0.75 < res["relative"]["projection_ratio_L_to_R"] < 0.95, res["relative"]


# ----------------------------------------------------------------------------------------
# specs
# ----------------------------------------------------------------------------------------

def specs() -> list[ToolSpec]:
    lock_schema = obj({"lock_id": STR, "digest": STR, "artifact_id": {"type": ["string", "null"]}, "locked_at": TS,
                       "scenarios": {"type": "array"}, "mesh_digest": STR, "procedure_at": TS},
                      ["lock_id", "digest", "artifact_id", "locked_at", "mesh_digest", "procedure_at"])
    scen = {"type": "array", "items": {"enum": list(meshes.TWIN_SCENARIOS)}, "minItems": 1, "maxItems": 4,
            "uniqueItems": True}
    return [
        ToolSpec(name="twin.geometry", version="0.9.4", routes=["R3"],
                 description="Load a calibrated surface scan as a versioned mesh with landmarks and planned excision.",
                 func=twin_geometry, input_schema=obj({"artifact_ref": REF}, ["artifact_ref"]),
                 output_schema=obj({"ref": REF, "units": STR, "nodes": {"type": "integer"}, "triangles": {"type": "integer"},
                                    "bbox": {"type": "array"}, "planned_excision": {"type": ["object", "null"]},
                                    "landmarks": {"type": ["object", "null"]}, "mesh_digest": STR,
                                    "mesh_artifact": {"type": ["string", "null"]}}, ["ref", "units", "nodes", "mesh_digest"]),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="measured",
                 self_test=_geometry_self_test, stop_conditions=["uncalibrated scan -> stop"]),
        ToolSpec(name="twin.simulate", version="0.10.0", routes=["R3"],
                 description="Solve closure scenarios on the pre-operative geometry; lock predictions before any "
                             "outcome data is read.",
                 func=twin_simulate,
                 input_schema=obj({"artifact_ref": REF, "procedure_at": TS, "scenarios": scen,
                                   "params": obj({"lid_laxity": {"type": "number", "minimum": 0, "maximum": 0.9}})},
                                  ["artifact_ref", "procedure_at", "scenarios"]),
                 output_schema=obj({"ref": REF, "results": {"type": "array"}, "difference_artifact": {"type": ["string", "null"]},
                                    "prediction_lock": lock_schema, "assumptions": {"type": "array"}, "label": {"const": "simulation"}},
                                   ["results", "prediction_lock", "label"]),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="simulation",
                 self_test=_twin_self_test, gpu_seconds=12.0,
                 stop_conditions=["solver not converged -> REVIEW_REQUIRED", "post-operative input -> refuse"]),
        ToolSpec(name="twin.sensitivity", version="0.10.0", routes=["R3"],
                 description="Sweep lid laxity and defect radius; report ranges, flag stability and solver failure rate.",
                 func=twin_sensitivity,
                 input_schema=obj({"artifact_ref": REF, "procedure_at": TS, "scenarios": scen,
                                   "lid_laxity": {"type": "array", "items": NUM, "maxItems": 5},
                                   "defect_radius": {"type": "array", "items": NUM, "maxItems": 5}},
                                  ["artifact_ref", "procedure_at", "scenarios"]),
                 output_schema=obj({"ref": REF, "scenarios": {"type": "array"}, "label": {"const": "simulation"}},
                                   ["scenarios", "label"]),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="simulation", gpu_seconds=30.0,
                 self_test=_sensitivity_self_test, stop_conditions=["unstable classification -> REVIEW_REQUIRED"]),
        ToolSpec(name="twin.calibrate", version="0.10.0", routes=["R3"],
                 description="Compare locked predictions with the observed post-operative surface: mean surface "
                             "distance, 95th-percentile Hausdorff, landmark error.",
                 func=twin_calibrate,
                 input_schema=obj({"prediction_lock": lock_schema, "observed_ref": REF, "scenario": STR},
                                  ["prediction_lock", "observed_ref"]),
                 output_schema=obj({"scenario": STR, "observed_ref": REF, "lock_id": STR, "lock_verified": {"const": True},
                                    "metrics": {"type": "object"}, "checks": {"type": "object"},
                                    "within_tolerance": {"type": "boolean"}, "error_artifact": {"type": ["string", "null"]},
                                    "error_p95_mm": NUM}, ["metrics", "checks", "within_tolerance", "lock_verified"]),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="measured", gpu_seconds=4.0,
                 self_test=_calibrate_self_test,
                 stop_conditions=["lock mismatch -> stop", "outside tolerance -> REVIEW_REQUIRED"]),
        ToolSpec(name="breast.surface", version="1.1.0", routes=["R5"],
                 description="Surface measures relative to the inter-nipple distance, mirror-symmetry map, volumes only "
                             "when the breast boundary is stable and scale verified.",
                 func=breast_surface, input_schema=obj({"artifact_ref": REF}, ["artifact_ref"]),
                 output_schema=obj({"ref": REF, "nipples": {"type": "object"}, "inter_nipple_distance": NUM_OR_NULL,
                                    "sides": {"type": "object"}, "relative": {"type": "object"},
                                    "symmetry_rms_rel": NUM, "scale_verified": {"type": "boolean"},
                                    "mesh_artifact": {"type": ["string", "null"]}}, ["sides", "relative", "scale_verified"],
                                   extra=True),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="measured",
                 self_test=_breast_self_test, gpu_seconds=3.0,
                 stop_conditions=["unstable boundary -> volume withheld", "no scale -> relative shape only"]),
        ToolSpec(name="breast.simulate", version="0.8.0", routes=["R5"],
                 description="Constrained synthetic shape simulation (explicit side and volume within a demonstration range).",
                 func=breast_simulate,
                 input_schema=obj({"artifact_ref": REF, "scenario": obj({"type": {"enum": ["fat_graft"]},
                                                                         "side": {"enum": ["L", "R"]},
                                                                         "volume_ml": NUM,
                                                                         "region": {"enum": ["upper_pole", "lower_pole"]}},
                                                                        ["type", "side", "volume_ml"])},
                                  ["artifact_ref", "scenario"]),
                 output_schema=obj({"ref": REF, "scenario": {"type": "object"}, "label": {"const": "simulation"},
                                    "synthetic_volume_ml": NUM, "before": {"type": "object"}, "after": {"type": "object"},
                                    "mesh_artifact": {"type": ["string", "null"]}, "disclaimer": STR},
                                   ["label", "before", "after", "disclaimer"]),
                 permitted_uses=RESEARCH, artifact_kinds=["mesh", "scan"], output_label="simulation", gpu_seconds=6.0,
                 self_test=_breast_sim_self_test, stop_conditions=["volume outside the demonstration range -> refuse"]),
    ]


ISOLATED_TOOLS = {"twin.geometry", "twin.simulate", "twin.sensitivity", "twin.calibrate", "breast.surface",
                  "breast.simulate"}
