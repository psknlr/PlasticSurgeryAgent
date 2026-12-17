"""Photo-to-twin from the command line.

    python -m plasticraft.twin run CAPTURE_DIR --out TWIN_DIR [--truth TRUTH_DIR] [--work WORK_DIR] [--refresh STAGE,...]
    python -m plasticraft.twin compare TWIN_DIR TWIN_DIR [TWIN_DIR ...] [--out compare.json]
    python -m plasticraft.twin fetch-models
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m plasticraft.twin", description="metric face twins from phone photographs")
    sub = ap.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run", help="reconstruct a twin from a capture directory")
    run.add_argument("capture", type=Path)
    run.add_argument("--out", type=Path, required=True)
    run.add_argument("--work", type=Path, help="where stage results are cached (default OUT/_work)")
    run.add_argument("--truth", type=Path, help="bench ground truth, for accuracy against the true surface")
    run.add_argument("--apex-consensus", action="store_true",
                     help="experimental bilateral profile constraint on inferred apex vertices only")
    run.add_argument("--hold-landmarks", action="store_true",
                     help="experimental: hold each vertex's place along the fitted surface to the landmarks' own "
                          "placement (steadier distances between repeat captures, a little less surface accuracy)")
    run.add_argument("--refresh", default="", help="stages to recompute, comma-separated")
    cmp = sub.add_parser("compare", help="the spread between repeat twins of one face (same visit)")
    cmp.add_argument("twins", type=Path, nargs="+", help="twin directories (each holds twin.ply)")
    cmp.add_argument("--out", type=Path, help="write the full comparison here as JSON")
    sub.add_parser("fetch-models", help="download and verify the pinned model files")
    a = ap.parse_args(argv)
    if a.cmd == "compare":
        from . import export, qa
        if len(a.twins) < 2:
            ap.error("compare needs at least two twins")
        twins = []
        for d in a.twins:
            path = d / "twin.ply"
            report = json.loads((d / "twin.json").read_text())
            if (hashlib.sha256(path.read_bytes()).hexdigest() != report["files"]["twin.ply"]
                    or report["units"].get("ply") != "millimetres"):
                ap.error(f"{d}: inconsistent PLY digest or units")
            if report.get("subject", {}).get("synthetic") is not True and "camera_coverage" not in report["qa"]:
                ap.error(f"{d}: recompute training camera coverage before comparing real captures")
            facts = report["grade"]["facts"]
            checked = qa.grade(report["qa"]["scale_check"], report["qa"]["holdouts"],
                               facts["measured_fraction"], facts["registered_fraction"],
                               coverage=report["qa"].get("camera_coverage"))
            if checked["grade"] != report["grade"]["grade"] or report["grade"] != report["qa"]["grade"]:
                ap.error(f"{d}: inconsistent or outdated quality grade")
            twins.append({"name": d.name, "grade": checked, "apex_evidence": report["qa"].get("apex_evidence", {}),
                          **export.read_ply(path)})
        res = qa.repeatability(twins)
        if a.out:
            a.out.write_text(json.dumps(res, indent=1))
        print(json.dumps({"surface_mm": res["surface_mm"]["median_of_pair_medians"], "vertex_mm": res["vertex_mm"],
                          "scale_spread_percent": res["scale_spread_percent"],
                          "clinical_sd_mm": {k: v["sd"] for k, v in res["clinical_distances_mm"].items()}}, indent=1))
        return 0
    if a.cmd == "fetch-models":
        from . import models
        for p in models.fetch():
            print(p)
        return 0
    from . import pipeline
    r = pipeline.Run(a.capture, a.out, a.work, a.truth, apex_consensus=a.apex_consensus, hold_landmarks=a.hold_landmarks,
                     refresh=tuple(x for x in a.refresh.split(",") if x))
    m = pipeline.run(r)
    print(json.dumps({"grade": m["grade"], "scale_check": m["scale"]["check"],
                      "bench": m["qa"].get("bench", {}).get("accuracy_mm")}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
