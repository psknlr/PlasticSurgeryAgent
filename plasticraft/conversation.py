"""Conversation agent: the chat front door for patients, proxies, clinicians, trainees and staff.

Every message goes through the same server-side controls as the REST API:

1. Safety first. Each message is scanned for risk statements before anything else. A finding
   escalates (approved guidance and contacts are shown first, the care team is alerted with
   essential details only, queued preview work is cancelled) and routine handling stops.
2. Role-aware intents. Patients see only signed summaries and approved explanations, can record
   their own experience, request a preview (with consent; a clinician confirms the region) and
   withdraw consent for image generation. Clinicians open runs, answer the one or two questions
   a run asks, check status and sign drafts with an explicit digest confirmation. Trainees work
   through staged teaching cases. Quality staff manage pathway status.
3. Nothing here bypasses the supervisor: runs, events and decisions are the same calls the API
   makes, so authorization, budgets, the reviewer and the approval digest all apply.

Replies are deterministic templates in English or Chinese, plus structured cards for the UI.
"""

from __future__ import annotations

import re
from datetime import timedelta
from typing import Any, Optional

from .agents.writer import LABEL_NAMES
from .domain import TERMINAL_STATES, Principal, Role, RunState
from .retrieval.search import SearchScope
from .risk import RiskFinding, detect_language, guidance_for, scan_text
from .util import fmt_ts, parse_ts

S = RunState
CASE_RE = re.compile(r"\bSYN-\d{2}\b", re.I)
ROUTE_RE = re.compile(r"\bR([1-7])\b")
RUN_RE = re.compile(r"\bRUN-[A-Za-z0-9-]+\b")
SIGN_RE = re.compile(r"\b(?:sign|签署|签名)\s*[:：]?\s*([0-9a-f]{8})\b", re.I)

T: dict[str, dict[str, str]] = {
    "en": {
        "greet_patient": "Hello. I can show summaries your care team has signed, share approved information, record "
                         "how you are feeling in your own words, and pass requests to your care team. If you feel "
                         "unwell, tell me straight away.",
        "greet_clinician": "Ready. Try “review SYN-01 R1 R2 R6 follow-up”, answer a pending question, ask for "
                           "“status”, or “approve” a draft.",
        "greet_trainee": "Ready for a staged teaching case. Say “start” to begin; you answer before any feedback.",
        "greet_staff": "Ready. Ask for “pathways”, or “suspend R7 <reason>” / “enable R7”.",
        "escalated": "Simulated alert recorded.",
        "escalated_staff": "Escalation {esc} raised and routed to {to}; acknowledgement due by {deadline}.",
        "no_case": "Please tell me which case this is about (for example SYN-01).",
        "no_access": "You don't have access to that case.",
        "preview_requested": "A simulated request was recorded. A clinician first confirms the area to "
                             "change. A preview is an illustration for discussion — it cannot predict your result.",
        "preview_no_consent": "Previews need your separate consent for image generation, and it isn't on file. Your "
                              "care team can discuss this with you.",
        "withdrawn": "Your consent for image generation is withdrawn. Preview work has stopped and no previews will be "
                     "stored.",
        "withdraw_confirm": "You can withdraw your consent for previews at any time. Withdrawing stops preview work and "
                            "removes the previews already made, signed ones included, and it cannot be undone. Nothing "
                            "has changed yet. To withdraw now, reply “withdraw”.",
        "withdraw_research": "Research consent is separate from consent for previews, and nothing has changed. This chat "
                             "cannot change research consent: to withdraw from research, tell your care team or the "
                             "research contact named on your consent form. To stop previews instead, reply "
                             "“withdraw previews”.",
        "withdraw_failed": "Your consent for previews could not be withdrawn here. Please ask your care team to record it.",
        "no_summary": "There is no signed summary for you yet. Your care team reviews results before you see them.",
        "summary_intro": "Summary signed by {signer} on {date}:",
        "recorded": "Thank you. I've recorded this in your own words for your care team (patient-reported, {time}).",
        "forwarded": "A simulated question was recorded. A clinician checks the answer before you see it.",
        "explanation": "Approved information:",
        "help_patient": "I can help with: your signed summary, approved information about your care, recording how "
                        "you feel, a preview request (with consent) and withdrawing consent for previews.",
        "status_RUNNING": "Your care team's review is in progress.",
        "status_NEED_INPUT": "Your care team needs one more detail before continuing.",
        "status_RETAKE": "A new photo is needed. {detail}",
        "status_REVIEW_REQUIRED": "A clinician is reviewing the summary.",
        "status_PENDING_APPROVAL": "A clinician is reviewing the summary.",
        "status_RELEASED": "Your signed summary is available — ask me for “my summary”.",
        "status_ESCALATE": "The simulated alert is open. Contact your clinical team directly.",
        "status_CANCELLED": "This request was stopped. Your care team can start a new one with you.",
        "status_BLOCKED_AUTH": "This request can't continue until your access is confirmed.",
        "status_BUDGET_STOP": "Your care team will continue this review.",
        "status_REJECTED": "Your care team will follow up with you directly.",
        "status_none": "There is no open request for you right now.",
    },
    "zh": {
        "greet_patient": "您好。我可以为您展示医疗团队已签署的总结、提供经审核的信息、按您的原话记录您的感受，并把请求转交给医疗团队。"
                         "如有不适，请立即告诉我。",
        "greet_clinician": "已就绪。可输入“review SYN-01 R1 R2 R6 随访”、回答待解决的问题、查询“状态”或“批准”草稿。",
        "greet_trainee": "分阶段教学病例已就绪。输入“开始”。您需先作答，之后才会看到反馈。",
        "greet_staff": "已就绪。可查询“pathways”，或“suspend R7 <原因>”/“enable R7”。",
        "escalated": "已记录模拟告警。",
        "escalated_staff": "已发起上报 {esc}，发送给 {to}；需在 {deadline} 前确认。",
        "no_case": "请告诉我是哪个病例（例如 SYN-01）。",
        "no_access": "您无权访问该病例。",
        "preview_requested": "已记录模拟请求。医生会先确认需要调整的部位。预览图仅用于沟通示意，无法预测手术结果。",
        "preview_no_consent": "生成预览图需要您单独签署图像生成同意书，目前未见记录。医疗团队可以与您沟通此事。",
        "withdrawn": "已撤回您对图像生成的同意。预览相关工作已停止，不会保存任何预览图。",
        "withdraw_confirm": "您可以随时撤回预览图授权。撤回后预览相关工作会停止，已生成的预览图（包括已签署的）会被移除，且无法恢复。"
                            "目前尚未做任何更改。如需立即撤回，请回复“撤回”。",
        "withdraw_research": "科研同意与预览图授权是分开的，目前未做任何更改。本对话无法更改科研同意；如需退出科研，请告知您的医疗团队"
                             "或同意书上列出的研究联系人。如需停止生成预览图，请回复“撤回预览”。",
        "withdraw_failed": "未能在此撤回您的预览图授权，请联系医疗团队代为记录。",
        "no_summary": "目前还没有经医生签署的总结。结果会先由医疗团队审核，然后再向您展示。",
        "summary_intro": "{signer} 于 {date} 签署的总结：",
        "recorded": "谢谢。我已按您的原话为医疗团队记录（患者自述，{time}）。",
        "forwarded": "已记录模拟问题。答复经医生审核后才会向您展示。",
        "explanation": "经审核的信息：",
        "help_patient": "我可以帮助您：查看已签署的总结、了解经审核的护理信息、记录您的感受、申请预览图（需同意书）以及撤回预览同意。",
        "status_RUNNING": "医疗团队正在审核。",
        "status_NEED_INPUT": "医疗团队还需要一项信息才能继续。",
        "status_RETAKE": "需要重新拍摄照片。{detail}",
        "status_REVIEW_REQUIRED": "医生正在审核总结。",
        "status_PENDING_APPROVAL": "医生正在审核总结。",
        "status_RELEASED": "已签署的总结可以查看了，请说“我的总结”。",
        "status_ESCALATE": "模拟告警尚未解除，请直接联系医护人员。",
        "status_CANCELLED": "该请求已停止。医疗团队可以与您重新发起。",
        "status_BLOCKED_AUTH": "在确认您的访问权限之前，该请求无法继续。",
        "status_BUDGET_STOP": "医疗团队将继续这项审核。",
        "status_REJECTED": "医疗团队会直接与您跟进。",
        "status_none": "目前没有您的待处理请求。",
    },
}

# Approved patient explanations keyed by the claim keys of approved sources (synthetic wording).
PATIENT_EXPLANATIONS: dict[str, dict[str, str]] = {
    "photo.cannot_assess_function": {
        "en": "Photographs show the shape of your nose. They cannot show how well you breathe; a short breathing "
              "questionnaire or a test in clinic does that.",
        "zh": "照片可以显示鼻子的外形，但无法反映呼吸功能；呼吸情况需要通过简短的问卷或门诊检查来评估。"},
    "schnos.measures_function": {
        "en": "Breathing after nose surgery is assessed with a short questionnaire about blockage, or with tests in "
              "clinic — not from photographs.",
        "zh": "鼻部手术后的呼吸情况通过关于鼻塞的简短问卷或门诊检查来评估，而不是通过照片。"},
    "preview.not_prediction": {
        "en": "A preview image is an illustration to help discussion. It cannot predict your surgical result, "
              "recovery or how satisfied you will be.",
        "zh": "预览图只是帮助沟通的示意图，无法预测手术结果、恢复过程或您的满意程度。"},
    "policy.preview": {
        "en": "A preview needs your separate consent for image generation, a clinician to confirm the area, and a "
              "visible label on every image.",
        "zh": "生成预览图需要您单独同意图像生成、由医生确认调整部位，并且每张图都会带有明显标识。"},
    "wound.scale_required": {
        "en": "To measure a wound from a photo, a small ruler must be in the picture, level with the wound.",
        "zh": "要通过照片测量伤口，拍照时需在伤口旁放置与伤口同一平面的小尺子。"},
    "photo.standards": {
        "en": "Follow-up photos should be taken from the same angles, distance and lighting each time, with a ruler "
              "when measurements are needed.",
        "zh": "复查照片应每次使用相同的角度、距离和光线拍摄；需要测量时请放置尺子。"},
    "measure.uncertainty": {
        "en": "Measurements from photos have a small margin of error, so tiny differences are not reported as change.",
        "zh": "通过照片测量存在一定误差，因此非常小的差异不会被视为变化。"},
    "bleph.emergency_signs": {
        "en": "After eyelid surgery, severe pain, a swollen or tense eye, or any change in vision needs emergency care "
              "straight away.",
        "zh": "眼睑手术后如出现剧烈疼痛、眼部肿胀或发紧，或任何视力变化，需要立即急诊处理。"},
    "flap.signs": {
        "en": "Your team checks the colour, warmth and firmness of the flap regularly; tell them at once if it looks "
              "darker or feels cooler.",
        "zh": "医护人员会定期检查皮瓣的颜色、温度和张力；如发现颜色变深或变凉，请立即告知。"},
    "policy.release": {
        "en": "Results are shown to you only after your clinician has reviewed and signed them.",
        "zh": "结果只有在医生审核并签署后才会向您展示。"},
}

PREVIEW_RE = re.compile(r"how (i|i'd|i would) (might )?look|preview|simulat|before.?and.?after image|预览|效果图|模拟", re.I)
WITHDRAW_RE = re.compile(
    r"\b(withdraw|revoke)\b.{0,40}\b(consent|permission|previews?|images?|photos?)\b|"
    r"stop using my (photo|image)|delete my preview|"
    r"(?:撤回|撤销|取消|不同意|停止|删除)[^，。！？,!?]{0,16}(?:预览|效果图|生成图|照片|图像|授权|同意)|"
    r"(?:预览|效果图|照片|图像)[^，。！？,!?]{0,12}(?:撤回|撤销|不同意|删除)|"
    r"^\s*(?:撤回|撤销|withdraw|revoke)[。.!！\s]*$", re.I)


KEEP_RE = re.compile(r"不(?:要|想|会|打算)?(?:撤回|撤销|取消|删除)|"
                     r"\b(?:not|never|don't)\s+(?:want to )?(?:withdraw|revoke|delete)", re.I)
RESEARCH_RE = re.compile(r"\b(research|study|studies|trials?|registry)\b|研究|科研|试验", re.I)
PREVIEW_SCOPE_RE = re.compile(r"\b(previews?|images?|photos?|pictures?)\b|预览|效果图|生成图|照片|图像|图片", re.I)
ASKS_RE = re.compile(r"[?？]\s*$|(?:吗|呢|么)\s*$|^\s*(?:can|could|may|might|how|what|when|why|should|do|does|is|"
                     r"are|will|would|if)\b|可以|能|是否|怎么|怎样|如何|什么时候", re.I)


def withdrawal_request(text: str) -> str:
    """What a withdrawal message asks for, read clause by clause.

    ``"previews"``: an explicit request to withdraw consent for image generation, acted on at once.
    ``"confirm"``: withdrawal asked about, or asked for as a question ("Can I withdraw consent later?"). Withdrawal
    is irreversible, so the patient is told what it does and asked to confirm. ``"research"``: research consent,
    which this chat cannot change. ``""``: no withdrawal, including "I don't want to withdraw"."""
    parts = re.split(r"([，。！？,!?;；]|\bbut\b|但是)", text, flags=re.I)
    kinds = set()
    for i in range(0, len(parts), 2):
        clause = parts[i] + (parts[i + 1] if i + 1 < len(parts) else "")
        if not WITHDRAW_RE.search(parts[i]) or KEEP_RE.search(parts[i]):
            continue
        if RESEARCH_RE.search(clause) and not PREVIEW_SCOPE_RE.search(clause):
            kinds.add("research")
        elif ASKS_RE.search(clause.strip()):
            kinds.add("confirm")
        else:
            kinds.add("previews")
    return next((k for k in ("previews", "confirm", "research") if k in kinds), "")


def withdrawing(text: str) -> bool:
    """Whether the message mentions withdrawing consent in any form (see ``withdrawal_request``)."""
    return bool(withdrawal_request(text))


SUMMARY_RE = re.compile(r"\b(my )?(summary|results?|report)\b|what changed|结果|总结|报告", re.I)
STATUS_RE = re.compile(r"\bstatus\b|progress|where are we|进度|状态", re.I)
HELP_RE = re.compile(r"^\s*(help|hi|hello|hey|你好|帮助)\b", re.I)
REPORT_RE = re.compile(r"\b(i feel|i'm feeling|i am feeling|my (nose|breathing|wound|eye|scar|pain|swelling)|"
                       r"breathing is|it hurts|feels? (better|worse|blocked))\b|我觉得|我感觉|呼吸|疼|肿", re.I)
QUESTION_RE = re.compile(r"\?|？|^(what|why|how|when|can|should|is|are|do|does)\b|吗|什么|怎么|为什么|多久", re.I)
APPROVE_RE = re.compile(r"^\s*(approve|sign off|批准)\b", re.I)
REJECT_RE = re.compile(r"^\s*(reject|驳回)\b\s*[:：]?\s*(.*)$", re.I)
OPEN_RE = re.compile(r"\b(review|open|start|analy[sz]e)\b|复查|审核|开始", re.I)
SKIP_RE = re.compile(r"\b(skip|don'?t know|unknown|not sure)\b|跳过|不知道|不确定", re.I)
REGION_RE = re.compile(r"\bconfirm\b.*\b(nose|region)\b|确认.*(鼻|区域)", re.I)
RESCOPE_RE = re.compile(r"\b(extend|rescope|more budget)\b|追加|延长", re.I)
PURPOSE_WORDS = [
    (re.compile(r"follow.?up|随访|复查", re.I), "followup"),
    (re.compile(r"pre.?op|consult|术前", re.I), "preop_review"),
    (re.compile(r"simulation|twin|模拟", re.I), "simulation_research"),
    (re.compile(r"research|研究", re.I), "research"),
    (re.compile(r"teach|教学", re.I), "teaching"),
    (re.compile(r"preview|预览", re.I), "aesthetic_preview"),
]


class ConversationAgent:
    def __init__(self, system: Any):
        self.sys = system
        self.sup = system.supervisor
        self.store = system.store
        self.clock = system.clock

    # ------------------------------------------------------------------------------------------
    def start(self, principal: Principal, *, case_ref: Optional[str] = None,
              lang: Optional[str] = None, run_id: Optional[str] = None) -> tuple[int, dict]:
        linked = None
        if run_id:
            linked = self.store.get_run(run_id)
            if not linked or linked["tenant_id"] != principal.tenant_id or not principal.has_case(linked["case_ref"]):
                return 404, {"error": "not_found", "reason": "run not found or not accessible"}
            case_ref = case_ref or linked["case_ref"]
            if linked["case_ref"] != case_ref:
                return 400, {"error": "invalid", "reason": "the run belongs to another case"}
        if case_ref:
            case = self.sys.case(case_ref)
            if not case or not self._can_see_case(principal, case):
                return 403, {"error": "forbidden", "reason": "no access to this case"}
        elif principal.role in (Role.PATIENT.value, Role.PROXY.value):
            own = self.sys.cases(principal)
            case_ref = own[0]["case_ref"] if own else None
        elif principal.role == Role.TRAINEE.value:
            own = self.sys.cases(principal)
            case_ref = own[0]["case_ref"] if own else None
        n = self.store.next_counter("conversation")
        case = self.sys.case(case_ref) if case_ref else None
        conv = {"conversation_id": f"CONV-{n:04d}", "tenant_id": principal.tenant_id, "user_id": principal.user_id,
                "role": principal.role, "case_ref": case_ref, "lang": lang or (case or {}).get("language", "en"),
                "created_at": self.clock.now_str(), "messages": [], "run_ids": [], "pending": None,
                "client_ids": {}, "teaching": None}
        if linked is not None and principal.role not in (Role.PATIENT.value, Role.PROXY.value):
            conv["run_ids"].append(linked["run_id"])
        greet = {"patient": "greet_patient", "proxy": "greet_patient", "trainee": "greet_trainee",
                 "quality_ops": "greet_staff"}.get(principal.role, "greet_clinician")
        self._say(conv, self._t(conv["lang"], greet), cards=[])
        self.store.put_conversation(conv)
        return 201, self.view(conv)

    def get(self, conversation_id: str, principal: Principal) -> tuple[int, dict]:
        conv = self.store.get_conversation(conversation_id)
        if not conv or conv["user_id"] != principal.user_id:
            return 404, {"error": "not_found"}
        return 200, self.view(conv)

    def view(self, conv: dict) -> dict:
        return {k: v for k, v in conv.items() if k not in ("client_ids",)}

    # ------------------------------------------------------------------------------------------
    def send(self, conversation_id: str, principal: Principal, text: str, *,
             client_message_id: Optional[str] = None) -> tuple[int, dict]:
        conv = self.store.get_conversation(conversation_id)
        if not conv or conv["user_id"] != principal.user_id:
            return 404, {"error": "not_found"}
        text = (text or "").strip()
        if not text:
            return 400, {"error": "empty_message"}
        # Intake must see symptoms at the end of a pasted history: the whole message is scanned first, and only a
        # routine message is cut to 4,000 characters before the rule-based routing.
        findings = scan_text(text, source="conversation")
        if not findings:
            text = text[:4000]
        if client_message_id and client_message_id in conv["client_ids"]:
            idx = conv["client_ids"][client_message_id]
            if conv["messages"][idx - 1]["text"] == text:
                return 200, {"duplicate": True, "reply": conv["messages"][idx], "conversation": self.view(conv)}
            if not findings:
                return 409, {"error": "message_id_conflict"}
            # A different alert must not be lost behind a prior routine reply.
            client_message_id = None
        if re.search(r"[一-鿿]", text):
            conv["lang"] = "zh"
        elif re.search(r"[A-Za-z]{3,}", text) and not re.search(r"[一-鿿]", text) and len(text) > 12:
            conv["lang"] = "en"
        lang = conv["lang"]
        msg_no = len(conv["messages"])
        conv["messages"].append({"id": f"{conversation_id}-M{msg_no:03d}", "role": "user", "text": text,
                                 "at": self.clock.now_str(), "user_id": principal.user_id})
        m = CASE_RE.search(text)
        if m and principal.role not in (Role.PATIENT.value, Role.PROXY.value):
            ref = m.group(0).upper()
            case = self.sys.case(ref)
            if case and self._can_see_case(principal, case):
                conv["case_ref"] = ref
        # 1. safety first, for every role: the alert is raised before anything else in the message is acted on
        if findings:
            reply = self._escalate(conv, principal, text, findings, lang)
            if (conv.get("case_ref") and principal.role in (Role.PATIENT.value, Role.PROXY.value)
                    and withdrawal_request(text) == "previews"):
                self._withdraw_alongside_alert(principal, conv["case_ref"], reply, lang)
        else:
            reply = self._route(conv, principal, text, lang)
        reply_idx = len(conv["messages"])
        self._say(conv, reply["text"], cards=reply.get("cards", []), run_id=reply.get("run_id"))
        if client_message_id:
            conv["client_ids"][client_message_id] = reply_idx
        self.store.put_conversation(conv)
        return 200, {"reply": conv["messages"][reply_idx], "conversation": self.view(conv)}

    # -- safety ----------------------------------------------------------------------------------
    def _escalate(self, conv: dict, principal: Principal, text: str, findings: list, lang: str) -> dict:
        guidance = guidance_for(findings, lang)
        cards: list[dict] = [{"type": "guidance", "lines": guidance["lines"], "contacts": guidance["contacts"],
                              "source": guidance["source"]}]
        case_ref = conv.get("case_ref")
        esc_ids: list[str] = []
        if case_ref and self._can_see_case(principal, self.sys.case(case_ref)):
            # Send the event once. The supervisor cancels sibling runs under a case-level lock.
            closed = {s.value for s in TERMINAL_STATES}
            active = [r for r in self.store.list_runs(case_ref=case_ref, tenant_id=principal.tenant_id, limit=200)
                      if r["state"] not in closed and r["state"] != S.BLOCKED_AUTH.value]
            n = len(conv["messages"])
            for r in active:
                st, resp = self.sup.append_events(r["run_id"], principal, [{
                    "event_id": f"EV-{conv['conversation_id']}-{n:03d}-{r['run_id']}", "type": "message",
                    "payload": {"text": text}}], expected_revision=None, advance=False)
                if st == 200:
                    esc_ids += resp["run"].get("escalations", [])
                    if r.get("created_by") == principal.user_id:
                        self._link(conv, r["run_id"])
                    break
            if not esc_ids:
                case = self.sys.case(case_ref)
                route = "R7" if PREVIEW_RE.search(text) else case.get("default_route", "R2")
                purpose = "aesthetic_preview" if route == "R7" else ("followup" if principal.role != Role.TRAINEE.value
                                                                     else "teaching")
                st, resp = self.sup.create_run(principal, {"case_ref": case_ref, "purpose": purpose, "routes": [route],
                                                           "message": text})
                run = resp.get("run") or {}
                if run.get("run_id"):
                    self._link(conv, run["run_id"])
                esc_ids += run.get("escalations", [])
        for eid in dict.fromkeys(esc_ids):
            esc = self.store.get_escalation(eid)
            if esc:
                cards.append({"type": "escalation", "escalation_id": eid, "state": esc["state"],
                              "severity": esc["severity"], "ack_deadline": esc["ack_deadline"],
                              "primary": esc.get("primary") if principal.role in (Role.SURGEON.value,
                                                                                  Role.FOLLOWUP_STAFF.value) else None})
        lines = list(guidance["lines"])
        if any(c.get("state") in ("delivery_failed", "manual_required") for c in cards):
            lines.append("模拟通知未送达或未确认，请直接联系医护人员。" if lang == "zh" else
                         "Simulated delivery or acknowledgement failed. Contact your clinical team directly.")
        return {"text": "\n".join(lines), "cards": cards}

    # -- routing by role -----------------------------------------------------------------------------
    def _route(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        role = principal.role
        if role in (Role.PATIENT.value, Role.PROXY.value):
            return self._patient(conv, principal, text, lang)
        if role == Role.TRAINEE.value:
            return self._trainee(conv, principal, text, lang)
        if role == Role.QUALITY_OPS.value:
            return self._quality(conv, principal, text, lang)
        return self._clinician(conv, principal, text, lang)

    # -- patients and proxies ---------------------------------------------------------------------------
    def _patient(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        case_ref = conv.get("case_ref")
        if not case_ref:
            return {"text": self._t(lang, "no_case")}
        case = self.sys.case(case_ref)
        request = withdrawal_request(text)
        if request == "previews" and principal.role in (Role.PATIENT.value, Role.PROXY.value):
            return self._withdraw(conv, principal, case, lang)
        active = self.sys.escalations.for_case(principal.tenant_id, case_ref)
        if active:
            if REPORT_RE.search(text):
                self._record_report(conv, principal, case, text, lang)
            g = guidance_for([RiskFinding(**finding) for finding in active["findings"]], lang)
            return {"text": "\n".join(g["lines"]), "cards": [{"type": "guidance", **g}]}
        if request:   # asked as a question, or about research consent: explain, change nothing
            if request == "research":
                self.store.audit(action="consent.research_withdrawal_asked", actor=principal.user_id,
                                 tenant_id=principal.tenant_id, case_ref=case_ref, detail={"channel": "conversation"})
            return {"text": self._t(lang, "withdraw_" + request)}
        if PREVIEW_RE.search(text):
            return self._preview_request(conv, principal, case, lang)
        if STATUS_RE.search(text):
            return self._patient_status(conv, principal, case, lang)
        if SUMMARY_RE.search(text):
            return self._patient_summary(principal, case, lang)
        if HELP_RE.search(text):
            return {"text": self._t(lang, "help_patient")}
        if REPORT_RE.search(text) and not QUESTION_RE.search(text):
            return self._record_report(conv, principal, case, text, lang)
        if QUESTION_RE.search(text):
            return self._patient_question(conv, principal, case, text, lang)
        return {"text": self._t(lang, "help_patient")}

    def _withdraw_alongside_alert(self, principal: Principal, case_ref: str, reply: dict, lang: str) -> None:
        """A withdrawal in a message that also raised an alert. The alert is already out; a failed withdrawal must
        not lose the guidance, so it is reported in the reply instead of raising."""
        try:
            self.sup.withdraw_previews(principal, case_ref)
        except Exception as exc:  # the patient still gets the guidance and is told to ask their team
            self.store.audit(action="consent.withdrawal_failed", actor=principal.user_id, tenant_id=principal.tenant_id,
                             case_ref=case_ref, detail={"error": type(exc).__name__, "channel": "conversation"})
            reply["text"] += "\n" + self._t(lang, "withdraw_failed")
            return
        reply.setdefault("cards", []).append({"type": "consent", "scope": "image_generation", "status": "withdrawn"})

    def _withdraw(self, conv: dict, principal: Principal, case: dict, lang: str) -> dict:
        self.sup.withdraw_previews(principal, case["case_ref"])
        return {"text": self._t(lang, "withdrawn"), "cards": [{"type": "consent", "scope": "image_generation",
                                                               "status": "withdrawn"}]}

    def _preview_request(self, conv: dict, principal: Principal, case: dict, lang: str) -> dict:
        ok, _why = self.sys.policy.consent_ok(case, "aesthetic_preview")
        if not ok or principal.role != Role.PATIENT.value:
            return {"text": self._t(lang, "preview_no_consent"),
                    "cards": [self._explanation_card("policy.preview", lang)]}
        st, resp = self.sup.create_run(principal, {"case_ref": case["case_ref"], "purpose": "aesthetic_preview",
                                                   "routes": ["R7"], "lang": lang})
        run = resp.get("run") or {}
        if run.get("run_id"):
            self._link(conv, run["run_id"])
        if st >= 400:
            return {"text": self._t(lang, "status_BLOCKED_AUTH"), "run_id": run.get("run_id")}
        return {"text": self._t(lang, "preview_requested"), "run_id": run.get("run_id"),
                "cards": [self._explanation_card("preview.not_prediction", lang),
                          {"type": "request", "run_id": run.get("run_id"), "status": self._patient_state(run, lang)}]}

    def _patient_status(self, conv: dict, principal: Principal, case: dict, lang: str) -> dict:
        runs = self._runs(conv, principal, case["case_ref"])
        if not runs:
            released = self._released_for_patient(principal, case)
            return {"text": self._t(lang, "status_RELEASED" if released else "status_none")}
        run = runs[0]
        return {"text": self._patient_state(run, lang), "run_id": run["run_id"]}

    def _patient_state(self, run: dict, lang: str) -> str:
        state = run.get("state", "RUNNING")
        detail = ""
        if state == S.RETAKE.value:
            g = next((g for g in run.get("gaps", {}).values() if g["type"] == "retake" and g["status"] == "asked"), None)
            detail = g["text"] if g else ""
        return self._t(lang, f"status_{state}").format(detail=detail).strip()

    def _released_for_patient(self, principal: Principal, case: dict) -> Optional[dict]:
        best = None
        for r in self.store.list_runs(case_ref=case["case_ref"], tenant_id=principal.tenant_id, limit=200):
            if r["state"] == S.RELEASED.value and not r.get("preview_revoked_at") and (r.get("draft") or {}).get("patient"):
                if best is None or (r.get("released_at") or "") > (best.get("released_at") or ""):
                    best = r
        return best

    def _patient_summary(self, principal: Principal, case: dict, lang: str) -> dict:
        run = self._released_for_patient(principal, case)
        if run is None:
            return {"text": self._t(lang, "no_summary")}
        doc = run["draft"]["patient"]
        signer = self.sys.identity.user(run["release"]["signed_by"])
        intro = self._t(lang, "summary_intro").format(signer=signer.display_name if signer else "your clinician",
                                                      date=(run.get("released_at") or "")[:10])
        lines = [intro] + [f"• {p['text']}" for p in doc["paragraphs"]] + [f"• {l['text']}" for l in doc["limits"]]
        return {"text": "\n".join(lines), "run_id": run["run_id"],
                "cards": [{"type": "patient_summary", "run_id": run["run_id"], "revision": run["revision"],
                           "paragraphs": doc["paragraphs"], "limits": doc["limits"],
                           "signed_by": signer.display_name if signer else None,
                           "released_at": run.get("released_at"),
                           "previews": [v for p in doc["paragraphs"] for v in (p.get("previews") or [])]}]}

    def _record_report(self, conv: dict, principal: Principal, case: dict, text: str, lang: str) -> dict:
        n = self.store.next_counter(f"rec:{case['case_ref']}")
        now = self.clock.now_str()
        rec = {"ref": f"{case['case_ref']}-REPORT-{n:02d}", "case_ref": case["case_ref"],
               "tenant_id": principal.tenant_id, "kind": "patient_report", "label": "patient_reported",
               "title": "Patient report (own words)", "event_at": now, "first_seen_at": now, "recorded_at": now,
               "submitted_at": now, "version": 1, "identifiable": True,
               "source": {"type": "patient" if principal.role == Role.PATIENT.value else "proxy",
                          "by": principal.user_id, "channel": "conversation", "verified": True},
               "payload": {"text": text, "lang": lang}}
        self.store.put_case_record(rec)
        self.store.audit(action="patient_report.recorded", actor=principal.user_id, tenant_id=principal.tenant_id,
                         case_ref=case["case_ref"], detail={"ref": rec["ref"]})
        return {"text": self._t(lang, "recorded").format(time=fmt_ts(parse_ts(now))[11:16]),
                "cards": [{"type": "patient_report", "ref": rec["ref"], "label": LABEL_NAMES["patient_reported"],
                           "recorded_at": now}]}

    def _patient_question(self, conv: dict, principal: Principal, case: dict, text: str, lang: str) -> dict:
        scope = SearchScope(tenant_id=principal.tenant_id, purpose="patient_education", as_of=self.clock.now_str(),
                            indexes=["literature", "policy"], lang=lang)
        res = self.sys.kb.search(text, scope, max_rewrites=1, top_n=4)
        keys: list[str] = []
        for item in res["supporting"]:
            p = self.sys.kb.get(item["passage_id"]) or {}
            for k in p.get("supports", []):
                if k in PATIENT_EXPLANATIONS and k not in keys:
                    keys.append(k)
        if keys:
            cards = [self._explanation_card(k, lang, res) for k in keys[:2]]
            return {"text": "\n".join([self._t(lang, "explanation")] + [f"• {c['text']}" for c in cards]),
                    "cards": cards}
        # nothing approved for patients matches: ask the care team (draft awaits signature)
        st, resp = self.sup.create_run(principal, {"case_ref": case["case_ref"], "purpose": "patient_education",
                                                   "routes": ["R6"], "question": text, "lang": lang})
        run = resp.get("run") or {}
        if run.get("run_id"):
            self._link(conv, run["run_id"])
        return {"text": self._t(lang, "forwarded"), "run_id": run.get("run_id")}

    def _explanation_card(self, key: str, lang: str, res: Optional[dict] = None) -> dict:
        text = PATIENT_EXPLANATIONS[key].get(lang) or PATIENT_EXPLANATIONS[key]["en"]
        sources = []
        if res:
            sources = [{"passage_id": i["passage_id"], "locator": i["locator"]} for i in res["supporting"]
                       if key in (self.sys.kb.get(i["passage_id"]) or {}).get("supports", [])][:2]
        return {"type": "explanation", "key": key, "text": text, "sources": sources, "approved": True}

    # -- clinicians and researchers -----------------------------------------------------------------------
    def _clinician(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        run = self._current_run(conv, principal, text)
        intent = RUN_RE.sub(" ", text)     # identifiers never trigger intents ("status RUN-…" is not "run")
        m = SIGN_RE.search(text)
        if m:
            return self._sign(conv, principal, m.group(1), lang)
        if APPROVE_RE.search(text):
            return self._approve_prompt(conv, principal, run, lang)
        mr = REJECT_RE.search(text)
        if mr:
            return self._reject(conv, principal, run, mr.group(2).strip() or "rejected in conversation")
        if STATUS_RE.search(intent) and not _parse_orientation(intent):
            if run:
                return self._run_reply(run, f"{run['run_id']} is {run['state']}: {run.get('state_reason', '')}")
            return {"text": "No run in this conversation yet. Name a case, e.g. “review SYN-03 follow-up”."}
        if run and run["state"] in (S.NEED_INPUT.value, S.RETAKE.value) and not OPEN_RE.search(intent):
            ans = self._answer(conv, principal, run, intent)
            if ans:
                return ans
        if RESCOPE_RE.search(intent) and run and run["state"] == S.BUDGET_STOP.value:
            st, resp = self.sup.append_events(run["run_id"], principal, [{
                "event_id": f"EV-{conv['conversation_id']}-{len(conv['messages']):03d}", "type": "rescope",
                "payload": {"extra_rounds": 2, "extra_calls": 6}}], expected_revision=None)
            return self._run_reply(resp.get("run") or run, "Budget extended by authorized staff; continuing.")
        if OPEN_RE.search(intent) and conv.get("case_ref"):
            return self._open_run(conv, principal, text, lang)
        if QUESTION_RE.search(intent):
            return self._evidence(principal, text, conv)
        if not conv.get("case_ref"):
            return {"text": self._t(lang, "no_case")}
        return {"text": self._t(lang, "greet_clinician")}

    def _open_run(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        case = self.sys.case(conv["case_ref"])
        routes = [f"R{d}" for d in ROUTE_RE.findall(text)] or [case["default_route"]]
        purpose = next((p for rx, p in PURPOSE_WORDS if rx.search(text)), None) or case["default_purpose"]
        q = re.sub(r"^.*?(question|问题)\s*[:：]\s*", "", text) if re.search(r"question\s*[:：]|问题\s*[:：]", text) \
            else ""
        body = {"case_ref": case["case_ref"], "purpose": purpose, "routes": routes, "as_of": case.get("default_as_of"),
                "question": q}
        if parse_ts(body["as_of"]) > self.clock.now():
            body["as_of"] = self.clock.now_str()
        st, resp = self.sup.create_run(principal, body)
        run = resp.get("run")
        if not run:
            return {"text": f"Could not start: {resp.get('reason') or resp.get('error')}"}
        self._link(conv, run["run_id"])
        if st >= 400:
            return self._run_reply(run, f"Blocked: {run['state_reason']}")
        return self._run_reply(run, f"Started {run['run_id']} ({', '.join(run['routes'])}, {purpose}).")

    def _answer(self, conv: dict, principal: Principal, run: dict, text: str) -> Optional[dict]:
        asked = [g for g in run["gaps"].values() if g["status"] == "asked"]
        if not asked:
            return None
        n = len(conv["messages"])
        events = []
        if REGION_RE.search(text):
            g = next((g for g in asked if g["type"] == "region_confirm"), None)
            if g:
                events.append({"event_id": f"EV-{conv['conversation_id']}-{n:03d}-R", "type": "region_confirm",
                               "payload": {"ref": g["ref"], "region": (g.get("options") or ["nose"])[0]}})
        if not events:
            g = next((g for g in asked if g["type"] == "question"), None)
            if g is None:
                return None
            if SKIP_RE.search(text):
                payload: dict[str, Any] = {"gap_id": g["gap_id"], "skip": True}
            else:
                value = _parse_orientation(text)
                if not value:
                    return {"text": f"Pending question: {g['text']} Options: {'; '.join(g.get('options', []))} "
                                    f"(or “skip”).", "run_id": run["run_id"],
                            "cards": [self._question_card(run, g)]}
                payload = {"gap_id": g["gap_id"], "value": value}
            events.append({"event_id": f"EV-{conv['conversation_id']}-{n:03d}-A", "type": "answer",
                           "payload": payload})
        st, resp = self.sup.append_events(run["run_id"], principal, events, expected_revision=run["revision"])
        if st != 200:
            return {"text": f"Not applied: {resp.get('error')} {resp.get('reason', '')}".strip(), "run_id": run["run_id"]}
        new = resp["run"]
        note = "; ".join(a["note"] for a in resp.get("applied", []))
        return self._run_reply(new, f"Recorded ({note}). {new['run_id']} is now {new['state']}, revision "
                                    f"{new['revision']}.")

    def _approve_prompt(self, conv: dict, principal: Principal, run: Optional[dict], lang: str) -> dict:
        if not run or run["state"] != S.PENDING_APPROVAL.value:
            return {"text": "Nothing is awaiting signature in this conversation."}
        st, pkt = self.sup.review_packet(run["run_id"], principal)
        if st != 200:
            return {"text": f"Cannot open the review packet: {pkt.get('reason') or pkt.get('error')}"}
        dg = pkt["approval_digest"]
        conv["pending"] = {"type": "approve", "run_id": run["run_id"], "revision": run["revision"], "digest": dg,
                           "expires_at": fmt_ts(self.clock.now() + timedelta(minutes=10))}
        counts = pkt["review"]["counts"]
        short = dg.split(":")[-1][:8]
        return {"text": (f"{run['run_id']} revision {run['revision']}: {counts.get('supports', 0)} supported, "
                         f"{len(pkt['review']['removed'] or [])} removed by the reviewer, "
                         f"{len(pkt['review']['flags'] or [])} flag(s). The signature covers this version only. "
                         f"To sign, reply: sign {short}"),
                "run_id": run["run_id"],
                "cards": [{"type": "approval", "run_id": run["run_id"], "revision": run["revision"], "digest": dg,
                           "confirm": f"sign {short}", "counts": counts, "flags": pkt["review"]["flags"],
                           "removed": pkt["review"]["removed"]}]}

    def _sign(self, conv: dict, principal: Principal, short: str, lang: str) -> dict:
        p = conv.get("pending") or {}
        if p.get("type") != "approve" or not p.get("digest", "").split(":")[-1].startswith(short.lower()):
            return {"text": "That confirmation does not match a pending approval. Say “approve” first."}
        if parse_ts(p["expires_at"]) < self.clock.now():
            conv["pending"] = None
            return {"text": "The confirmation expired. Say “approve” again to review the current version."}
        st, resp = self.sup.decide(p["run_id"], principal, {"decision": "approve", "revision": p["revision"],
                                                             "digest": p["digest"]})
        conv["pending"] = None
        run = resp.get("run") or {}
        if st != 200:
            return {"text": f"Not signed: {resp.get('error')} — {resp.get('detail') or resp.get('reason') or ''}",
                    "run_id": p["run_id"]}
        dests = ", ".join(d["destination"] for d in resp.get("outbox", []))
        return self._run_reply(run, f"Signed and released {p['run_id']} (revision {p['revision']}). Outbox: {dests}.")

    def _reject(self, conv: dict, principal: Principal, run: Optional[dict], reason: str) -> dict:
        if not run or run["state"] != S.PENDING_APPROVAL.value:
            return {"text": "Nothing is awaiting signature in this conversation."}
        st, pkt = self.sup.review_packet(run["run_id"], principal)
        st, resp = self.sup.decide(run["run_id"], principal, {"decision": "reject", "revision": run["revision"],
                                                               "digest": pkt.get("approval_digest"), "reason": reason})
        return self._run_reply(resp.get("run") or run, f"Rejected: {resp.get('error') or reason}")

    def _evidence(self, principal: Principal, text: str, conv: dict) -> dict:
        purpose = "research" if principal.role == Role.RESEARCHER.value else "followup"
        scope = SearchScope(tenant_id=principal.tenant_id, purpose=purpose, as_of=self.clock.now_str(),
                            indexes=["literature", "policy", "approved_cases"], lang=detect_language(text))
        res = self.sys.kb.search(text, scope, max_rewrites=2, top_n=5)
        items = [{"passage_id": i["passage_id"], "title": i["title"], "locator": i["locator"], "stance": i["stance"],
                  "excerpt": i["excerpt"][:400], "label": LABEL_NAMES["literature"]}
                 for i in res["supporting"] + res["contrary"]][:5]
        lines = ["Literature and policy (labelled; not a recommendation):"]
        lines += [f"• [{i['passage_id']}] {i['excerpt'][:180]}" for i in items[:3]]
        if res["missing"]:
            lines.append("Gaps: " + "; ".join(x["message"] for x in res["missing"][:2]))
        return {"text": "\n".join(lines), "cards": [{"type": "evidence", "items": items, "missing": res["missing"],
                                                     "rewrites": res["rewrites"]}]}

    def _run_reply(self, run: dict, text: str) -> dict:
        cards: list[dict] = [{"type": "run", "run_id": run["run_id"], "state": run["state"], "revision": run["revision"],
                              "routes": run.get("routes", []), "reason": run.get("state_reason", ""),
                              "budget": (run.get("budget_summary") or {}).get("used")}]
        for g in [g for g in run.get("gaps", {}).values() if g["status"] == "asked"][:2]:
            cards.append(self._question_card(run, g))
        return {"text": text, "run_id": run["run_id"], "cards": cards}

    @staticmethod
    def _question_card(run: dict, g: dict) -> dict:
        return {"type": "question", "run_id": run["run_id"], "gap_id": g["gap_id"], "text": g["text"],
                "options": g.get("options", []), "ref": g.get("ref"), "kind": g["type"]}

    # -- trainees ----------------------------------------------------------------------------------------------
    def _trainee(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        case_ref = conv.get("case_ref")
        if not case_ref:
            return {"text": self._t(lang, "no_case")}
        t = conv.get("teaching") or {"stage": 1, "completed": [], "run_id": None}
        run = self.store.get_run(t["run_id"]) if t.get("run_id") else None
        want_next = re.search(r"\b(next|continue|start)\b|下一|继续|开始", text, re.I)
        if run is None or (want_next and run["state"] != S.NEED_INPUT.value):
            if run is not None and run["state"] != S.NEED_INPUT.value:
                t["completed"] = sorted(set(t["completed"]) | {t["stage"]})
                t["stage"] = min(t["stage"] + 1, 3)
            st, resp = self.sup.create_run(principal, {"case_ref": case_ref, "purpose": "teaching", "routes": ["R6"],
                                                       "options": {"stage": t["stage"],
                                                                   "completed_stages": t["completed"]}})
            run = resp.get("run") or {}
            t["run_id"] = run.get("run_id")
            conv["teaching"] = t
            if run.get("run_id"):
                self._link(conv, run["run_id"])
            return self._tutor_reply(run)
        if run["state"] == S.NEED_INPUT.value:
            n = len(conv["messages"])
            st, resp = self.sup.append_events(run["run_id"], principal, [{
                "event_id": f"EV-{conv['conversation_id']}-{n:03d}-T", "type": "trainee_action",
                "payload": {"stage": t["stage"], "attempt": text}}], expected_revision=run["revision"])
            return self._tutor_reply(resp.get("run") or run)
        return self._tutor_reply(run)

    def _tutor_reply(self, run: dict) -> dict:
        out = self.store.kv_get(f"out:{run.get('run_id')}:R6:tutor") or {}
        t = out.get("output") or {}
        fb = t.get("feedback") or {}
        lines = []
        if t.get("released"):
            lines.append(f"{t.get('section') or 'Stage ' + str(t['stage'])}: {t.get('material')}")
        if fb:
            lines.append(f"Feedback (attempt {fb.get('attempt_no')}): covered {', '.join(fb.get('covered') or []) or 'none'}"
                         f"; missed {', '.join(fb.get('missed') or []) or 'none'}.")
            if fb.get("hint") and not fb.get("complete"):
                lines.append(f"Hint: {fb['hint']}")
            if fb.get("complete"):
                lines.append("Stage complete. Say “next” for the next stage.")
        if run.get("state") == S.NEED_INPUT.value:
            g = next((g for g in run["gaps"].values() if g["status"] == "asked"), None)
            if g:
                lines.append(f"Your task: {g['text']}")
        return {"text": "\n".join(lines) or f"{run.get('run_id')} is {run.get('state')}.", "run_id": run.get("run_id"),
                "cards": [{"type": "tutor", "run_id": run.get("run_id"), "stage": t.get("stage"),
                           "section": t.get("section"), "material": t.get("material"), "task": t.get("task"),
                           "feedback": fb or None, "citations": t.get("citations", [])}]}

    # -- quality and operations -----------------------------------------------------------------------------------
    def _quality(self, conv: dict, principal: Principal, text: str, lang: str) -> dict:
        m = re.search(r"\b(suspend|enable|disable|pilot)\s+(R[1-7])\b\s*(.*)$", text, re.I)
        if m:
            status = {"suspend": "suspended", "enable": "enabled", "disable": "disabled", "pilot": "pilot"}[m.group(1).lower()]
            st, resp = self.sys.set_pathway(principal, m.group(2).upper(), status, m.group(3).strip())
            if st != 200:
                return {"text": f"Not changed: {resp.get('reason') or resp.get('error')}"}
            return {"text": f"{m.group(2).upper()} is now {status}.", "cards": [{"type": "pathways", **resp}]}
        p = self.sys.pathways(principal.tenant_id)
        return {"text": "Pathways: " + ", ".join(f"{r} {s}" for r, s in p["routes"].items()),
                "cards": [{"type": "pathways", **p}]}

    # -- helpers ------------------------------------------------------------------------------------------------------
    def _t(self, lang: str, key: str) -> str:
        return T.get(lang, T["en"]).get(key) or T["en"].get(key, key)

    def _say(self, conv: dict, text: str, *, cards: list[dict], run_id: Optional[str] = None) -> None:
        conv["messages"].append({"id": f"{conv['conversation_id']}-M{len(conv['messages']):03d}", "role": "assistant",
                                 "text": text, "cards": cards, "at": self.clock.now_str(), "run_id": run_id,
                                 "lang": conv["lang"]})

    def _link(self, conv: dict, run_id: str) -> None:
        if run_id not in conv["run_ids"]:
            conv["run_ids"].append(run_id)

    def _can_see_case(self, principal: Principal, case: Optional[dict]) -> bool:
        if not case or case["tenant_id"] != principal.tenant_id or not principal.has_case(case["case_ref"]):
            return False
        if principal.role == Role.PATIENT.value:
            return case.get("patient_user") == principal.user_id
        if principal.role == Role.PROXY.value:
            return principal.proxy_for == case.get("patient_user")
        return True

    def _runs(self, conv: dict, principal: Principal, case_ref: str) -> list[dict]:
        """Runs this conversation started, newest first (falls back to the user's own runs on the case)."""
        runs = [self.store.get_run(r) for r in conv.get("run_ids", [])]
        runs = [r for r in runs if r and r["case_ref"] == case_ref]
        if not runs:
            runs = [r for r in self.store.list_runs(case_ref=case_ref, tenant_id=principal.tenant_id)
                    if r.get("created_by") == principal.user_id]
        runs.sort(key=lambda r: r.get("created_at", ""), reverse=True)
        return [self.sup.public(r) for r in runs]

    def _current_run(self, conv: dict, principal: Principal, text: str) -> Optional[dict]:
        m = RUN_RE.search(text)
        if m:
            r = self.store.get_run(m.group(0))
            if r and r["tenant_id"] == principal.tenant_id and principal.has_case(r["case_ref"]):
                self._link(conv, r["run_id"])
                return self.sup.public(r)
        for rid in reversed(conv.get("run_ids", [])):
            r = self.store.get_run(rid)
            if r:
                return self.sup.public(r)
        if conv.get("case_ref"):
            # A conversation opened on a case picks up that case's latest open run (else its latest run).
            runs = self.store.list_runs(case_ref=conv["case_ref"], tenant_id=principal.tenant_id)
            runs.sort(key=lambda r: r.get("created_at", ""), reverse=True)
            open_runs = [r for r in runs if r["state"] not in {t.value for t in TERMINAL_STATES}]
            pick = (open_runs or runs or [None])[0]
            if pick is not None:
                self._link(conv, pick["run_id"])
                return self.sup.public(pick)
        return None


def _parse_orientation(text: str) -> Optional[dict]:
    t = text.lower()
    mirrored = None
    if re.search(r"unsure|uncertain|not sure|不确定|不清楚", t):
        return {"mirrored": "unknown", "side": None}
    if re.search(r"not mirrored|no[, ]+not mirrored|unmirrored|未镜像|没有镜像|非镜像", t):
        mirrored = "no"
    elif re.search(r"\bmirrored\b|镜像", t):
        mirrored = "yes"
    elif re.match(r"^\s*no\b", t):
        mirrored = "no"
    elif re.match(r"^\s*yes\b", t):
        mirrored = "yes"
    side = "right" if re.search(r"\bright\b|右", t) else ("left" if re.search(r"\bleft\b|左", t) else None)
    if mirrored is None and side is None:
        return None
    out: dict[str, Any] = {"mirrored": mirrored or "unknown"}
    if side:
        out["side"] = side
    return out
