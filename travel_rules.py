"""Deterministic preparation guidance for the explicitly confirmed journey.

This module neither invokes a model nor submits applications. A guidance result
only reports preparation information, never eligibility or transport approval.
"""
from datetime import datetime, timedelta, timezone
import re


CHINA_TZ = timezone(timedelta(hours=8))
_PROVIDERS = {"CR": "中国铁路12306", "MU": "中国东方航空", "FM": "中国东方航空", "CA": "中国国际航空"}


def parse_departure(value):
    if value is None:
        return None
    if not isinstance(value, str) or not value.endswith("+08:00") or "T" not in value:
        raise ValueError("出发时间须为带+08:00时区的ISO日期时间。")
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() != timedelta(hours=8):
        raise ValueError("出发时间须使用+08:00时区。")
    return parsed


def evaluate_leg(leg, registry, now):
    """Rebuild results and evidence from current inputs, registry and server time."""
    now = now.astimezone(CHINA_TZ)
    result = dict(answer="", evidence=[], missing=[], next_steps=[], warnings=[],
                  evaluated_at=now.isoformat(), status="needs_info")
    missing, answers, steps = result["missing"], [], result["next_steps"]
    mode, operator, scope = leg["mode"], leg.get("operator"), leg.get("scope")
    services = leg.get("services") or []
    marketing = leg.get("marketing_carrier")
    if scope == "other" or operator == "OTHER":
        result.update(status="unsupported", answer="此段超出本版中国大陆铁路及国内东上航、国航服务规则覆盖，请联系实际运营方核实。")
        result["next_steps"] = ["联系实际运营方核实本段服务要求。"]
        return result
    if scope is None:
        missing.append("确认本段是否为中国大陆境内行程")
    if operator is None:
        missing.append("确认本段实际运营方（购票平台不能代替实际承运方）")
    if mode == "air" and marketing is None:
        missing.append("确认航班号所属航司")
    if not services:
        missing.append("确认需要视障协助、携带导盲犬或两项服务")
    if mode == "air" and operator in ("MU", "FM") and marketing not in (None, "MU", "FM"):
        result.update(status="unsupported", answer="东上航资料仅覆盖东上航实际承运且挂MU或FM航班号的航班，本段请联系实际承运方核实。")
        result["next_steps"] = ["核实实际承运方与航班号后联系承运方。"]
        return result
    if mode == "air" and operator == "CA" and marketing not in (None, "CA"):
        result.update(status="unsupported", answer="本版国航行程核对仅覆盖国航实际承运且挂CA航班号的国内航班；这不表示其他代码共享航班不能提供服务，请联系国航核实。")
        return result
    if missing:
        result["answer"] = "；".join(missing) + "。确认后再核对对应规则。"
        result["next_steps"] = list(missing)
        return result
    departure = parse_departure(leg.get("departure_at"))
    hours = (departure - now).total_seconds() / 3600 if departure else None
    if departure is None:
        missing.append("确认本段出发日期及时间（北京时间）")
    elif hours <= 0:
        missing.append("原定出发时间已过，请确认最新出发时间")
    route = "mainland_rail" if mode == "rail" else "domestic_air"

    def source(source_id, service, deadline=None):
        item = registry.get(source_id)
        valid = (item and item.get("domain") == "travel" and item.get("category") == mode
                 and item.get("provider") == _PROVIDERS.get(operator)
                 and item.get("route_scope") == route and item.get("service_type") == service
                 and isinstance(item.get("text"), str) and item["text"].strip())
        if deadline is not None:
            valid = valid and item.get("deadline_hours") == deadline and item.get("deadline_event") == (
                "train_departure" if mode == "rail" else "flight_departure")
            valid = valid and re.search(rf"(?<![\d.]){deadline}\s*(?:[（(]含[）)]\s*)?小时", item["text"])
            if mode == "rail":
                valid = valid and all(quote in item["text"] for quote in (
                    "须在乘车前6小时线上提交申请", "不晚于乘车站列车开车前60分钟"))
        if not valid:
            missing.append("当前已核验资料不足，请向运营方核实相应服务要求")
            return None
        if not any(e["source_id"] == source_id for e in result["evidence"]):
            result["evidence"].append(dict(source_id=source_id, quote=item["text"],
                                            **{k: item[k] for k in ("title", "url", "location", "verified_on")}))
        return item

    def application_window(limit, name):
        if hours is None or hours <= 0:
            return f"{name}申请要求为起飞前{limit}小时（含）之前；需先确认最新起飞时间。"
        if hours < limit:
            return f"{name}常规申请时限（起飞前{limit}小时，含）已过，请立即联系承运方核实能否处理。"
        return f"{name}申请须在起飞前{limit}小时（含）之前提出；当前仍在该时间窗口，请尽快联系承运方申请。"

    if mode == "rail":
        if "visual_assistance" in services:
            eligibility = source("rail-12306-eligibility", "visual_assistance")
            timing = source("rail-12306-appointment-time", "visual_assistance", 6)
            prep = source("rail-12306-application-prep", "visual_assistance")
            if eligibility:
                answers.append("重点旅客服务可提供引导帮扶、协助乘降，是否符合条件及能否受理由铁路核验。")
            if timing:
                if hours is None or hours <= 0:
                    answers.append("线上申请须在乘车前6小时提出；不足6小时到乘车站现场提出，现场办理不晚于开车前60分钟。")
                elif hours >= 6:
                    answers.append("距发车至少6小时，现在可通过铁路12306线上申请重点旅客服务。")
                elif hours > 1:
                    answers.append("距发车不足6小时，请到实际乘车站现场申请，并在开车前60分钟办理截止前提出。")
                elif hours == 1:
                    answers.append("现在已到开车前60分钟现场办理截止点，请立即联系实际乘车站工作人员。")
                else:
                    answers.append("常规申请时限已过，请立即联系乘车站核实现场能否提供协助。")
            if prep:
                steps.append("准备有效车票、实际乘车站、联系方式和需求说明；证明材料按铁路要求提供。")
        if "guide_dog" in services:
            boarding = source("rail-12306-guide-dog-boarding", "guide_dog")
            if boarding:
                answers.append("铁路携带导盲犬需核对独立的进站乘车要求：" + boarding["text"])
                steps.append("提前联系实际乘车站，核对导盲犬证件与进站乘车安排。")
    elif operator in ("MU", "FM"):
        if "visual_assistance" in services or "guide_dog" in services:
            visual = source("air-ceair-visual-assistance", "visual_assistance")
            if visual:
                answers.append("东上航视障协助可通过直属售票处、95530或官网渠道申请，乘机时携带特殊旅客乘机申请书一式两份，并确认两端机场开通此项服务；建议起飞前120分钟办理乘机登记，这是值机建议。")
                steps.append("联系东上航确认两端机场保障、视障协助及所需材料。")
        if "guide_dog" in services:
            dog = source("air-ceair-domestic-guide-dog", "guide_dog", 24)
            if dog:
                answers.append(application_window(24, "国内导盲犬服务"))
                answers.append("需先申请视障协助，并取得东航事先同意；收到订单不等于申请成功。")
                steps.append("准备服务性动物运输申请书一式两份、有效工作证明和动物检疫合格证明原件，向东上航核实受理结果。")
    elif operator == "CA":
        if "visual_assistance" in services:
            visual = source("air-airchina-visual-assistance", "visual_assistance", 2)
            if visual:
                answers.append(application_window(2, "国航视障协助"))
                answers.append("另须最迟在预计起飞前120分钟到乘机登记柜台办理手续；值机事项与服务申请分别确认。")
                answers.append("服务有数量限制，未满16周岁旅客须有符合要求的成人陪同；证明材料向官方渠道核对。")
                steps.append("联系国航确认视障服务申请、材料与值机安排；变更航班需按官方要求重新办理服务。")
        if "guide_dog" in services:
            dog = source("air-airchina-guide-dog", "guide_dog", 48)
            dog_scope = source("air-airchina-guide-dog-scope", "guide_dog")
            if dog and dog_scope:
                answers.append(application_window(48, "国航导盲犬服务"))
                answers.append("通过国航热线、售票处或授权销售代理提出申请，并核对服务犬身份证明与检疫证明。")
                answers.append("另须最迟提前120分钟到柜台登记；机型载运数量及受理结果仍须国航确认。")
                steps.append("联系国航核实导盲犬申请、证件和受理结果。")
    if hours is not None and hours <= 0:
        answers.insert(0, "原定出发时间已过，请更新行程并联系运营方核实。")
    if missing:
        answers.append("；".join(dict.fromkeys(missing)) + "。")
    if not answers:
        answers.append("当前资料不足，请联系实际运营方核实。")
    result["missing"] = list(dict.fromkeys(missing))
    result["answer"] = "".join(answers)
    result["warnings"] = ["这些是准备建议，不代表已提交、已受理、已获批准或保证登车登机。"]
    result["status"] = "needs_info" if missing else "has_guidance"
    return result
