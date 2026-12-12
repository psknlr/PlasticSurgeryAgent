"""Tokenization, glossary (English/Chinese synonyms) and concept tagging."""

from __future__ import annotations

import re
from typing import Iterable

STOP = set("""a an the and or of to in on for with without by from at as is are was were be been it its this that these
those what which who whom how when where why do does did can could should would may might will shall not no into
than then there their them they we you your our i me my after before about over under between per vs via if any all
some such only also more most less least very much many""".split())

# Each concept: canonical id -> surface forms in English and Chinese. Used for query expansion
# (rewrite 1), bilingual fallback, and the reranker's concept overlap.
GLOSSARY: dict[str, list[str]] = {
    "tranexamic_acid": ["tranexamic acid", "txa", "antifibrinolytic", "氨甲环酸"],
    "rhinoplasty": ["rhinoplasty", "septorhinoplasty", "nose job", "nasal surgery", "鼻整形", "隆鼻", "鼻部整形"],
    "bleeding": ["bleeding", "blood loss", "haemorrhage", "hemorrhage", "出血"],
    "edema": ["edema", "oedema", "swelling", "ecchymosis", "bruising", "水肿", "肿胀", "淤青"],
    "thromboembolism": ["thromboembolism", "vte", "dvt", "pulmonary embolism", "thrombosis", "thrombophilia", "血栓",
                        "静脉血栓栓塞"],
    "contraindication": ["contraindication", "contraindicated", "exclusion", "excluded", "not used", "禁忌"],
    "adverse_event": ["adverse", "complication", "seizure", "side effect", "不良反应", "并发症"],
    "nasolabial_angle": ["nasolabial angle", "columella-labial angle", "鼻唇角"],
    "goode_ratio": ["goode ratio", "tip projection", "鼻尖突出度"],
    "nasal_function": ["nasal function", "nasal airflow", "nasal obstruction", "breathing", "airway", "通气", "鼻塞", "呼吸"],
    "breathing": ["breathing", "breathe", "airflow", "呼吸"],
    "schnos": ["schnos", "nasal outcomes survey"],
    "photography": ["photograph", "photography", "photo", "image", "picture", "照片", "拍照"],
    "scale": ["scale", "ruler", "calibration", "calibrated", "标尺", "比例尺"],
    "mirroring": ["mirror", "mirrored", "mirroring", "镜像"],
    "wound": ["wound", "ulcer", "伤口", "创面"],
    "area": ["area", "size", "面积"],
    "healing": ["healing", "healed", "closure", "愈合"],
    "free_flap": ["free flap", "flap", "皮瓣", "游离皮瓣"],
    "perfusion": ["perfusion", "blood supply", "灌注", "血供"],
    "monitoring": ["monitoring", "monitor", "checks", "监测"],
    "doppler": ["doppler", "多普勒"],
    "venous_congestion": ["venous congestion", "congested", "purple", "dusky", "静脉淤血"],
    "ectropion": ["ectropion", "lid eversion", "lower-lid malposition", "睑外翻"],
    "cheek_reconstruction": ["cheek reconstruction", "cheek flap", "cheek advancement", "面颊重建"],
    "tension_vector": ["tension vector", "vertical tension", "tension", "张力"],
    "lid_laxity": ["lid laxity", "snap-back", "distraction test", "眼睑松弛"],
    "facial_nerve": ["facial nerve", "facial palsy", "facial weakness", "面神经", "面瘫"],
    "motion": ["movement", "motion", "smile", "expression", "运动", "表情"],
    "asymmetry": ["asymmetry", "symmetry", "对称"],
    "breast_reconstruction": ["breast reconstruction", "breast", "乳房重建", "乳房"],
    "volume": ["volume", "体积"],
    "breast_q": ["breast-q", "breastq"],
    "preview": ["preview", "simulation", "simulated", "morphing", "预览", "模拟"],
    "expectations": ["expectation", "expectations", "satisfaction", "期望"],
    "blepharoplasty": ["blepharoplasty", "eyelid surgery", "眼睑成形", "双眼皮"],
    "retrobulbar_hemorrhage": ["retrobulbar", "behind the eye", "orbital haematoma", "眶内血肿"],
    "vision": ["vision", "sight", "视力"],
    "escalation": ["escalation", "escalate", "on-call", "上报"],
    "landmarks": ["landmark", "landmarks", "标志点"],
    "measurement_error": ["error", "reliability", "repeatability", "uncertainty", "误差"],
    "flap_perfusion": ["flap perfusion", "well perfused", "perfused", "flap is viable", "flap viability", "皮瓣血运"],
    "clinical_grade": ["house-brackmann", "house brackmann", "sunnybrook", "clinical grade", "grade ii", "grade iii",
                       "面神经分级"],
    "surgical_outcome": ["will look", "your result", "expected result", "predicted result", "after recovery you",
                         "术后效果"],
    "implant_recommendation": ["optimal implant", "recommended implant", "implant size", "implant volume", "假体"],
}

# Concepts that only name the operation. Sharing one of these does not make a passage a caution
# about a specific claim (a breathing outcome after rhinoplasty says nothing about tranexamic acid).
PROCEDURE_CONCEPTS = {c for c in ("rhinoplasty", "blepharoplasty", "breast_reconstruction", "cheek_reconstruction",
                                  "free_flap", "parotidectomy") if c in GLOSSARY}

EXCEPTION_TERMS = ["contraindication", "exclusion", "adverse", "not established", "risk", "limitation", "cannot",
                   "not used", "harm"]

_CJK = re.compile(r"[一-鿿]")
_WORD = re.compile(r"[a-z0-9][a-z0-9\-]*|[一-鿿]+")


def tokenize(text: str) -> list[str]:
    out: list[str] = []
    for m in _WORD.finditer(text.lower()):
        w = m.group(0)
        if _CJK.match(w):
            out.extend(w)  # characters
            out.extend(w[i:i + 2] for i in range(len(w) - 1))  # bigrams
        elif w not in STOP and len(w) > 1:
            out.append(w)
            if w.endswith("s") and len(w) > 4:
                out.append(w[:-1])
    return out


def concepts_in(text: str) -> set[str]:
    t = text.lower()
    return {cid for cid, forms in GLOSSARY.items() if any(f in t for f in forms)}


def expand_query(text: str, *, bilingual: bool = True) -> tuple[str, list[str]]:
    """Rewrite with synonyms and the other language's terms. Returns (query, added_terms)."""
    added: list[str] = []
    for cid in sorted(concepts_in(text)):
        for f in GLOSSARY[cid]:
            if f in text.lower():
                continue
            if not bilingual and _CJK.search(f):
                continue
            added.append(f)
    return (text + " " + " ".join(added)).strip(), added


def has_cjk(text: str) -> bool:
    return bool(_CJK.search(text))


def ngrams(tokens: Iterable[str]) -> list[str]:
    toks = list(tokens)
    return toks + [a + "_" + b for a, b in zip(toks, toks[1:])]
