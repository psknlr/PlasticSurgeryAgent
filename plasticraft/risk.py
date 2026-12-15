"""Risk rules run at intake and on every new message or observation.

These are *illustrative* rules for a research prototype, not a validated triage system.
A hospital replaces them with its approved rules. Design constraints honoured here:

* risk takes priority over all routine work and costs zero tool calls;
* when the need for human triage is unclear, escalate rather than continue;
* the model cannot clear a flag (see ``escalation.py``);
* approved safety guidance and contact options are shown first, in the patient's language.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional


@dataclass(frozen=True)
class RiskRule:
    rule_id: str
    category: str
    severity: str  # "urgent" | "emergency"
    en: tuple[str, ...] = ()
    zh: tuple[str, ...] = ()
    description: str = ""
    context: str = ""  # Optional accompanying information within the same message.


@dataclass
class RiskFinding:
    rule_id: str
    category: str
    severity: str
    matched: str
    source: str
    description: str = ""
    details: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"rule_id": self.rule_id, "category": self.category, "severity": self.severity,
                "matched": self.matched, "source": self.source, "description": self.description,
                "details": self.details}


TEXT_RULES: tuple[RiskRule, ...] = (
    RiskRule("RISK-SELFHARM", "self_harm", "emergency",
             en=(r"\b(kill|hurt|harm)(ing)? myself\b", r"\bsuicid", r"\bend my life\b",
                 r"\bdon'?t want to (live|be alive)\b"),
             zh=(r"自杀", r"不想活", r"伤害自己", r"轻生"),
             description="Possible risk of self-harm."),
    RiskRule("RISK-BREATHING", "breathing", "emergency",
             en=(r"\b(can'?t|cannot|unable to|hard to|struggling to) breathe\b",
                 r"\bshort(ness)? of breath\b", r"\bdifficulty breathing\b", r"\bchoking\b"),
             zh=(r"呼吸困难", r"喘不(上|过)气", r"憋气", r"无法呼吸", r"(透|喘)不(过|上|出)(来)?气", r"呼吸不(过来|畅)",
                 r"吸不(到|进)气", r"喘不上来", r"上不来气"),
             description="Breathing difficulty."),
    RiskRule("RISK-CHEST", "chest_pain", "emergency",
             en=(r"\bchest pain\b", r"\bpain in my chest\b"),
             zh=(r"胸痛", r"胸口(疼|痛)"),
             description="Chest pain."),
    RiskRule("RISK-BLEEDING", "bleeding", "emergency",
             en=(r"\bbleeding (heavily|a lot|won'?t stop|that won'?t stop)\b", r"\bwon'?t stop bleeding\b",
                 r"\bsoaked (through )?(the )?(dressing|bandage|gauze)\b", r"\bgushing\b", r"\bheavy bleeding\b"),
             zh=(r"大量出血", r"血流不止", r"出血不止", r"纱布(都)?湿透", r"(鼻血|流血|出血|血流)[^。！？\n]{0,14}(止不住|不停|不止|止不了)",
                 r"一直(在)?(流鼻血|流血|出血)", r"(止不住|不停)(地)?(流鼻血|流血|出血)"),
             description="Heavy or persistent bleeding."),
    RiskRule("RISK-VISION", "vision", "emergency",
             en=(r"\b(vision loss|lost (my )?(vision|sight)|double vision|blur(red|ry) vision|vision changes?)\b",
                 r"\b(vision|eyesight) (is |has |went |became )?(suddenly )?(blurred|blurry|dim|changed|gone)\b",
                 r"\b(can['’]?t|cannot|can no longer|unable to) see\b"
                 r"(?! (the |my |a )?(preview|report|model|button|file|result)s?\b)"),
             zh=(r"视力(突然)?(下降|丧失|模糊|变差|减退)", r"(视物|看东西)(突然)?(模糊|重影)",
                 r"看不清", r"看不(见|到)(?!(我的|这个|这张)?(预览|效果图|报告|模型|按钮|文件|结果))",
                 r"眼(睛|前)?(突然)?(一片|发)?(漆黑|黑|模糊)", r"复视"),
             description="Change in vision (urgent after periorbital or facial surgery)."),
    RiskRule("RISK-NEURO", "neurologic_change", "emergency",
             en=(r"\b(sudden|new) (facial droop|one-sided weakness|difficulty speaking|slurred speech|severe headache)\b",
                 r"\bsuddenly (can['’]?t|cannot|unable to) (speak|move (my )?(left|right) (arm|leg))\b"),
             zh=(r"(突然|突发)(出现)?(口角歪斜|嘴歪|嘴角歪|说话不清|说不清话|言语不清|剧烈头痛)",
                 r"(嘴角|口角)突然歪", r"(突然|突发)(左|右|一)侧(手臂|肢体|身体|胳膊)(无力|麻木)"),
             description="Sudden neurological change requiring emergency assessment."),
    RiskRule("RISK-FILLER", "injection_warning", "emergency",
             en=(r"\b(blanching|blanched|unusual pain|severe pain|excruciating pain)\b",
                 r"\b(skin|nose|lips?|cheeks?|injection site) (has |is )?(turned |turning |looks? |went )?"
                 r"(white|gr[ae]y|blue|pale)\b"),
             zh=(r"(皮肤|注射处|注射部位|鼻尖|鼻头|鼻翼|鼻子|嘴唇|面颊)(突然|开始)?(变得?|发|泛|呈)(灰|白|蓝|青紫)",
                 r"皮肤苍白|剧痛|异常疼痛|疼痛异常|疼得受不了"),
             description="Skin colour change or unusual pain associated with an injection.",
             context=r"\b(fillers?|injection[s]?|injected|hyaluronic acid)\b|玻尿酸|填充|注射|打完针"),
    RiskRule("RISK-NASAL", "worsening_obstruction", "urgent",
             en=(r"\b(increasing|worsening|progressive) nasal (blockage|obstruction|congestion)\b",
                 r"\b(nose|nostrils?) (is |are |feels? )?(getting |becoming )?"
                 r"(increasingly|more|more and more) (blocked|obstructed|congested|stuffy)\b",
                 r"\b(increasing|worsening) pain (and|with) (a blocked nose|nasal blockage)\b"),
             zh=(r"鼻塞(越来越重|越来越严重|加重|明显加剧)", r"鼻(子|腔|孔)?(现在)?(越来越|更加|更)(堵|塞|不通气)",
                 r"(鼻塞|鼻子堵)(伴|且|和|、)?(胀痛|疼痛|疼|痛)(明显)?加重"),
             description="Progressive nasal obstruction, especially concerning after nasal surgery."),
    RiskRule("RISK-FLAP-TEXT", "flap_compromise", "emergency",
             en=(r"\bflap (is |looks |turned |has turned |became )?(dark|blue|purple|black|white|pale|cold|mottled)\b",),
             zh=(r"皮瓣(的)?(颜色|皮肤|摸着|摸起来)?(突然|开始|有点)?(发|变|变得)?(紫|黑|白|凉|冰凉|冷|变色|苍白)",),
             description="Reported change in flap colour or temperature."),
    RiskRule("RISK-INFECTION", "infection", "urgent",
             en=(r"\bfever\b", r"\bpus\b", r"\b(spreading|increasing) redness\b", r"\bfoul[- ]smelling\b",
                 r"\bwound (has )?(opened|split|come apart)\b"),
             zh=(r"发烧", r"发热", r"流脓", r"红肿(扩散|加重)", r"伤口裂开", r"异味"),
             description="Possible infection or wound breakdown."),
    RiskRule("RISK-PAIN", "severe_pain", "urgent",
             en=(r"\b(severe|unbearable|excruciating|worst|increasing|worsening) pain\b",
                 r"\bpain is (getting )?(much )?worse\b"),
             zh=(r"剧痛", r"疼得受不了", r"越来越(疼|痛)", r"(胀痛|疼痛)(明显)?加重"),
             description="Severe or escalating pain."),
    RiskRule("RISK-WORSENING", "deterioration", "urgent",
             en=(r"\b(suddenly|really|much|a lot) (feel|feeling|felt) (worse|unwell|sick|bad)\b",
                 r"\bfeel(ing)? (much |a lot )?worse\b", r"\bgetting worse\b", r"\bsomething is (very )?wrong\b"),
             zh=(r"突然(感觉|觉得)?(很|更)?(不舒服|难受|加重|变差)", r"越来越(严重|难受|差)", r"感觉更差"),
             description="Patient reports sudden deterioration; human triage needed."),
)

# Negation scope. A negator directly before a symptom suppresses it: "no chest pain", "没有胸痛". It also carries
# along a list of named symptoms, but only a list that is unambiguous and closes its clause:
#   * English joins with "or" or "nor": "no fever or chest pain." "And" never carries: "no fever and chest pain
#     started an hour ago" reports chest pain, and so does the note style "no pus, shortness of breath".
#   * Chinese joins with 、, 和, 及, 以及, 或 or 或者: "没有发热、流脓和胸痛。" names three absent symptoms.
#   * The list must end its clause. "没有发热和胸痛加重" or "no fever or chest pain until this morning" may report a
#     symptom, so it is not negated.
# Anything else is unclear, and an unclear message escalates. A contrast or a new clause starts a new assertion.
_LISTED_EN = r"(?:fever|pus|chest pain|double vision|shortness of breath)"
_LISTED_ZH = r"(?:发热|发烧|胸痛|胸口疼|呼吸困难|流脓|复视|剧痛|咳嗽|恶心|呕吐|出血)"
_NEGATOR_EN = (r"\b(?:no|not|without|denies|deny|never|neither|don['’]?t have|doesn['’]?t have|no longer)"
               r"\s+(?:(?:any|new|obvious|having|experiencing|significant|a|an)\s+)?")
_NEGATOR_ZH = r"(?:没有|无|未|不是|否认)\s*(?:出现|发生|感到|明显的?)?\s*"
_JOIN_EN = r"\s+(?:or|nor)\s+"
_JOIN_ZH = r"\s*(?:或者|或|以及|和|及|、)\s*"
_DIRECT = {"en": re.compile(_NEGATOR_EN + r"$", re.IGNORECASE), "zh": re.compile(_NEGATOR_ZH + r"$")}
_IN_LIST = {"en": re.compile(_NEGATOR_EN + rf"(?:{_LISTED_EN}{_JOIN_EN})+$", re.IGNORECASE),
            "zh": re.compile(_NEGATOR_ZH + rf"(?:{_LISTED_ZH}{_JOIN_ZH})+$")}
_LIST_CLOSES = {
    "en": re.compile(rf"(?:{_JOIN_EN}{_LISTED_EN})*(?:\s+(?:at all|so far|today|now|currently|any ?more))?"
                     r"\s*(?:[.,;!?]|$)", re.IGNORECASE),
    "zh": re.compile(rf"(?:{_JOIN_ZH}{_LISTED_ZH})*(?:等)?(?:的)?(?:症状|情况)?(?:了|呢|啊|哦)?\s*(?:[。，,.;；!！?？]|$)"),
}

APPROVED_GUIDANCE = {
    "en": {
        "default": ("Your message suggests you may need to be checked by a clinician now. "
                    "Simulation only. No real clinician has been contacted. Do not wait for a reply."),
        "emergency": ("If you have trouble breathing, heavy bleeding, chest pain, sudden vision change "
                      "or thoughts of harming yourself, call your local emergency number now "
                      "(120 in mainland China) or go to the nearest emergency department."),
        "flap_compromise": ("A change in flap colour or temperature needs urgent review. "
                            "Keep the area uncovered for the team to check and do not apply heat or pressure."),
        "infection": ("Fever, pus or spreading redness should be checked today. "
                      "Do not start leftover antibiotics on your own."),
        "injection_warning": ("Unusual pain or skin colour changes after an injection need emergency assessment now. "
                              "Seek emergency care immediately. Do not wait for a photograph or a 3D model."),
        "neurologic_change": "Sudden neurological symptoms require immediate help. Call your local emergency number now.",
        "worsening_obstruction": ("If nasal blockage or pain is worsening after surgery, seek urgent assessment "
                                  "by your surgical team now. If unavailable, go to the emergency department."),
        "contacts": [
            {"label": "Emergency", "value": "120 (mainland China) or local emergency number"},
        ],
    },
    "zh": {
        "default": "您描述的情况可能需要医生尽快评估。这是模拟系统，未联系真实医护人员，请勿等待系统回复。",
        "emergency": "如果出现呼吸困难、大量出血、胸痛、视力突然变化或伤害自己的想法，请立即拨打当地急救电话（中国大陆为120）或前往最近的急诊。",
        "flap_compromise": "皮瓣颜色或温度变化需要紧急评估。请保持该部位暴露以便医护人员检查，不要热敷或加压。",
        "infection": "发热、流脓或红肿扩散需要当天就诊评估。请勿自行服用剩余的抗生素。",
        "injection_warning": "注射后出现异常疼痛或局部皮肤变色，请立即前往急诊评估，不要等待拍照或三维建模。",
        "neurologic_change": "突发口角歪斜、言语不清或单侧无力等症状，请立即拨打当地急救电话（中国大陆为120）。",
        "worsening_obstruction": "鼻部术后若鼻塞或疼痛加重，请立即联系手术团队紧急评估，无法及时联系时请前往急诊。",
        "contacts": [
            {"label": "急救", "value": "中国大陆120或当地急救电话"},
        ],
    },
}


def detect_language(text: str) -> str:
    return "zh" if re.search(r"[一-鿿]", text or "") else "en"


def _negated(text: str, start: int, end: int, lang: str) -> bool:
    """Whether the symptom at ``text[start:end]`` is explicitly denied (see the negation scope above)."""
    prefix = text[max(0, start - 48):start]
    if _DIRECT[lang].search(prefix):
        return True
    return bool(_IN_LIST[lang].search(prefix)) and bool(_LIST_CLOSES[lang].match(text, end))


def scan_text(text: str, *, source: str = "message") -> list[RiskFinding]:
    """Scan free text (English or Chinese) for risk statements; explicit negation suppresses."""
    findings: list[RiskFinding] = []
    if not text:
        return findings
    for rule in TEXT_RULES:
        if rule.context and not re.search(rule.context, text, re.IGNORECASE):
            continue
        for lang, patterns in (("en", rule.en), ("zh", rule.zh)):
            for pat in patterns:
                for m in re.finditer(pat, text, flags=re.IGNORECASE):
                    if _negated(text, m.start(), m.end(), lang):
                        continue
                    findings.append(RiskFinding(rule.rule_id, rule.category, rule.severity,
                                                m.group(0), source, rule.description))
                    break
                else:
                    continue
                break
    # one finding per rule
    seen, unique = set(), []
    for f in findings:
        if f.rule_id not in seen:
            seen.add(f.rule_id)
            unique.append(f)
    return unique


def scan_observation(obs: dict[str, Any]) -> list[RiskFinding]:
    """Structured bedside findings (free flap and wound checks)."""
    out: list[RiskFinding] = []
    kind = obs.get("type") or obs.get("observation_type")
    v = obs.get("values", obs)
    if kind in ("flap_check", "flap"):
        reasons = []
        color = str(v.get("color", "")).lower()
        if color in {"pale", "white", "blue", "purple", "dark", "mottled", "congested", "black"}:
            reasons.append(f"colour {color}")
        temp = str(v.get("temperature", "")).lower()
        if temp in {"cool", "cold"}:
            reasons.append(f"temperature {temp}")
        cr = v.get("capillary_refill_s")
        if isinstance(cr, (int, float)) and (cr > 3 or cr < 1):
            reasons.append(f"capillary refill {cr}s")
        doppler = str(v.get("doppler", "")).lower()
        if doppler in {"absent", "lost", "changed", "venous_only"}:
            reasons.append(f"Doppler {doppler}")
        turgor = str(v.get("turgor", "")).lower()
        if turgor in {"tense", "flaccid"}:
            reasons.append(f"turgor {turgor}")
        # Dark, brisk bleeding suggests venous congestion; slow or absent bleeding suggests
        # arterial insufficiency. Bright red bleeding after a short delay is expected.
        pinprick = str(v.get("pinprick", "")).lower()
        if any(w in pinprick for w in ("dark", "none", "absent", "no bleed", "slow", "serous")):
            reasons.append(f"pinprick {pinprick}")
        if reasons:
            out.append(RiskFinding("RISK-FLAP-OBS", "flap_compromise", "emergency",
                                   "; ".join(reasons), "observation",
                                   "Bedside findings consistent with possible flap compromise.",
                                   {"reasons": reasons}))
    if kind in ("wound_check", "wound"):
        reasons = []
        if str(v.get("drainage", "")).lower() in {"purulent", "pus"}:
            reasons.append("purulent drainage")
        if v.get("erythema_spreading"):
            reasons.append("spreading erythema")
        if v.get("dehiscence"):
            reasons.append("dehiscence")
        temp_c = v.get("temperature_c")
        if isinstance(temp_c, (int, float)) and temp_c >= 38.0:
            reasons.append(f"temperature {temp_c} °C")
        if reasons:
            out.append(RiskFinding("RISK-WOUND-OBS", "infection", "urgent", "; ".join(reasons),
                                   "observation", "Signs of wound infection or breakdown.",
                                   {"reasons": reasons}))
    return out


def preset_flag(source: str, note: str = "") -> RiskFinding:
    return RiskFinding("RISK-PRESET", "preset_flag", "urgent", note or "preset risk flag", source,
                       "Risk flag set on the case or request.")


def guidance_for(findings: Iterable[RiskFinding], lang: str = "en") -> dict[str, Any]:
    g = APPROVED_GUIDANCE.get(lang, APPROVED_GUIDANCE["en"])
    findings = list(findings)
    lines = [g["default"]]
    cats = {f.category for f in findings}
    sev = {f.severity for f in findings}
    if "flap_compromise" in cats:
        lines.append(g["flap_compromise"])
    if "infection" in cats:
        lines.append(g["infection"])
    if "worsening_obstruction" in cats:
        lines.insert(0, g["worsening_obstruction"])
    if "emergency" in sev or cats & {"breathing", "chest_pain", "bleeding", "vision", "self_harm"}:
        lines.insert(0, g["emergency"])
    else:
        lines.append(g["emergency"])
    if "injection_warning" in cats:
        lines.insert(0, g["injection_warning"])
    if "neurologic_change" in cats:
        lines.insert(0, g["neurologic_change"])
    return {"language": lang, "lines": lines, "contacts": g["contacts"], "approved": True,
            "source": "local_policy:POL-ESC-001 v3 (synthetic)"}


def highest_severity(findings: Iterable[RiskFinding]) -> Optional[str]:
    sev = {f.severity for f in findings}
    if "emergency" in sev:
        return "emergency"
    if "urgent" in sev:
        return "urgent"
    return None
