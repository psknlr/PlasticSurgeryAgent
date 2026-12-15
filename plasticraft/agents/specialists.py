"""Specialists R1–R7: turn tool results into proposed findings, limits, gaps and alerts.

Specialists return *proposed* findings with their sources, error estimates and limits. They
never publish: the independent reviewer checks every claim against the frozen inputs, and
the report writer may only use what the reviewer supported.
"""

from __future__ import annotations

from typing import Optional

from ..domain import DataLabel, new_claim
from ..util import parse_ts
from .pipelines import BranchView

# measure -> (clinician label, patient phrase, word when it decreases, word when it increases)
R1_MEASURES: dict[str, tuple[str, str, str, str]] = {
    "alar_width": ("Alar base width", "the width of the base of your nose", "narrower", "wider"),
    "intercanthal_width": ("Intercanthal width", "the distance between the inner corners of your eyes",
                           "smaller", "larger"),
    "alar_intercanthal_ratio": ("Alar/intercanthal ratio", "the width of your nose compared with the distance "
                                "between your eyes", "smaller", "larger"),
    "tip_deviation_ratio": ("Signed tip offset from the midline (/intercanthal width)", "how far the tip of your nose "
                            "sits from the middle of your face", "smaller", "larger"),
    "nasolabial_angle": ("Nasolabial angle", "the angle between your nose and upper lip", "smaller", "larger"),
    "nasofrontal_angle": ("Nasofrontal angle", "the angle between your forehead and nose", "smaller", "larger"),
    "goode_ratio": ("Goode tip-projection ratio (2D)", "the tip projection relative to nasal length", "smaller", "greater"),
    "dorsal_hump_ratio": ("Signed dorsal offset (/dorsal length)", "the offset on the bridge of your nose", "smaller", "larger"),
    "dorsal_hump_height": ("Signed dorsal offset", "the offset on the bridge of your nose", "smaller", "larger"),
    "nostril_area_asymmetry": ("Nostril area asymmetry", "the difference in size between your nostrils",
                               "smaller", "larger"),
    "columella_deviation": ("Signed columella deviation", "the tilt of the strip between your nostrils", "smaller", "larger"),
    "tip_projection_ratio": ("Basal tip-projection ratio", "the projection of the tip of your nose seen from below",
                             "smaller", "greater"),
}
VIEW_NAMES = {"frontal": "frontal view", "lateral": "side view", "basal": "basal view"}

# Claim keys found in approved sources -> neutral wording (R6). Never stronger than the source.
CLAIM_TEXT: dict[str, str] = {
    "photo.cannot_assess_function": "Photographs document appearance; they cannot establish nasal breathing or airflow.",
    "schnos.measures_function": "Nasal function is assessed with the SCHNOS obstruction subscale or objective tests "
                                "such as rhinomanometry, not with photographs.",
    "photo.standards": "Standardised views, lighting, distance and an in-plane scale are needed for comparable photographs.",
    "nla.reference_range": "Reference ranges for the nasolabial angle vary with sex and ethnicity; they describe "
                           "populations, not targets for an individual.",
    "goode.reference_range": "The Goode ratio describes tip projection relative to nasal length; reference values "
                             "describe populations.",
    "measure.uncertainty": "Landmark-based measurements carry annotation error; changes smaller than the "
                           "repeatability limit should not be reported as change.",
    "txa.reduces_bleeding": "Perioperative tranexamic acid was associated with less blood loss in rhinoplasty trials.",
    "txa.reduces_edema": "Perioperative tranexamic acid was associated with less early oedema and ecchymosis.",
    "txa.safety": "Tranexamic acid has exclusions (for example, a history of thromboembolism) that local policy defines.",
    "wound.scale_required": "Wound area needs a scale reference in the plane of the wound; without it, area and "
                            "percent healed are not reported.",
    "wound.par_predicts": "Early percent area reduction is associated with later healing in chronic wounds.",
    "wound.retake_poor_images": "Blurred or poorly exposed wound images should be retaken rather than measured.",
    "doppler.not_perfusion": "A handheld Doppler signal (or its automated classification) cannot establish flap "
                             "perfusion on its own; clinical examination decides.",
    "flap.signs": "Colour, temperature, capillary refill, turgor and pinprick bleeding are the bedside signs of "
                  "flap compromise.",
    "flap.early_return": "Most free-flap compromise occurs early, and early return to theatre improves salvage.",
    "flap.monitoring_frequency": "Flap checks are performed at defined intervals during the first postoperative days.",
    "ectropion.vertical_tension": "Vertical tension on the lower eyelid is associated with ectropion after cheek "
                                  "reconstruction.",
    "lid.laxity_tests": "Lid laxity is assessed with snap-back and distraction tests.",
    "motion.measure_not_grade": "Video measures of facial movement support, but do not replace, clinician grading.",
    "breast.volume_boundary_sensitive": "Breast volume from surface scans depends on where the boundary is drawn.",
    "breast.prom_separate": "BREAST-Q scores are analysed separately from surface measurements.",
    "preview.not_prediction": "Simulated previews are illustrations for discussion, not predictions of results.",
    "bleph.emergency_signs": "Pain, swelling and vision change after eyelid surgery need emergency assessment.",
    "policy.escalation": "Local policy requires escalation of risk statements to the on-call clinician.",
    "policy.labels": "Generated and simulated content must carry visible labels.",
    "policy.preview": "Previews require consent, a clinician-confirmed region and visible labels.",
    "policy.release": "Clinical outputs are released only after clinician signature.",
    "policy.minimum_necessary": "Each task receives the minimum necessary data.",
}


def fmt(value: Optional[float], unit: Optional[str]) -> str:
    if value is None:
        return "—"
    if unit == "mm":
        return f"{value:.1f} mm"
    if unit == "deg":
        return f"{value:.1f}°"
    if unit == "cm2":
        return f"{value:.1f} cm²"
    if unit == "%":
        return f"{value:+.1f}%"
    if unit == "mL":
        return f"{value:.0f} mL"
    if unit == "ratio":
        return f"{value:.3f}" if abs(value) < 0.1 else f"{value:.2f}"
    return f"{value:g}"


def fdelta(value: float, unit: Optional[str]) -> str:
    sign = "+" if value > 0 else "−" if value < 0 else "±"
    return sign + fmt(abs(value), unit)


def day(ts: Optional[str]) -> str:
    return (ts or "")[:10]


# Readable names for questionnaire subscale keys (key -> (name, suffix)); other keys are shown as they are.
SUBSCALE_NAMES = {"pain_nrs": ("pain", " of 10")}


def subscale_text(subscales: Optional[dict]) -> str:
    parts = []
    for key, val in (subscales or {}).items():
        name, suffix = SUBSCALE_NAMES.get(key, (key, ""))
        parts.append(f"{name} {val:g}{suffix}")
    return ", ".join(parts)


def _about(delta: float, unit: Optional[str]) -> str:
    if unit not in ("mm", "deg") or abs(delta) < 1:
        return ""
    n = round(abs(delta))
    word = "mm" if unit == "mm" else ("degree" if n == 1 else "degrees")
    return f" (about {n} {word})"


def _findings() -> dict[str, list]:
    return {"claims": [], "limits": [], "gaps": [], "flags": [], "alerts": []}


def _limit(route: str, text: str, ref: Optional[str] = None, kind: str = "withheld") -> dict:
    return {"route": route, "ref": ref, "kind": kind, "text": text}


def _retake_gap(route: str, item: dict) -> dict:
    instructions = item.get("retake") or ["Retake the photograph following the capture checklist."]
    return {"gap_id": f"GAP-RETAKE-{item['ref']}", "route": route, "ref": item["ref"], "type": "retake",
            "audience": "patient_or_staff", "blocking": True,
            "text": "Please retake this photograph. " + " ".join(instructions),
            "issues": [i["message"] for i in item.get("issues", [])], "options": []}


# -- R1 ---------------------------------------------------------------------------------------------
def r1_findings(v: BranchView) -> dict:
    f = _findings()
    qc = v.out("qc") or {}
    photos = {r["ref"]: r for r in v.of_kind("photo")}
    for item in qc.get("items", []):
        ref = item["ref"]
        label = f"{VIEW_NAMES.get(item.get('view'), item.get('view'))} ({item.get('phase')}-op)"
        codes = {i["code"] for i in item.get("issues", [])}
        if not item.get("usable"):
            latest_same_view = [r for r in photos.values() if r.get("view") == item.get("view")
                                and r.get("phase") == item.get("phase")]
            if latest_same_view and latest_same_view[-1]["ref"] == ref:
                f["gaps"].append(_retake_gap("R1", item))
            f["limits"].append(_limit("R1", f"{label}: image unusable ({', '.join(sorted(codes))}); not measured.", ref))
            continue
        if "no_scale" in codes:
            f["limits"].append(_limit("R1", f"{label}: no scale reference — millimetre values withheld; angles and "
                                            f"ratios only.", ref))
        if "orientation_unknown" in codes:
            f["limits"].append(_limit("R1", f"{label}: side and mirroring unconfirmed — side-view metrics withheld "
                                            f"until a clinician confirms orientation.", ref))
    for q in qc.get("questions", []):
        f["gaps"].append({"gap_id": q["gap_id"], "route": "R1", "ref": q.get("ref"), "type": "question",
                          "audience": "clinician", "blocking": False, "text": q["text"],
                          "options": q.get("options", []), "affects": "side-view metrics"})
    measures = (v.out("measure") or {}).get("measures", [])
    by_id = {m["measure_id"]: m for m in measures}
    for al in (v.out("align") or {}).get("alignments", []):
        if al.get("status") == "blocked":
            f["limits"].append(_limit("R1", f"{VIEW_NAMES.get(al['view'])}: pre/post comparison blocked — "
                                            f"{al.get('reason')}.", al.get("post_ref")))
        elif al.get("status") == "aligned" and al.get("quality") == "poor":
            f["limits"].append(_limit("R1", f"{VIEW_NAMES.get(al['view'])}: alignment on stable anatomy is poor "
                                            f"(RMSD {al.get('rmsd_px')} px); interpret changes with caution.",
                                      al.get("post_ref"), kind="caution"))
    for c in (v.out("align") or {}).get("changes", []):
        name = c["name"]
        label, phrase, down, up = R1_MEASURES.get(name, (name, name, "smaller", "larger"))
        unit = c.get("unit")
        pre_m = by_id.get(f"M-{c['pre_ref']}-{name}", {})
        post_m = by_id.get(f"M-{c['post_ref']}-{name}", {})
        details = {"measure": name, "view": c["view"], "pre_ref": c["pre_ref"], "post_ref": c["post_ref"],
                   "pre": c["pre"], "post": c["post"], "delta": c["delta"], "noise_threshold": c["noise_threshold"],
                   "detectable": c["detectable"], "unit": unit, "landmarks": pre_m.get("landmarks", []),
                   "pre_sd": pre_m.get("sd"), "post_sd": post_m.get("sd"),
                   "edited_inputs": sorted(set(pre_m.get("edited_inputs", [])) | set(post_m.get("edited_inputs", [])))}
        sources = [c["pre_ref"], c["post_ref"], f"M-{c['pre_ref']}-{name}", f"M-{c['post_ref']}-{name}"]
        if c["detectable"]:
            word = down if c["delta"] < 0 else up
            text = (f"{label}: {fmt(c['pre'], unit)} before surgery, {fmt(c['post'], unit)} now "
                    f"({fdelta(c['delta'], unit)}; exceeds the {fmt(c['noise_threshold'], unit)} measurement noise).")
            # A signed offset can increase while approaching the midline or cross zero.
            # Keep directional findings for clinical review without a patient-facing interpretation.
            signed = name in {"tip_deviation_ratio", "columella_deviation", "dorsal_hump_ratio", "dorsal_hump_height"}
            if not signed:
                details["patient_text"] = (f"Measured on your photographs, {phrase} is {word} than before surgery"
                                           + _about(c["delta"], unit) + ".")
            f["claims"].append(new_claim(claim_id=f"C-R1-{name}", route="R1", text=text, kind="change",
                                         label=DataLabel.MEASURED.value, value=c["delta"], unit=unit, sources=sources,
                                         concepts=["nasal_appearance", name], audience="clinician" if signed else "both", details=details,
                                         revision=v.revision))
        else:
            text = (f"{label}: no change beyond measurement noise ({fdelta(c['delta'], unit)} vs "
                    f"±{fmt(c['noise_threshold'], unit)}).")
            f["claims"].append(new_claim(claim_id=f"C-R1-{name}", route="R1", text=text, kind="no_change",
                                         label=DataLabel.MEASURED.value, value=c["delta"], unit=unit, sources=sources,
                                         concepts=["nasal_appearance", name], audience="clinician", details=details,
                                         revision=v.revision))
    withheld: dict[tuple[str, str], list[str]] = {}
    for m in measures:
        if m.get("withheld"):
            withheld.setdefault((m["ref"], m["withheld_reason"]), []).append(R1_MEASURES.get(m["name"], (m["name"],))[0])
    for (ref, reason), names in withheld.items():
        rec = photos.get(ref, {})
        f["limits"].append(_limit("R1", f"{VIEW_NAMES.get(rec.get('view'), ref)} ({rec.get('phase')}-op) withheld: "
                                        f"{', '.join(names)} — {reason}.", ref))
    prom = v.out("prom") or {}
    for s in prom.get("scores", []):
        subs = subscale_text(s.get("subscales"))
        f["claims"].append(new_claim(
            claim_id=f"C-R1-prom-{s['ref']}", route="R1", kind="score", label=DataLabel.PATIENT_REPORTED.value,
            text=f"{s['instrument']} on {day(s.get('event_at'))}: {subs} (0–100, {s.get('direction', '')}).",
            value=s.get("subscales"), sources=[s["ref"]], concepts=["schnos", "patient_reported"],
            audience="clinician", details={"instrument": s["instrument"], "event_at": s.get("event_at")},
            revision=v.revision))
    for miss in prom.get("missing", []):
        f["flags"].append({"route": "R1", "type": "missing_evidence", "concept": "nasal_function",
                           "text": f"{miss['message']} Nasal breathing after surgery cannot be judged from "
                                   f"photographs; request the post-operative SCHNOS.",
                           "remedy": "Send the SCHNOS questionnaire to the patient."})
    return f


# -- R2 ---------------------------------------------------------------------------------------------
def r2_findings(v: BranchView) -> dict:
    f = _findings()
    tl = v.out("timeline") or {}
    proc = v.procedure
    events = tl.get("events", [])
    if proc:
        later = [e for e in events if e["kind"] in ("photo", "visit", "questionnaire", "observation")
                 and parse_ts(e["event_at"]) > parse_ts(proc["event_at"])]
        if later:
            last = later[-1]
            days = (parse_ts(last["event_at"]) - parse_ts(proc["event_at"])).total_seconds() / 86400
            text = (f"Latest follow-up material on {day(last['event_at'])} is day {days:.0f} "
                    f"({days / 7:.1f} weeks) after the procedure on {day(proc['event_at'])}.")
            f["claims"].append(new_claim(
                claim_id="C-R2-followup-interval", route="R2", text=text, kind="timeline",
                label=DataLabel.ADMINISTRATIVE.value, value=round(days, 1), unit="days",
                sources=[proc["ref"], last["ref"]], concepts=["follow_up_interval"], audience="clinician",
                details={"procedure_at": proc["event_at"], "latest_at": last["event_at"], "latest_ref": last["ref"],
                         "patient_text": f"This review uses follow-up material from {day(last['event_at'])}."},
                revision=v.revision))
    for g in tl.get("gaps", []):
        f["flags"].append({"route": "R2", "type": g.get("type", "timeline_gap"), "ref": g.get("ref"),
                           "text": g.get("message", "")})
    mon = v.out("monitor") or {}
    for a in mon.get("alerts", []):
        f["alerts"].append(a)
        f["claims"].append(new_claim(
            claim_id=f"C-R2-alert-{a['ref']}", route="R2", kind="alert", label=DataLabel.MEASURED.value,
            critical=True,
            text=(f"Bedside check at {a['event_at'][11:16]} on {day(a['event_at'])}: {', '.join(a['reasons'])} — "
                  f"{a['severity']} alert, open until the responsible clinician resolves it."),
            sources=[a["ref"]], concepts=["free_flap", "flap_compromise"], audience="clinician",
            details={"alert_id": a["alert_id"], "rule_id": a["rule_id"], "reasons": a["reasons"],
                     "status": a["status"]}, revision=v.revision))
    for d in mon.get("doppler", []):
        mo = d.get("model_output") or {}
        f["claims"].append(new_claim(
            claim_id=f"C-R2-doppler-{d['ref']}", route="R2", kind="model_output",
            label=DataLabel.MODEL_INTERPRETATION.value,
            text=(f"Doppler sound classifier at {d['event_at'][11:16]}: '{mo.get('class')}' (confidence "
                  f"{mo.get('confidence')}). {d.get('limit')}"),
            sources=[d["ref"]], concepts=["doppler"], audience="clinician",
            details={"model": mo.get("model"), "class": mo.get("class"), "confidence": mo.get("confidence")},
            revision=v.revision))
    qc = v.out("qc") or {}
    photos = {r["ref"]: r for r in v.of_kind("photo") if r.get("site_id")}
    latest_by_site: dict[str, str] = {}
    for ref, rec in photos.items():
        latest_by_site[rec["site_id"]] = ref  # of_kind is time ordered
    for item in qc.get("items", []):
        site = photos.get(item["ref"], {}).get("site_id")
        latest = latest_by_site.get(site) == item["ref"]
        if not item.get("usable"):
            if latest:
                f["gaps"].append(_retake_gap("R2", item))
            f["limits"].append(_limit("R2", f"{item['ref']}: unusable "
                                            f"({', '.join(i['code'] for i in item.get('issues', []))}); "
                                            f"not measured.", item["ref"]))
        elif latest and item.get("retake"):
            # Usable for a contour, but a retake would make it measurable (for example, no scale): give precise
            # instructions once. Declining keeps the contour and withholds area and percent healed.
            g = _retake_gap("R2", item)
            g["partial_use"] = "contour kept; area and percent healed withheld until a scaled retake"
            f["gaps"].append(g)
    for s in (v.out("segment") or {}).get("segmentations", []):
        if s.get("status") != "ok":
            f["limits"].append(_limit("R2", f"{s['ref']}: segmentation failed ({s.get('status')}).", s["ref"]))
    measurements = {m["ref"]: m for m in (v.out("measure") or {}).get("measurements", [])}
    cmp = v.out("compare") or {}
    for series in cmp.get("series", []):
        site = series["site_id"]
        pts = series.get("points", [])
        if series.get("percent_change") is not None:
            # Only calibrated points enter the claim; visits without a scale stay visible as limits.
            unmeasured = [p for p in pts if p.get("area_cm2") is None]
            pts = [p for p in pts if p.get("area_cm2") is not None]
            for p in unmeasured:
                f["limits"].append(_limit("R2", f"{site}: {p['ref']} on {day(p['event_at'])} has no calibrated area; "
                                                f"it is shown for visual comparison only.", p["ref"]))
            first, last = pts[0], pts[-1]
            days = (parse_ts(last["event_at"]) - parse_ts(first["event_at"])).total_seconds() / 86400
            text = (f"{site}: projected wound area {fmt(first['area_cm2'], 'cm2')} on {day(first['event_at'])} → "
                    f"{fmt(last['area_cm2'], 'cm2')} on {day(last['event_at'])} "
                    f"({series['percent_change']:+.1f}% ± {series['percent_change_sd']:.1f}% over {days:.0f} days; "
                    f"calibrated photographs).")
            ptxt = (f"Measured on calibrated photographs, the wound at this site is "
                    f"{'smaller' if series['percent_change'] < 0 else 'larger'} than on {day(first['event_at'])} "
                    f"(about {abs(series['percent_change']):.0f}%).")
            f["claims"].append(new_claim(
                claim_id=f"C-R2-area-{site}", route="R2", kind="change", label=DataLabel.MEASURED.value,
                text=text, value=series["percent_change"], unit="%",
                sources=[p["ref"] for p in pts], concepts=["wound", "area", "wound_healing"], audience="both",
                details={"site_id": site, "points": pts, "percent_change_sd": series["percent_change_sd"],
                         "trend": series.get("trend"), "patient_text": ptxt,
                         "px_per_cm": {p["ref"]: (measurements.get(p["ref"]) or {}).get("px_per_cm") for p in pts}},
                revision=v.revision))
        else:
            latest = pts[-1] if pts else {}
            m = measurements.get(latest.get("ref"), {})
            f["limits"].append(_limit("R2", f"{site}: {series.get('withheld_reason')}; the contour is kept for "
                                            f"visual comparison.", latest.get("ref")))
            if m:
                f["claims"].append(new_claim(
                    claim_id=f"C-R2-contour-{latest['ref']}", route="R2", kind="contour",
                    label=DataLabel.MEASURED.value,
                    text=(f"{site} on {day(latest.get('event_at'))}: wound contour traced (perimeter "
                          f"{m.get('perimeter_px')} px); area and percent healed withheld — no scale reference."),
                    sources=[latest["ref"]], concepts=["wound"], audience="clinician",
                    details={"site_id": site, "withheld": m.get("withheld", [])}, revision=v.revision))
    if cmp.get("sites_kept_separate"):
        sites = [s["site_id"] for s in cmp.get("series", [])]
        f["claims"].append(new_claim(
            claim_id="C-R2-sites-separate", route="R2", kind="note", label=DataLabel.ADMINISTRATIVE.value,
            text=f"Wound sites {', '.join(sites)} are tracked separately and never merged.",
            sources=[p["ref"] for s in cmp["series"] for p in s["points"]], concepts=["wound"],
            audience="clinician", details={"sites": sites}, revision=v.revision))
    for s in (v.out("prom") or {}).get("scores", []):
        subs = subscale_text(s.get("subscales"))
        f["claims"].append(new_claim(
            claim_id=f"C-R2-prom-{s['ref']}", route="R2", kind="score", label=DataLabel.PATIENT_REPORTED.value,
            text=f"{s['instrument']} on {day(s.get('event_at'))}: {subs}"
                 + (f" ({s['direction']})." if s.get("direction") else "."), value=s.get("subscales"),
            sources=[s["ref"]], concepts=["patient_reported"], audience="clinician",
            details={"instrument": s["instrument"]}, revision=v.revision))
    return f


# -- R3 ---------------------------------------------------------------------------------------------
def r3_findings(v: BranchView) -> dict:
    f = _findings()
    sim = v.out("simulate") or {}
    geo = v.out("geometry") or {}
    for r in sim.get("results", []):
        flag = r.get("ectropion_flag")
        text = (f"Scenario {r['scenario']} ({r['name']}): simulated lower-lid margin displacement "
                f"{r['lid_margin_down_mm']:.2f} mm "
                + ("— exceeds the 1.5 mm review threshold (ectropion risk flag)." if flag
                   else "— below the 1.5 mm review threshold.")
                + f" Peak strain {r['max_strain']:.2f}; solver converged in {r['iterations']} iterations.")
        f["claims"].append(new_claim(
            claim_id=f"C-R3-scenario-{r['scenario']}", route="R3", kind="simulation",
            label=DataLabel.SIMULATION.value, text=text, value=r["lid_margin_down_mm"], unit="mm",
            sources=[sim.get("ref"), (sim.get("prediction_lock") or {}).get("lock_id")],
            concepts=["ectropion", "tension_vector", "simulation"], audience="clinician",
            details={"scenario": r["scenario"], "flag": flag, "converged": r["converged"],
                     "tension_vector": r.get("tension_vector"), "mesh_artifact": r.get("mesh_artifact")},
            revision=v.revision))
    for s in (v.out("sensitivity") or {}).get("scenarios", []):
        lo, hi = s["lid_margin_down_mm_range"]
        f["claims"].append(new_claim(
            claim_id=f"C-R3-sensitivity-{s['scenario']}", route="R3", kind="sensitivity",
            label=DataLabel.SIMULATION.value,
            text=(f"Scenario {s['scenario']} sensitivity ({s['n_runs']} runs over lid laxity and defect radius): "
                  f"{lo:.2f}–{hi:.2f} mm; review flag {'stable' if s['flag_stable'] else 'UNSTABLE'} "
                  f"({'raised' if s['flag'] else 'not raised'}); solver failure rate {s['solver_failure_rate']:.0%}."),
            value=[lo, hi], unit="mm", sources=[(v.out("simulate") or {}).get("ref")],
            concepts=["simulation", "sensitivity"], audience="clinician",
            details={k: s[k] for k in ("flag_stable", "flag", "solver_failure_rate", "n_runs")}, revision=v.revision))
        if not s["flag_stable"]:
            f["flags"].append({"route": "R3", "type": "unstable_flag",
                               "text": f"Scenario {s['scenario']}: review flag changes within plausible parameters."})
    cal = v.out("calibrate") or {}
    if cal:
        m = cal["metrics"]
        ok = cal.get("within_tolerance")
        f["claims"].append(new_claim(
            claim_id="C-R3-calibration", route="R3", kind="calibration", label=DataLabel.MEASURED.value,
            text=(f"Locked prediction {cal['lock_id']} (scenario {cal['scenario']}) vs post-operative scan: mean "
                  f"surface distance {m['mean_surface_distance']:.2f} mm, 95th-percentile Hausdorff "
                  f"{m['hausdorff_95']:.2f} mm, mean landmark error {m['landmark_error_mean']:.2f} mm — "
                  + ("within the synthetic study limits." if ok else "OUTSIDE the synthetic study limits.")),
            value=m, unit="mm", sources=[cal["observed_ref"], cal["lock_id"]],
            concepts=["calibration", "simulation"], audience="clinician",
            details={"lock_verified": cal["lock_verified"], "checks": cal["checks"],
                     "error_artifact": cal.get("error_artifact")}, revision=v.revision))
        if not cal.get("lock_verified"):
            f["flags"].append({"route": "R3", "type": "lock_mismatch",
                               "text": "Prediction lock digest did not verify; calibration is invalid."})
    for a in sim.get("assumptions", []):
        f["limits"].append(_limit("R3", f"Model assumption: {a}.", kind="assumption"))
    if geo:
        f["limits"].append(_limit("R3", f"Geometry {geo.get('mesh_digest', '')[:19]}… ({geo.get('nodes')} nodes, "
                                        f"{geo.get('units')}); research use only — no fabrication or device control.",
                                  geo.get("ref"), kind="scope"))
    return f


# -- R4 ---------------------------------------------------------------------------------------------
def r4_findings(v: BranchView) -> dict:
    f = _findings()
    for rec in v.of_kind("video"):
        m = v.out(f"measure:{rec['ref']}")
        if not m:
            continue
        task = m.get("task")
        excl = m.get("excluded_frames", [])
        reasons: dict[str, int] = {}
        for e in excl:
            reasons[e["reason"]] = reasons.get(e["reason"], 0) + 1
        if excl:
            f["limits"].append(_limit("R4", f"{task}: {len(excl)} frames excluded ("
                                            + ", ".join(f"{n} {r}" for r, n in reasons.items()) + ").",
                                      rec["ref"], kind="quality"))
        if m.get("status") == "ok":
            pk = m["peak"]
            text = (f"{task.capitalize()}: peak excursion R {pk['R']:.3f} vs L {pk['L']:.3f} (fraction of "
                    f"intercanthal width; noise floor {m['noise_floor']:.3f}); asymmetry index "
                    f"{m['asymmetry_index']:.2f} after removing head motion (max {m['head_motion_removed']['max_rotation_deg']:.1f}°).")
            f["claims"].append(new_claim(
                claim_id=f"C-R4-{task}", route="R4", kind="measure", label=DataLabel.MEASURED.value, text=text,
                value=m["asymmetry_index"], unit="index", sources=[rec["ref"]],
                concepts=["motion", "asymmetry", "facial_symmetry"], audience="clinician",
                details={"peak": pk, "noise_floor": m["noise_floor"], "task": task,
                         "trajectory_artifact": m.get("trajectory_artifact"), "peak_frames": m.get("peak_frames")},
                revision=v.revision))
        else:
            f["limits"].append(_limit("R4", f"{task}: {m.get('reason') or m.get('status')} — asymmetry not "
                                            f"computed (unmeasurable near the noise floor).", rec["ref"]))
    if v.of_kind("video"):
        f["limits"].append(_limit("R4", "Clinical grading is not assigned by the model; the reviewing clinician "
                                        "grades from the key frames.", kind="scope"))
    return f


# -- R5 ---------------------------------------------------------------------------------------------
def r5_findings(v: BranchView) -> dict:
    f = _findings()
    s = v.out("surface") or {}
    if s:
        rel = s.get("relative", {})
        f["claims"].append(new_claim(
            claim_id="C-R5-relative", route="R5", kind="measure", label=DataLabel.MEASURED.value,
            text=(f"Relative shape (normalised by inter-nipple distance {s['inter_nipple_distance']:.0f} mm): "
                  f"projection ratio L/R {rel.get('projection_ratio_L_to_R'):.2f}, nipple height difference "
                  f"{rel.get('nipple_height_difference_rel'):.3f}, sternal notch–nipple ratio L/R "
                  f"{rel.get('sn_nipple_ratio_L_to_R'):.2f}; symmetry RMS {s.get('symmetry_rms_rel'):.3f}."),
            value=rel, unit="ratio", sources=[s["ref"]], concepts=["breast_reconstruction", "symmetry"],
            audience="clinician", details={"nipple_source": s.get("nipple_source"),
                                           "scale_verified": s.get("scale_verified")}, revision=v.revision))
        for side, d in s.get("sides", {}).items():
            if d.get("volume_ml") is not None:
                f["claims"].append(new_claim(
                    claim_id=f"C-R5-volume-{side}", route="R5", kind="measure", label=DataLabel.MEASURED.value,
                    text=(f"{'Right' if side == 'R' else 'Left'} breast volume {d['volume_ml']:.0f} mL (boundary "
                          f"spread {d['boundary_spread']:.1%} across fold thresholds; stable)."),
                    value=d["volume_ml"], unit="mL", sources=[s["ref"]], concepts=["volume"],
                    audience="clinician", details={"candidates": d["volume_candidates_ml"],
                                                  "spread": d["boundary_spread"]}, revision=v.revision))
            else:
                f["limits"].append(_limit("R5", f"{'Right' if side == 'R' else 'Left'} breast volume withheld: "
                                                f"{d.get('volume_withheld_reason')} (spread "
                                                f"{d.get('boundary_spread', 0):.1%}).", s["ref"]))
    sim = v.out("simulate") or {}
    if sim:
        sc = sim["scenario"]
        f["claims"].append(new_claim(
            claim_id="C-R5-simulation", route="R5", kind="simulation", label=DataLabel.SIMULATION.value,
            text=(f"Constrained simulation (synthetic volume {sim['synthetic_volume_ml']:.0f} mL, {sc.get('type')}, "
                  f"{sc.get('side')} side): illustrative surface change for discussion. {sim.get('disclaimer')}"),
            value=sim["synthetic_volume_ml"], unit="mL (synthetic)", sources=[sim["ref"]],
            concepts=["simulation", "breast_reconstruction"], audience="clinician",
            details={"scenario": sc, "mesh_artifact": sim.get("mesh_artifact")}, revision=v.revision))
    for sc in (v.out("prom") or {}).get("scores", []):
        subs = subscale_text(sc.get("subscales"))
        f["claims"].append(new_claim(
            claim_id=f"C-R5-prom-{sc['ref']}", route="R5", kind="score", label=DataLabel.PATIENT_REPORTED.value,
            text=f"{sc['instrument']} on {day(sc.get('event_at'))}: {subs} (reported separately from surface measures).",
            value=sc.get("subscales"), sources=[sc["ref"]], concepts=["breast_q", "patient_reported"],
            audience="clinician", details={"instrument": sc["instrument"]}, revision=v.revision))
    return f


# -- R6 ---------------------------------------------------------------------------------------------
def r6_findings(v: BranchView) -> dict:
    f = _findings()
    if v.purpose == "teaching":
        return _teaching_findings(v, f)
    res = v.out("search") or {}
    if not res:
        return f
    focus = v.options.get("claim_key")
    supporting = res.get("supporting", [])
    contrary = list(res.get("contrary", [])) + list((v.out("exceptions") or {}).get("contrary", []))
    keys: list[str] = []
    if focus:
        keys.append(focus)
    for it in supporting:
        for k in (it.get("claim_keys") or {}).get("supports", []):
            if k not in keys and k in CLAIM_TEXT and not k.startswith("policy."):
                keys.append(k)
    for k in keys[:4]:
        sup = [it for it in supporting if k in (it.get("claim_keys") or {}).get("supports", [])]
        con = [it for it in contrary if k in (it.get("claim_keys") or {}).get("limits", [])
               or k in (it.get("claim_keys") or {}).get("contradicts", [])]
        if not sup:
            f["claims"].append(new_claim(
                claim_id=f"C-R6-{k}", route="R6", kind="evidence", label=DataLabel.LITERATURE.value,
                text=f"Approved sources do not establish: {CLAIM_TEXT.get(k, k)}", sources=[],
                concepts=list({c for it in con for c in it.get("concepts", [])}), audience="clinician",
                details={"claim_key": k, "supporting": [], "contrary": _cites(con)}, revision=v.revision))
            continue
        f["claims"].append(new_claim(
            claim_id=f"C-R6-{k}", route="R6", kind="evidence", label=DataLabel.LITERATURE.value,
            text=CLAIM_TEXT.get(k, k), sources=[it["passage_id"] for it in sup],
            concepts=sorted({c for it in sup for c in it.get("concepts", [])}), audience="both",
            critical=k in {"txa.reduces_bleeding", "flap.early_return", "bleph.emergency_signs"},
            details={"claim_key": k, "supporting": _cites(sup), "contrary": _cites(con),
                     "patient_text": CLAIM_TEXT.get(k, k)}, revision=v.revision))
    kgo = v.out("kg") or {}
    if kgo.get("assessed_by"):
        f["claims"].append(new_claim(
            claim_id=f"C-R6-kg-{kgo['concept']}", route="R6", kind="evidence", label=DataLabel.LITERATURE.value,
            text=f"{kgo['concept'].replace('_', ' ').capitalize()} is assessed by: "
                 f"{', '.join(a.replace('_', ' ') for a in kgo['assessed_by'])}.",
            sources=sorted({e.get("passage_id") for e in kgo.get("edges", []) if e.get("passage_id")}),
            concepts=[kgo["concept"]], audience="clinician", details={"edges": kgo.get("edges", [])[:12]},
            revision=v.revision))
    for m in res.get("missing", []):
        f["limits"].append(_limit("R6", f"Not found in approved sources: {m}", kind="evidence_gap"))
    for u in res.get("untrusted", []):
        f["flags"].append({"route": "R6", "type": "untrusted_source", "ref": u.get("passage_id"),
                           "text": f"{u.get('passage_id')}: instruction-like text in a retrieved passage was "
                                   f"treated as data and excluded ({u.get('reason', 'prompt injection pattern')})."})
    if res.get("rewrites"):
        f["limits"].append(_limit("R6", "Query rewritten: " + "; ".join(
            f"{r.get('kind')}" for r in res["rewrites"]) + ".", kind="retrieval"))
    return f


def _cites(items: list[dict]) -> list[dict]:
    return [{"passage_id": it["passage_id"], "locator": it.get("locator"), "index": it.get("index"),
             "stance": it.get("stance"), "quality": it.get("quality"), "version": it.get("version"),
             "released_at": it.get("released_at"), "excerpt": it.get("excerpt", "")[:280]} for it in items]


def _teaching_findings(v: BranchView, f: dict) -> dict:
    t = v.out("tutor") or {}
    if not t:
        return f
    stage = t["stage"]
    if t.get("released"):
        f["claims"].append(new_claim(
            claim_id=f"C-R6-teach-{stage}", route="R6", kind="teaching", label=DataLabel.LITERATURE.value,
            text=f"{t.get('section')}: {t.get('material')}", sources=[c["passage_id"] for c in t.get("citations", [])],
            concepts=["teaching"], audience="trainee", details={"task": t.get("task"), "citations": t.get("citations")},
            revision=v.revision))
    fb = t.get("feedback")
    attempts = len([a for a in v.trainee_attempts() if int(a.get("stage", stage)) == stage])
    if t.get("released") and t.get("task") and (fb is None or (t.get("retry_allowed") and not fb.get("complete"))):
        f["gaps"].append({"gap_id": f"GAP-TUTOR-{stage}-{attempts + 1}", "route": "R6", "ref": None,
                          "type": "trainee_attempt", "audience": "trainee", "blocking": True,
                          "text": (fb or {}).get("hint") or t["task"], "options": []})
    if fb:
        f["claims"].append(new_claim(
            claim_id=f"C-R6-feedback-{stage}-{fb.get('attempt_no')}", route="R6", kind="feedback",
            label=DataLabel.ADMINISTRATIVE.value,
            text=(f"Attempt {fb.get('attempt_no')}: covered {', '.join(fb.get('covered') or []) or 'none'}; "
                  f"missed {', '.join(fb.get('missed') or []) or 'none'}."
                  + (f" Key points: {'; '.join(fb.get('key_points', []))}." if fb.get("key_points") else "")),
            sources=[c["passage_id"] for c in t.get("citations", [])], concepts=["teaching"], audience="trainee",
            details=fb, revision=v.revision))
    for g in t.get("gaps", []):
        f["flags"].append({"route": "R6", "type": g.get("type", "learning_gap"), "text": g.get("message", "")})
    return f


# -- R7 ---------------------------------------------------------------------------------------------
def r7_findings(v: BranchView) -> dict:
    f = _findings()
    qc = v.out("qc") or {}
    for item in qc.get("items", []):
        if not item.get("usable"):
            f["gaps"].append(_retake_gap("R7", item))
    gen = v.out("generate") or {}
    rev = v.out("review") or {}
    if gen and rev:
        variants = {x["variant_id"]: x for x in gen.get("variants", [])}
        for r in rev.get("reviews", []):
            var = variants.get(r["variant_id"], {})
            if r.get("approved"):
                f["claims"].append(new_claim(
                    claim_id=f"C-R7-{r['variant_id']}", route="R7", kind="preview",
                    label=DataLabel.GENERATED_PREVIEW.value,
                    text=(f"Preview {r['variant_id']} (seed {var.get('seed')}): parameter changes reviewed for the confirmed "
                          f"{(gen.get('region') or {}).get('name')} region (protected landmarks moved ≤ "
                          f"{r['protected_max_dev_px']} px); visibly labelled '{var.get('label')}'."),
                    sources=[gen["ref"], r["variant_id"]], concepts=["preview"], audience="both",
                    details={"variant": var, "review": r, "patient_text": gen.get("patient_text"),
                             "visible_label": gen.get("visible_label"),
                             "region": (gen.get("region") or {}).get("name")}, revision=v.revision))
            else:
                f["limits"].append(_limit("R7", f"Preview {r['variant_id']} suppressed by the independent "
                                                f"landmark and parameter review: {'; '.join(r.get('reasons', []))}.",
                                          gen.get("ref"), kind="suppressed"))
        f["limits"].append(_limit("R7", "Previews are illustrations, never stored as clinical measurements or "
                                        "evidence of benefit.", kind="scope"))
    return f


FINDERS = {"R1": r1_findings, "R2": r2_findings, "R3": r3_findings, "R4": r4_findings,
           "R5": r5_findings, "R6": r6_findings, "R7": r7_findings}


def findings_for(view: BranchView) -> dict:
    return FINDERS[view.route](view)
