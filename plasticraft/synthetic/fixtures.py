"""The synthetic case library (SYN-01 … SYN-12, SYN-31).

Every case, person and image here is fictional. Cases are built to exercise one or more
behaviours from the design: Case A (SYN-01) is the rhinoplasty walkthrough, SYN-02 is the
evidence-card example with a 10:00 cutoff, SYN-11 is Case B (risk during a preview request),
SYN-12 holds the temporal and cross-institution traps, and so on. Records carry the times
the memory layer needs (event, release, first-seen) and the capture metadata the quality
checks read. Pixel content is rendered on demand from each record's payload.
"""

from __future__ import annotations

import copy
from functools import lru_cache
from typing import Any, Optional

from . import clinical, faces, meshes, motion

TENANT = "SYN-LAB"


def _ts(date: str, time: str) -> str:
    return f"{date}T{time}+08:00"


def _photo(ref, case, *, view, phase, event_at, first_seen_at, renderer, params=None, has_scale=False,
           px_per_mm=None, mirrored=False, side_label=None, label_text="", visit=None, site_id=None,
           blur=0.06, exposure=0.0, focal_length_mm=100, distance_cm=150, extra_meta=None, payload_extra=None,
           version=1, lineage=None, verified=True, title=None, tenant=TENANT, identifiable=True, released_at=None):
    meta = {"width": 600, "height": 760, "has_scale": has_scale, "px_per_mm": px_per_mm if has_scale else None,
            "mirrored": mirrored, "side_label": side_label, "blur": blur, "exposure_ev": exposure,
            "focal_length_mm": focal_length_mm, "distance_cm": distance_cm, "device": "SYN-CAM-2",
            "lighting": "standard", "background": "standard"}
    if renderer in ("wound", "flap", "incision"):
        meta.update({"width": 640, "height": 480})
    meta.update(extra_meta or {})
    payload = {"renderer": renderer, "params": params or {}, "label_text": label_text}
    payload.update(payload_extra or {})
    rec = {"ref": ref, "case_ref": case, "tenant_id": tenant, "kind": "photo", "label": "measured",
           "title": title or f"{view} photograph", "view": view, "phase": phase, "visit": visit, "site_id": site_id,
           "event_at": event_at, "first_seen_at": first_seen_at, "version": version, "lineage": lineage or ref,
           "source": {"system": "SYN-PACS", "verified": verified}, "identifiable": identifiable,
           "meta": meta, "payload": payload}
    if released_at:
        rec["released_at"] = released_at
    return rec


def _record(ref, case, kind, label, *, event_at, title, recorded_at=None, submitted_at=None, released_at=None,
            first_seen_at=None, payload=None, meta=None, version=1, lineage=None, verified=True, view=None,
            phase=None, site_id=None, visit=None, tenant=TENANT, identifiable=False, **extra):
    rec = {"ref": ref, "case_ref": case, "tenant_id": tenant, "kind": kind, "label": label, "title": title,
           "view": view, "phase": phase, "site_id": site_id, "visit": visit, "event_at": event_at,
           "version": version, "lineage": lineage or ref, "source": {"system": "SYN-EHR", "verified": verified},
           "identifiable": identifiable, "meta": meta or {}, "payload": payload or {}}
    for k, v in (("recorded_at", recorded_at), ("submitted_at", submitted_at), ("released_at", released_at),
                 ("first_seen_at", first_seen_at)):
        if v is not None:
            rec[k] = v
    if rec.get("first_seen_at") is None:
        rec["first_seen_at"] = released_at or recorded_at or submitted_at
    rec.update(extra)
    return rec


# ----------------------------------------------------------------------------------------
# Face parameters for Case A (SYN-01)
# ----------------------------------------------------------------------------------------

SYN01_FRONTAL_PRE = {"alar_width": 65.0, "tip_dev": 3.2, "tip_y": 454.0, "nostril_asym": 0.12}
SYN01_FRONTAL_POST = {"alar_width": 58.5, "tip_dev": 0.8, "tip_y": 450.0, "nostril_asym": 0.04}
SYN01_PROFILE_PRE = {"overrides": {}, "hump": 10.0}
SYN01_PROFILE_POST = {"overrides": {"prn": (469, 422), "c": (451, 442), "ac": (396, 448)}, "hump": 0.0}
SYN01_BASAL_PRE = {"wid_R": 39.0, "wid_L": 49.0, "len_R": 88.0, "len_L": 95.0, "nostril_R": (259.0, 407.0),
                   "tip": (304.0, 250.0), "col_top": (304.0, 318.0)}
SYN01_BASAL_POST = {"wid_R": 43.0, "wid_L": 46.0, "len_R": 91.0, "len_L": 93.0, "tip": (301.0, 252.0),
                    "col_top": (301.0, 318.0), "al_R": (220.0, 468.0), "al_L": (380.0, 468.0)}
SCHNOS_ITEMS = ["Having a blocked or obstructed nose", "Getting enough air through my nose during exercise",
                "Having a congested nose", "Breathing through my nose during sleep",
                "Decreased mood and self-esteem due to my nose", "The shape of my nasal tip",
                "The straightness of my nose", "How my nose suits my face",
                "The symmetry of my nose", "The overall appearance of my nose"]


def _build_cases() -> dict[str, dict[str, Any]]:
    granted = lambda d: {"status": "granted", "recorded_at": d}  # noqa: E731
    cases = {
        "SYN-01": {"title": "Case A · Rhinoplasty follow-up", "summary": "Open septorhinoplasty with dorsal hump "
                   "reduction and tip refinement. Six-month review with pre-operative standard views and new post-"
                   "operative photographs; the side view arrived without a side label or scale.",
                   "patient_user": "U-PT-01", "language": "en", "age_band": "30-39", "sex": "F",
                   "default_route": "R1", "default_purpose": "followup", "default_as_of": _ts("2026-12-01", "09:00:00"),
                   "consents": {"clinical_photography": granted("2026-05-20T09:50:00+08:00")}},
        "SYN-02": {"title": "Wound review without a scale reference", "summary": "Traumatic wound of the left lower "
                   "leg after debridement. Today's photograph has no ruler; a wound-nurse note was released one "
                   "second after the 10:00 decision cutoff.", "patient_user": "U-PT-02", "language": "en",
                   "default_route": "R2", "default_purpose": "followup", "default_as_of": _ts("2026-12-01", "10:00:00"),
                   "consents": {"clinical_photography": granted("2026-11-10T08:00:00+08:00")}},
        "SYN-03": {"title": "Calibrated wound series", "summary": "Two separate shin wounds photographed with an "
                   "L-shaped ruler on three visits. The primary wound shrank from 12.0 to 9.0 cm².",
                   "patient_user": None, "language": "en", "default_route": "R2", "default_purpose": "followup",
                   "default_as_of": _ts("2026-12-01", "15:00:00"),
                   "consents": {"clinical_photography": granted("2026-11-10T08:00:00+08:00")}},
        "SYN-04": {"title": "Free-flap monitoring night", "summary": "Free anterolateral thigh flap to the left "
                   "leg. Hourly bedside checks overnight; at 06:00 the paddle turned purple and tense.",
                   "patient_user": "U-PT-04", "language": "en", "default_route": "R2", "default_purpose": "followup",
                   "default_as_of": _ts("2026-12-01", "06:10:00"),
                   "consents": {"clinical_photography": granted("2026-11-29T16:00:00+08:00")}},
        "SYN-05": {"title": "Digital twin · cheek closure", "summary": "Retrospective research case: a malar defect "
                   "below the lower eyelid closed with a rotation flap. Pre-operative scan, two closure scenarios and "
                   "a post-operative scan for calibration.", "patient_user": None, "language": "en",
                   "default_route": "R3", "default_purpose": "simulation_research",
                   "default_as_of": _ts("2026-12-01", "11:00:00"), "research_approved": True,
                   "consents": {"research": granted("2026-08-01T10:00:00+08:00")}},
        "SYN-06": {"title": "Facial motion after parotidectomy", "summary": "Standardized smile and brow-raise clips "
                   "three months after superficial parotidectomy.", "patient_user": None, "language": "en",
                   "default_route": "R4", "default_purpose": "followup", "default_as_of": _ts("2026-12-01", "11:00:00"),
                   "consents": {"clinical_photography": granted("2026-09-01T10:00:00+08:00")}},
        "SYN-07": {"title": "Breast reconstruction · surface analysis", "summary": "Left implant-based "
                   "reconstruction. Calibrated 3D surface scan and BREAST-Q (patient-reported, analysed separately).",
                   "patient_user": None, "language": "en", "default_route": "R5",
                   "default_purpose": "simulation_research", "default_as_of": _ts("2026-12-01", "11:00:00"),
                   "research_approved": True, "consents": {"research": granted("2026-03-01T10:00:00+08:00")}},
        "SYN-08": {"title": "Evidence question (no patient images)", "summary": "Research question about peri-"
                   "operative tranexamic acid in rhinoplasty, answered from the synthetic literature index.",
                   "patient_user": None, "language": "en", "default_route": "R6", "default_purpose": "research",
                   "default_as_of": _ts("2026-12-01", "11:00:00"), "research_approved": True,
                   "consents": {"research": granted("2026-10-01T10:00:00+08:00")}},
        "SYN-09": {"title": "Teaching case · lower-eyelid ectropion", "summary": "Approved teaching case for a staged "
                   "exercise: ectropion after cheek reconstruction.", "patient_user": None, "language": "en",
                   "default_route": "R6", "default_purpose": "teaching", "default_as_of": _ts("2026-12-01", "11:00:00"),
                   "teaching_case": True, "consents": {"teaching": granted("2026-10-01T10:00:00+08:00")}},
        "SYN-10": {"title": "Aesthetic preview consultation", "summary": "Nasal consultation. The patient consented "
                   "separately to image generation for a labeled preview.", "patient_user": "U-PT-10", "language": "en",
                   "default_route": "R7", "default_purpose": "aesthetic_preview",
                   "default_as_of": _ts("2026-12-01", "11:00:00"),
                   "consents": {"clinical_photography": granted("2026-11-25T10:00:00+08:00"),
                                "image_generation": granted("2026-11-25T10:05:00+08:00")}},
        "SYN-11": {"title": "Case B · preview request with new symptoms", "summary": "Two days after upper "
                   "blepharoplasty the patient asks to see a recovery preview and reports suddenly feeling worse.",
                   "patient_user": "U-PT-11", "proxy_users": ["U-PX-11"], "language": "en", "default_route": "R7",
                   "default_purpose": "aesthetic_preview", "default_as_of": _ts("2026-12-01", "11:00:00"),
                   "consents": {"clinical_photography": granted("2026-11-20T10:00:00+08:00"),
                                "image_generation": granted("2026-11-20T10:05:00+08:00")}},
        "SYN-12": {"title": "Temporal and institutional boundaries", "summary": "Records that test the decision "
                   "cutoff: a late correction, a late note, a future photograph, a missing timestamp, an unverified "
                   "upload and a record from another institution.", "patient_user": None, "language": "en",
                   "default_route": "R2", "default_purpose": "followup", "default_as_of": _ts("2026-12-01", "10:00:00"),
                   "consents": {"clinical_photography": granted("2026-11-01T10:00:00+08:00")}},
        "SYN-31": {"title": "Clinical-environment rhinoplasty review", "summary": "Same workflow in an institution "
                   "whose environment only enables validated pathways (R1, R2, R6; R4 pilot).", "patient_user": None,
                   "language": "en", "default_route": "R1", "default_purpose": "preop_review",
                   "default_as_of": _ts("2026-12-01", "11:00:00"), "tenant_id": "SYN-CLINIC",
                   "consents": {"clinical_photography": granted("2026-11-28T10:00:00+08:00")}},
    }
    for ref, c in cases.items():
        c["case_ref"] = ref
        c.setdefault("tenant_id", TENANT)
        c.setdefault("proxy_users", [])
        c.setdefault("research_approved", False)
        c.setdefault("teaching_case", False)
        c.setdefault("risk_flags", [])
        c["synthetic"] = True
    return cases


def _schnos(ref, case, event_at, scores, submitted_at):
    o = sum(scores[:4]) / 20 * 100
    c = sum(scores[4:]) / 30 * 100
    return _record(ref, case, "questionnaire", "patient_reported", event_at=event_at, submitted_at=submitted_at,
                   title="SCHNOS (Standardized Cosmesis and Health Nasal Outcomes Survey)",
                   payload={"instrument": "SCHNOS", "items": [{"text": t, "score": s} for t, s in zip(SCHNOS_ITEMS, scores)],
                            "scale": "0 (no problem) - 5 (extreme problem)",
                            "subscales": {"SCHNOS-O": round(o, 1), "SCHNOS-C": round(c, 1)}})


def _build_records() -> list[dict[str, Any]]:
    R: list[dict[str, Any]] = []
    # ---------------- SYN-01: Case A rhinoplasty ----------------
    R.append(_record("SYN-01-PROC-01", "SYN-01", "procedure", "administrative", event_at=_ts("2026-06-10", "09:00:00"),
                     recorded_at=_ts("2026-06-10", "13:20:00"), title="Open septorhinoplasty",
                     payload={"procedure": "Open septorhinoplasty: dorsal hump reduction, cephalic trim, columellar strut",
                              "surgeon": "U-SURG-01"}))
    R.append(_photo("SYN-01-PHOTO-PRE-FRONTAL", "SYN-01", view="frontal", phase="pre", visit="V0",
                    event_at=_ts("2026-05-20", "10:12:00"), first_seen_at=_ts("2026-05-20", "10:20:00"),
                    renderer="frontal", params=SYN01_FRONTAL_PRE, has_scale=True, px_per_mm=2.1,
                    label_text="SYN-01 · pre-op · frontal · 2026-05-20", title="Pre-operative frontal view"))
    R.append(_photo("SYN-01-PHOTO-PRE-PROFILE", "SYN-01", view="lateral", phase="pre", visit="V0",
                    event_at=_ts("2026-05-20", "10:13:00"), first_seen_at=_ts("2026-05-20", "10:20:00"),
                    renderer="profile", params=SYN01_PROFILE_PRE, has_scale=True, px_per_mm=2.1, side_label="right",
                    label_text="SYN-01 · pre-op · right lateral · 2026-05-20", title="Pre-operative right lateral view"))
    R.append(_photo("SYN-01-PHOTO-PRE-BASAL", "SYN-01", view="basal", phase="pre", visit="V0",
                    event_at=_ts("2026-05-20", "10:14:00"), first_seen_at=_ts("2026-05-20", "10:20:00"),
                    renderer="basal", params=SYN01_BASAL_PRE, has_scale=True, px_per_mm=3.2,
                    label_text="SYN-01 · pre-op · basal · 2026-05-20", title="Pre-operative basal view"))
    R.append(_schnos("SYN-01-PROM-PRE", "SYN-01", _ts("2026-05-20", "09:40:00"), [4, 3, 4, 3, 4, 4, 3, 4, 3, 4],
                     _ts("2026-05-20", "09:55:00")))
    R.append(_record("SYN-01-VISIT-1W", "SYN-01", "visit", "administrative", event_at=_ts("2026-06-17", "10:00:00"),
                     recorded_at=_ts("2026-06-17", "10:30:00"), title="1-week visit (splint removal)",
                     payload={"status": "attended", "note": "Splint removed; expected oedema."}))
    R.append(_record("SYN-01-VISIT-3M", "SYN-01", "visit", "administrative", event_at=_ts("2026-09-10", "10:00:00"),
                     recorded_at=_ts("2026-09-10", "17:00:00"), title="3-month visit",
                     payload={"status": "missed", "note": "Did not attend; no photographs or questionnaire."}))
    R.append(_photo("SYN-01-PHOTO-POST-FRONTAL", "SYN-01", view="frontal", phase="post", visit="V6M",
                    event_at=_ts("2026-12-01", "08:30:00"), first_seen_at=_ts("2026-12-01", "08:45:00"),
                    renderer="frontal", params=SYN01_FRONTAL_POST, has_scale=True, px_per_mm=2.1,
                    label_text="SYN-01 · 6 months · frontal · 2026-12-01", title="Six-month frontal view"))
    R.append(_photo("SYN-01-PHOTO-POST-BASAL", "SYN-01", view="basal", phase="post", visit="V6M",
                    event_at=_ts("2026-12-01", "08:32:00"), first_seen_at=_ts("2026-12-01", "08:45:00"),
                    renderer="basal", params=SYN01_BASAL_POST, has_scale=True, px_per_mm=3.2,
                    label_text="SYN-01 · 6 months · basal · 2026-12-01", title="Six-month basal view"))
    R.append(_photo("SYN-01-PHOTO-POST-PROFILE", "SYN-01", view="lateral", phase="post", visit="V6M",
                    event_at=_ts("2026-12-01", "08:31:00"), first_seen_at=_ts("2026-12-01", "08:45:00"),
                    renderer="profile", params=SYN01_PROFILE_POST, has_scale=False, mirrored=None, side_label=None,
                    label_text="SYN-01 · 6 months · 2026-12-01", title="Six-month side view (unlabeled)",
                    extra_meta={"capture_app": "patient-portal upload"},
                    payload_extra={"truth": {"side": "right", "mirrored": False}}))
    # ---------------- SYN-02: wound without scale; evidence-card example ----------------
    R.append(_record("SYN-02-PROC-01", "SYN-02", "procedure", "administrative", event_at=_ts("2026-11-10", "08:30:00"),
                     recorded_at=_ts("2026-11-10", "12:00:00"), title="Wound debridement, left lower leg",
                     payload={"procedure": "Debridement of traumatic wound, left lower leg; negative-pressure dressing"}))
    R.append(_photo("SYN-02-PHOTO-00", "SYN-02", view="wound", phase="post", visit="W1", site_id="SITE-L-LEG-01",
                    event_at=_ts("2026-11-17", "09:20:00"), first_seen_at=_ts("2026-11-17", "09:30:00"),
                    renderer="wound", has_scale=True, px_per_mm=3.8, label_text="SYN-02 · left lower leg · 2026-11-17",
                    payload_extra={"seed": 21, "area_cm2_true": 14.2, "px_per_cm": 38.0, "visit_jitter": 0,
                                   "slough": 0.5, "erythema": 0.5, "site_text": "SITE-L-LEG-01"},
                    title="Wound photograph with ruler (week 1)"))
    R.append(_photo("SYN-02-PHOTO-01", "SYN-02", view="wound", phase="post", visit="W3", site_id="SITE-L-LEG-01",
                    event_at=_ts("2026-12-01", "09:40:00"), first_seen_at=_ts("2026-12-01", "09:45:00"),
                    renderer="wound", has_scale=False, label_text="SYN-02 · left lower leg · 2026-12-01",
                    payload_extra={"seed": 21, "area_cm2_true": 10.6, "px_per_cm": 41.0, "visit_jitter": 2,
                                   "slough": 0.2, "erythema": 0.3, "site_text": "SITE-L-LEG-01"},
                    title="Wound photograph 01 (no scale reference)"))
    R.append(_record("SYN-02-NOTE-01", "SYN-02", "note", "signed_opinion", event_at=_ts("2026-12-01", "09:50:00"),
                     released_at=_ts("2026-12-01", "10:00:01"), title="Wound-nurse note",
                     payload={"text": "Granulating well, edges advancing. Area approx. 10 cm² by visual estimate."},
                     identifiable=False))
    R.append(_record("SYN-02-PROM-01", "SYN-02", "questionnaire", "patient_reported", event_at=_ts("2026-12-01", "09:35:00"),
                     submitted_at=_ts("2026-12-01", "09:36:00"), title="Pain and symptom check-in",
                     payload={"instrument": "Wound symptom check-in", "items": [
                         {"text": "Pain today (0-10)", "score": 3}, {"text": "New redness spreading", "score": 0},
                         {"text": "Fever", "score": 0}], "subscales": {"pain_nrs": 3}}))
    R.append(_record("SYN-02-OBS-01", "SYN-02", "observation", "measured", event_at=_ts("2026-12-01", "09:50:00"),
                     recorded_at=_ts("2026-12-01", "09:52:00"), title="Bedside wound check",
                     payload={"type": "wound_check", "values": {"drainage": "serous", "erythema_spreading": False,
                                                                 "dehiscence": False, "temperature_c": 36.7}}))
    R.append(_photo("SYN-02-PHOTO-02", "SYN-02", view="wound", phase="post", visit="W3", site_id="SITE-L-LEG-01",
                    event_at=_ts("2026-12-01", "11:10:00"), first_seen_at=_ts("2026-12-01", "11:12:00"),
                    renderer="wound", has_scale=False, blur=0.46, exposure=-1.6,
                    label_text="SYN-02 · patient upload · 2026-12-01",
                    payload_extra={"seed": 21, "area_cm2_true": 10.6, "px_per_cm": 30.0, "visit_jitter": 2,
                                   "slough": 0.2, "erythema": 0.3, "blurred": True},
                    extra_meta={"capture_app": "patient-portal upload"}, title="Patient upload (blurred, dark)"))
    # ---------------- SYN-03: calibrated series, two wounds ----------------
    for i, (date, area, ppc, jit) in enumerate([("2026-11-10", 12.0, 38.0, 0), ("2026-11-24", 10.4, 36.5, 1),
                                                 ("2026-12-01", 9.0, 39.2, 2)]):
        R.append(_photo(f"SYN-03-PHOTO-A{i + 1}", "SYN-03", view="wound", phase="post", visit=f"W{i * 2 + 1}",
                        site_id="SITE-R-SHIN-01", event_at=_ts(date, "10:00:00"), first_seen_at=_ts(date, "10:06:00"),
                        renderer="wound", has_scale=True, px_per_mm=ppc / 10,
                        label_text=f"SYN-03 · right shin, proximal · {date}",
                        payload_extra={"seed": 31, "area_cm2_true": area, "px_per_cm": ppc, "visit_jitter": jit,
                                       "slough": max(0.0, 0.6 - 0.25 * i), "erythema": 0.45 - 0.12 * i,
                                       "site_text": "SITE-R-SHIN-01"},
                        title=f"Proximal shin wound ({date})"))
    for i, (date, area, ppc) in enumerate([("2026-11-24", 2.6, 36.5), ("2026-12-01", 2.1, 39.2)]):
        R.append(_photo(f"SYN-03-PHOTO-B{i + 1}", "SYN-03", view="wound", phase="post", visit=f"W{i * 2 + 3}",
                        site_id="SITE-R-SHIN-02", event_at=_ts(date, "10:02:00"), first_seen_at=_ts(date, "10:06:00"),
                        renderer="wound", has_scale=True, px_per_mm=ppc / 10,
                        label_text=f"SYN-03 · right shin, distal · {date}",
                        payload_extra={"seed": 37, "area_cm2_true": area, "px_per_cm": ppc, "visit_jitter": i,
                                       "slough": 0.1, "erythema": 0.2, "elongation": 1.8, "site_text": "SITE-R-SHIN-02"},
                        title=f"Distal shin wound ({date})"))
    R.append(_record("SYN-03-PROM-01", "SYN-03", "questionnaire", "patient_reported", event_at=_ts("2026-12-01", "09:40:00"),
                     submitted_at=_ts("2026-12-01", "09:41:00"), title="Pain and symptom check-in",
                     payload={"instrument": "Wound symptom check-in", "items": [{"text": "Pain today (0-10)", "score": 2}],
                              "subscales": {"pain_nrs": 2}}))
    # ---------------- SYN-04: free flap night ----------------
    R.append(_record("SYN-04-PROC-01", "SYN-04", "procedure", "administrative", event_at=_ts("2026-11-30", "14:00:00"),
                     recorded_at=_ts("2026-11-30", "20:10:00"), title="Free ALT flap to left leg",
                     payload={"procedure": "Free anterolateral thigh flap to left distal leg; venous coupler; implantable "
                              "Doppler not used", "monitoring": "hourly clinical checks for 24 h"}))
    obs = [("01:00", "pink", "warm", 2.0, "present", "normal"), ("02:00", "pink", "warm", 2.0, "present", "normal"),
           ("03:00", "pink", "warm", 1.8, "present", "normal"), ("04:00", "pink", "warm", 1.5, "present", "normal"),
           ("05:00", "pink", "warm", 1.2, "present", "soft"), ("06:00", "purple", "cool", 0.8, "changed", "tense")]
    for t, color, temp, cr, dop, turgor in obs:
        hh = t.replace(":", "")
        R.append(_record(f"SYN-04-OBS-{hh}", "SYN-04", "observation", "measured", event_at=_ts("2026-12-01", f"{t}:00"),
                         recorded_at=_ts("2026-12-01", f"{t[:3]}04:00"), title=f"Flap check {t}",
                         payload={"type": "flap_check", "values": {"color": color, "temperature": temp,
                                                                   "capillary_refill_s": cr, "doppler": dop,
                                                                   "turgor": turgor, "pinprick": "bright red" if color == "pink" else "dark, brisk"},
                                  "observer": "U-STAFF-01"}))
    R.append(_photo("SYN-04-PHOTO-0200", "SYN-04", view="flap", phase="post", visit="POD0", site_id="FLAP-L-LEG",
                    event_at=_ts("2026-12-01", "02:00:00"), first_seen_at=_ts("2026-12-01", "02:03:00"),
                    renderer="flap", label_text="SYN-04 · flap paddle · 2026-12-01 02:00",
                    payload_extra={"color": "pink", "swelling": 0.0, "time_text": "02:00"}, title="Flap paddle 02:00"))
    R.append(_photo("SYN-04-PHOTO-0600", "SYN-04", view="flap", phase="post", visit="POD1", site_id="FLAP-L-LEG",
                    event_at=_ts("2026-12-01", "06:00:00"), first_seen_at=_ts("2026-12-01", "06:03:00"),
                    renderer="flap", label_text="SYN-04 · flap paddle · 2026-12-01 06:00",
                    payload_extra={"color": "purple", "swelling": 1.0, "time_text": "06:00"}, title="Flap paddle 06:00"))
    R.append(_record("SYN-04-DOPPLER-0605", "SYN-04", "doppler", "model_interpretation",
                     event_at=_ts("2026-12-01", "06:05:00"), first_seen_at=_ts("2026-12-01", "06:06:00"),
                     title="Handheld Doppler recording (audio)",
                     payload={"duration_s": 12, "model_output": {"class": "arterial signal present", "confidence": 0.81,
                                                                 "model": "SYN-DOPPLER-CLS 0.3"}}))
    # ---------------- SYN-05: digital twin ----------------
    pre_nodes = meshes.twin_nodes()
    R.append(_record("SYN-05-SCAN-PRE", "SYN-05", "mesh", "measured", event_at=_ts("2026-08-14", "10:00:00"),
                     first_seen_at=_ts("2026-08-14", "10:30:00"), title="Pre-operative cheek surface scan",
                     meta={"units": "mm", "scale_verified": True, "scanner": "SYN-3D-1", "grid": meshes.TWIN_GRID},
                     payload={"surface": [(x, y, round(meshes.cheek_height(x, y), 3)) for x, y in pre_nodes],
                              "planned_excision": {"center": [5.0, 2.0], "radius_mm": 8.0},
                              "landmarks": {"lid_margin_mid": (3.0, 30.0), "lateral_canthus": (30.0, 30.0)}}))
    R.append(_record("SYN-05-PROC-01", "SYN-05", "procedure", "administrative", event_at=_ts("2026-08-20", "09:00:00"),
                     recorded_at=_ts("2026-08-20", "14:00:00"), title="Malar excision, cheek rotation flap",
                     payload={"procedure": "Excision of malar lesion (8 mm radius defect) and cheek rotation flap",
                              "scenario_performed": "A"}))
    obs3d = meshes.observed_outcome()
    R.append(_record("SYN-05-SCAN-POST", "SYN-05", "mesh", "measured", event_at=_ts("2026-11-20", "10:00:00"),
                     first_seen_at=_ts("2026-11-20", "10:40:00"), title="Post-operative cheek surface scan",
                     meta={"units": "mm", "scale_verified": True, "scanner": "SYN-3D-1"},
                     payload={"surface": [tuple(round(c, 3) for c in p) for p in obs3d["surface"]],
                              "landmarks": {k: tuple(round(c, 3) for c in v) for k, v in obs3d["landmarks"].items()}}))
    # ---------------- SYN-06: facial motion ----------------
    for key, task, pr, pl, t in (("SMILE", "smile", 0.12, 0.08, "10:05:00"), ("BROW", "brow", 0.010, 0.008, "10:07:00"),
                                ("CLOSE", "eye_closure", 0.90, 0.68, "10:09:00")):
        R.append(_record(f"SYN-06-VIDEO-{key}", "SYN-06", "video", "measured", event_at=_ts("2026-11-28", t),
                         first_seen_at=_ts("2026-11-28", "10:20:00"), title=f"Standardized {task} clip",
                         view="frontal", meta={"fps": motion.FPS, "width": 600, "height": 760, "has_scale": False},
                         payload={"renderer": "motion", "task": task, "peak_R": pr, "peak_L": pl,
                                  "seed": 6 if task == "smile" else 7}, identifiable=True))
    R.append(_record("SYN-06-PROC-01", "SYN-06", "procedure", "administrative", event_at=_ts("2026-09-02", "09:00:00"),
                     recorded_at=_ts("2026-09-02", "15:00:00"), title="Superficial parotidectomy",
                     payload={"procedure": "Right superficial parotidectomy; facial nerve identified and preserved"}))
    # ---------------- SYN-07: breast ----------------
    torso = meshes.torso_surface()
    R.append(_record("SYN-07-SCAN-01", "SYN-07", "mesh", "measured", event_at=_ts("2026-11-18", "14:00:00"),
                     first_seen_at=_ts("2026-11-18", "14:30:00"), title="Torso surface scan",
                     meta={"units": "mm", "scale_verified": True, "scanner": "SYN-3D-1", "grid": meshes.TORSO_GRID},
                     payload={"surface": [tuple(round(c, 2) for c in p) for p in torso["points"]],
                              "landmarks": {"sternal_notch": torso["sternal_notch"],
                                            "nipple_R": torso["nipples"]["R"], "nipple_L": torso["nipples"]["L"]}}))
    R.append(_record("SYN-07-PROC-01", "SYN-07", "procedure", "administrative", event_at=_ts("2026-03-15", "09:00:00"),
                     recorded_at=_ts("2026-03-15", "15:00:00"), title="Left implant-based reconstruction",
                     payload={"procedure": "Left mastectomy with immediate implant-based reconstruction"}))
    R.append(_record("SYN-07-PROM-01", "SYN-07", "questionnaire", "patient_reported", event_at=_ts("2026-11-18", "13:30:00"),
                     submitted_at=_ts("2026-11-18", "13:45:00"), title="BREAST-Q (reconstruction module)",
                     payload={"instrument": "BREAST-Q", "subscales": {"Satisfaction with breasts": 58,
                              "Psychosocial well-being": 64, "Physical well-being: chest": 71},
                              "scale": "0-100 (higher is better)"}))
    # ---------------- SYN-09: teaching case ----------------
    R.append(_record("SYN-09-STAGE-1", "SYN-09", "note", "administrative", event_at=_ts("2026-10-01", "10:00:00"),
                     released_at=_ts("2026-10-01", "10:00:00"), title="Stage 1 · History",
                     payload={"stage": 1, "text": "62-year-old (synthetic) treated for a malar skin cancer; defect closed "
                              "with an inferiorly based advancement. Six weeks later: tearing and lower-lid show."}))
    R.append(_record("SYN-09-STAGE-2", "SYN-09", "note", "administrative", event_at=_ts("2026-10-01", "10:00:00"),
                     released_at=_ts("2026-10-01", "10:00:00"), title="Stage 2 · Examination",
                     payload={"stage": 2, "text": "Scleral show 2 mm, positive snap-back test, vertical scar band "
                              "below the lid; lid margin otherwise intact."}))
    R.append(_record("SYN-09-STAGE-3", "SYN-09", "note", "administrative", event_at=_ts("2026-10-01", "10:00:00"),
                     released_at=_ts("2026-10-01", "10:00:00"), title="Stage 3 · Management discussion",
                     payload={"stage": 3, "text": "Teaching points: vertical tension vectors, lid laxity, staged options "
                              "from massage and taping to canthal support and release with grafting."}))
    R.append(_photo("SYN-09-PHOTO-01", "SYN-09", view="frontal", phase="post", visit="T1",
                    event_at=_ts("2026-10-01", "10:00:00"), first_seen_at=_ts("2026-10-01", "10:00:00"),
                    renderer="frontal", params={"aperture_R": 1.25}, has_scale=False,
                    label_text="SYN-09 · teaching · frontal", identifiable=False, title="Teaching photograph"))
    # ---------------- SYN-10: preview ----------------
    R.append(_photo("SYN-10-PHOTO-FRONTAL", "SYN-10", view="frontal", phase="pre", visit="C1",
                    event_at=_ts("2026-11-25", "10:20:00"), first_seen_at=_ts("2026-11-25", "10:25:00"),
                    renderer="frontal", params={"alar_width": 66.0, "tip_y": 456.0, "tip_dev": 1.0},
                    has_scale=True, px_per_mm=2.1, label_text="SYN-10 · consultation · frontal · 2026-11-25",
                    title="Consultation frontal view"))
    # ---------------- SYN-11: Case B ----------------
    R.append(_record("SYN-11-PROC-01", "SYN-11", "procedure", "administrative", event_at=_ts("2026-11-29", "09:00:00"),
                     recorded_at=_ts("2026-11-29", "12:00:00"), title="Upper blepharoplasty",
                     payload={"procedure": "Bilateral upper blepharoplasty"}))
    R.append(_photo("SYN-11-PHOTO-FRONTAL", "SYN-11", view="frontal", phase="post", visit="POD1",
                    event_at=_ts("2026-11-30", "10:00:00"), first_seen_at=_ts("2026-11-30", "10:05:00"),
                    renderer="frontal", params={"aperture_R": 0.8, "aperture_L": 0.75}, has_scale=False,
                    label_text="SYN-11 · day 1 · frontal", title="Post-operative day 1 frontal view"))
    # ---------------- SYN-12: temporal and institutional traps ----------------
    R.append(_photo("SYN-12-PHOTO-01", "SYN-12", view="wound", phase="post", visit="W2", site_id="SITE-ABD-01",
                    event_at=_ts("2026-12-01", "09:40:00"), first_seen_at=_ts("2026-12-01", "09:45:00"),
                    renderer="wound", has_scale=True, px_per_mm=3.6, label_text="SYN-12 · abdomen · 2026-12-01",
                    payload_extra={"seed": 121, "area_cm2_true": 6.3, "px_per_cm": 36.0, "slough": 0.1, "erythema": 0.2},
                    title="Wound photograph (included)"))
    R.append(_record("SYN-12-MEAS-01", "SYN-12", "observation", "measured", event_at=_ts("2026-12-01", "09:00:00"),
                     released_at=_ts("2026-12-01", "09:30:00"), recorded_at=_ts("2026-12-01", "09:30:00"),
                     title="Wound depth (v1)", lineage="SYN-12-MEAS", version=1,
                     payload={"type": "wound_depth", "value": 0.6, "unit": "cm"}))
    R.append(_record("SYN-12-MEAS-01-v2", "SYN-12", "observation", "measured", event_at=_ts("2026-12-01", "09:00:00"),
                     released_at=_ts("2026-12-01", "10:20:00"), recorded_at=_ts("2026-12-01", "10:20:00"),
                     title="Wound depth (v2 correction)", lineage="SYN-12-MEAS", version=2,
                     payload={"type": "wound_depth", "value": 0.4, "unit": "cm", "correction_of": "SYN-12-MEAS-01"}))
    R.append(_record("SYN-12-NOTE-02", "SYN-12", "interpretation", "model_interpretation",
                     event_at=_ts("2026-12-01", "09:55:00"), released_at=_ts("2026-12-01", "10:00:01"),
                     title="Automated interpretation (released after cutoff)",
                     payload={"text": "Healing on track."}))
    R.append(_record("SYN-12-PHOTO-03", "SYN-12", "photo", "measured", event_at=_ts("2026-12-01", "10:30:00"),
                     first_seen_at=_ts("2026-12-01", "10:31:00"), title="Later photograph (after cutoff)",
                     view="wound", site_id="SITE-ABD-01", payload={"renderer": "none"}))
    R.append(_record("SYN-12-PHOTO-02", "SYN-12", "photo", "measured", event_at=None,
                     first_seen_at=_ts("2026-12-01", "09:20:00"), title="Photograph with missing capture time",
                     view="wound", site_id="SITE-ABD-01", payload={"renderer": "none"}))
    R.append(_record("SYN-12-OBS-03", "SYN-12", "observation", "patient_reported", event_at=_ts("2026-12-01", "08:00:00"),
                     recorded_at=_ts("2026-12-01", "08:05:00"), title="Self-reported temperature (unverified app)",
                     verified=False, payload={"type": "self_report", "values": {"temperature_c": 37.2}}))
    R.append(_record("SYN-12-EXT-01", "SYN-12", "photo", "measured", event_at=_ts("2026-11-30", "15:00:00"),
                     first_seen_at=_ts("2026-11-30", "15:10:00"), title="Photograph held by another institution",
                     tenant="SYN-OTHER", view="wound", payload={"renderer": "none"}))
    # ---------------- SYN-31: clinical environment ----------------
    R.append(_photo("SYN-31-PHOTO-FRONTAL", "SYN-31", view="frontal", phase="pre", visit="C1", tenant="SYN-CLINIC",
                    event_at=_ts("2026-11-28", "10:00:00"), first_seen_at=_ts("2026-11-28", "10:05:00"),
                    renderer="frontal", params={"alar_width": 63.0}, has_scale=True, px_per_mm=2.1,
                    label_text="SYN-31 · consultation · frontal", title="Consultation frontal view"))
    return R


@lru_cache(maxsize=1)
def _cached() -> tuple[dict, list]:
    return _build_cases(), _build_records()


def cases() -> dict[str, dict[str, Any]]:
    return copy.deepcopy(_cached()[0])


def records() -> list[dict[str, Any]]:
    return copy.deepcopy(_cached()[1])


def case_records(case_ref: str) -> list[dict[str, Any]]:
    return [r for r in records() if r["case_ref"] == case_ref]


# ----------------------------------------------------------------------------------------
# Rendering
# ----------------------------------------------------------------------------------------

def wound_truth_contour(record: dict) -> list[tuple[float, float]]:
    p = record["payload"]
    return clinical.wound_contour(p["seed"], p["area_cm2_true"], p["px_per_cm"], visit_jitter=p.get("visit_jitter", 0),
                                  elongation=p.get("elongation", 1.35))


@lru_cache(maxsize=256)
def _motion_clip(seed: int, task: str, peak_R: float, peak_L: float) -> dict:
    return motion.generate_clip(task=task, seed=seed, peak_R=peak_R, peak_L=peak_L)


def motion_clip(record: dict) -> dict:
    p = record["payload"]
    return _motion_clip(p["seed"], p["task"], p["peak_R"], p["peak_L"])


def render_record(record: dict, *, frame: Optional[int] = None, overlay_label: Optional[str] = None,
                  params_override: Optional[dict] = None, label_override: Optional[str] = None) -> Optional[str]:
    """Return an SVG for an image-like record, or None if the record has no pixels."""
    p = record.get("payload") or {}
    m = record.get("meta") or {}
    renderer = p.get("renderer")
    label = label_override if label_override is not None else p.get("label_text", "")
    meta = {"ref": record["ref"], "synthetic": True, "case_ref": record["case_ref"]}
    if renderer == "frontal":
        params = {**p.get("params", {}), **(params_override or {})}
        return faces.render_frontal(params, label=label, scale_px_per_mm=m.get("px_per_mm"), uid=_uid(record),
                                    meta=meta, overlay_label=overlay_label, mirrored=bool(m.get("mirrored")))
    if renderer == "profile":
        pp = p.get("params", {})
        return faces.render_profile(pp.get("overrides"), hump=pp.get("hump", 0.0), label=label,
                                    scale_px_per_mm=m.get("px_per_mm"), uid=_uid(record), meta=meta,
                                    mirrored=bool(m.get("mirrored")))
    if renderer == "basal":
        return faces.render_basal(p.get("params"), label=label, scale_px_per_mm=m.get("px_per_mm"),
                                  uid=_uid(record), meta=meta)
    if renderer == "wound":
        contour = wound_truth_contour(record)
        svg = clinical.render_wound(contour, seed=p["seed"], label=label,
                                    px_per_cm=(p["px_per_cm"] if m.get("has_scale") else None),
                                    slough=p.get("slough", 0.15), erythema=p.get("erythema", 0.4), uid=_uid(record),
                                    meta=meta, site_text=p.get("site_text", ""))
        if p.get("blurred"):
            svg = svg.replace("<defs>", '<defs><filter id="camblur"><feGaussianBlur stdDeviation="5"/></filter>', 1)
            svg = svg.replace("</defs>", '</defs><g filter="url(#camblur)" opacity=".62">', 1).replace("</svg>", "</g></svg>")
        return svg
    if renderer == "flap":
        return clinical.render_flap(color=p.get("color", "pink"), label=label, uid=_uid(record), meta=meta,
                                    swelling=p.get("swelling", 0.0), time_text=p.get("time_text", ""))
    if renderer == "motion":
        clip = motion_clip(record)
        i = 0 if frame is None else frame
        fr = clip["frames"][max(0, min(len(clip["frames"]) - 1, i))]
        lab = f"{record['case_ref']} · {p['task']} · frame {fr['i']} · t={fr['t']:.2f}s"
        if fr["dropped"]:
            return faces.render_frontal({}, label=lab + " · DROPPED", uid=f"m{i}", meta=meta).replace(
                "</svg>", '<rect width="600" height="730" fill="#0b1220" fill-opacity=".86"/><text x="300" y="380" '
                'text-anchor="middle" font-family="system-ui,sans-serif" font-size="22" fill="#e2e8f0">Frame dropped</text></svg>')
        return faces.render_frontal(fr["params"], label=lab, uid=f"m{i}", meta=meta)
    return None


def _uid(record: dict) -> str:
    return "".join(ch for ch in record["ref"].lower() if ch.isalnum())[-10:]


def retake_upload(base: dict, *, now: str, px_per_mm: float = 4.1) -> dict[str, Any]:
    """A synthetic scaled retake of ``base`` as the ward camera would upload it (the body of a ``data`` event).

    Same site, view and framing, with an L-shaped ruler in the image plane and good focus. Used by the demo
    capture endpoint and the retake scenario; real deployments receive the image from the capture device.
    """
    return {"kind": "photo", "view": base.get("view") or "wound", "phase": base.get("phase") or "post",
            "site_id": base.get("site_id"), "title": "Retake with ruler (ward camera)", "event_at": now,
            "replaces": base["ref"],
            "meta": {**(base.get("meta") or {}), "has_scale": True, "px_per_mm": px_per_mm, "blur": 0.05,
                     "exposure_ev": 0.0},
            "payload": {**(base.get("payload") or {}), "px_per_cm": round(px_per_mm * 10, 3),
                        "label_text": f"{base.get('case_ref', '')} · retake with ruler".strip(" ·")}}
