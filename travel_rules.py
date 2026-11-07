"""Deterministic preparation guidance for the explicitly confirmed journey.

This module neither invokes a model nor submits applications. A guidance result
only reports preparation information, never eligibility or transport approval.
"""
from datetime import datetime, timedelta, timezone
import re


CHINA_TZ = timezone(timedelta(hours=8))
_PROVIDERS = {"CR": "中国铁路12306", "MU": "中国东方航空", "FM": "中国东方航空", "CA": "中国国际航空"}
GENERAL_MODES = {"metro": "地铁", "bus": "公交", "taxi": "出租车／网约车", "coach": "长途客车",
                 "ferry": "轮渡／客船", "walk": "步行／接驳"}


def _registered_source(registry, source_id, mode, operator, service):
    """Only expose text from a matching registered source, including its scope."""
    item = registry.get(source_id)
    if not (item and item.get("domain") == "travel" and item.get("category") == mode
            and item.get("provider") == _PROVIDERS.get(operator)
            and item.get("route_scope") == ("mainland_rail" if mode == "rail" else "domestic_air")
            and item.get("service_type") == service
            and isinstance(item.get("text"), str) and item["text"].strip()
            and all(isinstance(item.get(key), str) for key in ("title", "url", "location", "verified_on"))
            and item["url"].startswith("https://")):
        return None
    return item


def source_evidence(item, quote=None):
    """Public provenance always comes from the registry, never model references."""
    evidence = dict(source_id=item["id"], quote=item["text"] if quote is None else quote,
                    **{key: item[key] for key in ("title", "url", "location", "verified_on")})
    for key in ("provider", "issuer", "document_title", "region", "source_level", "legal_level",
                "effective_on", "service_type", "route_scope", "preparation_label"):
        if isinstance(item.get(key), str):
            evidence[key] = item[key]
    steps = item.get("preparation_steps")
    if isinstance(steps, list) and all(isinstance(step, str) and step.strip() for step in steps):
        evidence["preparation_steps"] = list(steps)
    return evidence


def source_preparation_steps(item, label="准备事项"):
    """Use the curated short checklist, retaining full text as a safe fallback."""
    steps = item.get("preparation_steps")
    if isinstance(steps, list) and steps and all(isinstance(step, str) and step.strip() for step in steps):
        return list(dict.fromkeys(step.strip() for step in steps))
    return [label + "：" + item["text"].replace("\n", "；")]


def _focused_information(result, query, question):
    """Choose whole, registered steps for this turn; keep the complete checklist."""
    result["speech"] = result["answer"]
    if not result["evidence"] or not result["next_steps"]:
        return result
    patterns = (
        ("materials", r"材料|证件|证明|带什么|准备什么|需要带", r"材料|证件|证明|车票|车次|申请书|工作证|免疫|原件|检疫|型号|尺寸|容量"),
        ("timing", r"多久|几小时|何时|什么时候|提前|时限|截止|最晚|来不来得及", r"小时|分钟|时限|提前|截止|到场|登记"),
        ("channel", r"(?:怎么|怎样|如何|哪里|在哪)(?:申请|预约)|找谁|联系谁|哪个入口|渠道", r"通过|致电|热线|售票|入口|联系|渠道"),
        ("help", r"(?:什么|哪些)(?:帮助|协助)|提供什么|帮什么|能做什么", r"引导|乘降|帮扶|接应|服务需求"),
    )
    focus = [steps for _, intent, steps in patterns if re.search(intent, question)]
    groups = [(entry, entry.get("preparation_steps") or [entry["quote"]])
              for entry in result["evidence"]]
    if re.search(r"完整|全部|详细|所有步骤|全流程", question):
        return result
    if focus:
        selected = [step for _, steps in groups for step in steps if any(re.search(pattern, step) for pattern in focus)]
    else:
        selected = list(groups[0][1][:2])
        # These are alternative application paths, not independent optional facts.
        if groups[0][0]["source_id"] == "rail-12306-appointment-time":
            selected = list(groups[0][1])
        elif query["service"] == "guide_dog" and query["mode"] == "air":
            dog = next((steps for entry, steps in groups if entry["source_id"] in
                        ("air-airchina-guide-dog", "air-ceair-domestic-guide-dog")), [])
            selected = [step for step in dog if re.search(r"小时|申请书|证明", step)]
    if not selected:
        selected = result["missing"][:1] or ["当前已核验资料没有单列这项信息，请向实际运营方核对。"]
    mode = query["mode"]
    if mode == "rail":
        scope = "以下适用于国铁集团中国大陆境内铁路。"
        limit = "具体接应地点和保障安排请向实际乘车站确认。"
    elif mode == "air":
        scope = "以下按已核验范围核对：" + groups[0][0]["region"] + "。"
        limit = "具体航班能否受理仍需航空公司确认。"
    else:
        scope = "以下依据中国大陆全国性无障碍原则整理。"
        limit = "当地具体安排仍需向实际运营方确认。"
        if mode == "walk":
            selected.extend(step for _, steps in groups for step in steps if "不提供实时过街" in step)
    result["answer"] = scope + "".join(dict.fromkeys([*selected, *result["missing"]])) + limit
    result["speech"] = result["answer"]
    return result


def _general_transport_information(query, registry):
    """Local arrangements remain questions, not inferred nationwide guarantees."""
    mode, service = query["mode"], query["service"]
    name = GENERAL_MODES[mode]
    result = dict(title=name + ("：携带导盲犬" if service == "guide_dog" else "：出发前准备"),
                  answer="", evidence=[], missing=[], next_steps=[], warnings=[
                      "以下依据中国大陆全国性无障碍原则整理；当地线路、设施、材料和服务安排仍需确认。"
                      "本页未实时查询当地情况，也未提交预约或安排接应。"])
    if service not in ("visual_assistance", "guide_dog"):
        result["answer"] = "这项准备信息暂未收录，请向当地实际运营方核对，不能套用铁路或航空要求。"
        return result
    specs = [(f"travel-{mode}-preparation", mode, "visual_assistance")]
    if service == "guide_dog":
        specs.insert(0, ("travel-general-guide-dog", "general_transport", "guide_dog"))
    if mode in ("metro", "bus"):
        specs.append(("travel-urban-operation-info", "urban_transport", "visual_assistance"))
    for source_id, category, source_service in specs:
        item = registry.get(source_id)
        if not (item and item.get("domain") == "travel" and item.get("category") == category
                and item.get("provider") == "国家无障碍服务规定"
                and item.get("route_scope") == "mainland_general" and item.get("service_type") == source_service
                and all(isinstance(item.get(key), str) and item[key].strip()
                        for key in ("text", "title", "url", "location", "verified_on"))
                and item["url"].startswith("https://")):
            result["missing"].append("部分通用准备资料暂不可用，请向当地实际运营方或场所管理方核实。")
            continue
        result["evidence"].append(source_evidence(item))
        result["next_steps"].extend(source_preparation_steps(item))
    result["next_steps"] = list(dict.fromkeys(result["next_steps"]))
    result["missing"] = list(dict.fromkeys(result["missing"]))
    result["answer"] = result["title"] + "。\n" + "\n".join(
        f"{index}．{step}" for index, step in enumerate(result["next_steps"], 1))
    if result["missing"]:
        result["answer"] += "\n" + "\n".join(result["missing"])
    return result


def travel_information(query, registry, question=""):
    """Ticket-free general preparation, derived from the registered text itself.

    No personal itinerary or remaining time is inferred. A source edit changes
    the displayed advice; material lists are not duplicated in another template.
    """
    mode, service, operator = query["mode"], query["service"], query.get("operator")
    if mode in GENERAL_MODES:
        return _focused_information(_general_transport_information(query, registry), query, question)
    result = dict(title="出行准备", answer="", evidence=[], missing=[], next_steps=[], warnings=[
        "这是中国大陆境内出行的通用准备信息，尚未核对你的具体行程，也未提交或预约任何服务。"
    ])
    if mode == "rail" and operator in (None, "CR"):
        operator = "CR"
    if mode == "air" and operator not in ("MU", "FM", "CA"):
        result["title"] = "飞机：确认实际承运航司"
        result["answer"] = "坐飞机需要按实际承运的航空公司了解要求。还没买票也可以先选择准备乘坐的航司，查看通用信息。"
        result["missing"] = ["选择东航／上航、国航，或向其他实际承运航司核实。"]
        result["next_steps"] = ["在机票或行程单上找“实际承运”一栏；购票平台和航班号前缀不一定代表实际承运方。",
                                "还不确定时，向售票渠道或航空公司确认实际承运方，再核对协助、导盲犬或辅具要求。"]
        return _focused_information(result, query, question)
    if mode == "rail" and operator != "CR":
        result["title"] = "铁路：确认运营方"
        result["answer"] = "当前铁路资料只覆盖中国大陆国铁集团铁路，请向实际运营方核实其他线路的协助要求。"
        result["next_steps"] = ["联系实际运营方，说明需要的引导、乘降协助或携犬服务。"]
        return _focused_information(result, query, question)

    topics = {
        ("rail", "visual_assistance"): ("高铁／火车：进站与乘降协助", [
            ("什么时候申请", "rail-12306-appointment-time", "visual_assistance"),
            ("准备哪些信息", "rail-12306-application-prep", "visual_assistance"),
            ("可以获得哪些帮助", "rail-12306-eligibility", "visual_assistance")]),
        ("rail", "guide_dog"): ("高铁／火车：携带导盲犬", [
            ("进站前准备与核对", "rail-12306-guide-dog-boarding", "guide_dog")]),
        ("rail", "transfer"): ("高铁／火车：中转换乘协助", [
            ("每一段分别申请", "rail-12306-transfer", "visual_assistance"),
            ("每一段的申请时间", "rail-12306-appointment-time", "visual_assistance"),
            ("准备各段车票与需求", "rail-12306-application-prep", "visual_assistance")]),
    }
    if operator in ("MU", "FM"):
        topics[("air", "visual_assistance")] = ("东航／上航：视障乘机协助", [
            ("申请渠道、材料与到场安排", "air-ceair-visual-assistance", "visual_assistance")])
        topics[("air", "cabin_aids")] = ("东航／上航：携带与存放辅具", [
            ("辅具范围、客舱空间与航司核实渠道", "air-ceair-cabin-aids", "cabin_aids")])
        topics[("air", "guide_dog")] = ("东航／上航：携带导盲犬", [
            ("先核对视障协助", "air-ceair-visual-assistance", "visual_assistance"),
            ("携犬申请与材料", "air-ceair-domestic-guide-dog", "guide_dog")])
    elif operator == "CA":
        topics[("air", "visual_assistance")] = ("国航：视障乘机协助", [
            ("申请、材料核对与到场安排", "air-airchina-visual-assistance", "visual_assistance")])
        topics[("air", "guide_dog")] = ("国航：携带导盲犬", [
            ("先核对适用航班", "air-airchina-guide-dog-scope", "guide_dog"),
            ("申请、证件与乘机准备", "air-airchina-guide-dog", "guide_dog")])
        topics[("air", "cabin_aids")] = ("国航：随身携带盲杖等辅具", [
            ("携带与存放要求", "air-airchina-cabin-aids", "cabin_aids")])
    title, sections = topics.get((mode, service), ("这项准备信息暂未收录", []))
    result["title"] = title
    if not sections:
        result["answer"] = title + "。不能把另一家航司或另一种交通方式的要求直接套用。"
        result["next_steps"] = ["向实际运营方说明具体辅具或中转需求，核对携带、存放和协助安排。"]
        return _focused_information(result, query, question)
    for label, source_id, source_service in sections:
        item = _registered_source(registry, source_id, mode, operator, source_service)
        if item is None:
            result["missing"].append(label + "的已核验资料暂不可用，请向实际运营方核实。")
            continue
        result["evidence"].append(source_evidence(item))
        result["next_steps"].extend(source_preparation_steps(item, label))
    result["next_steps"] = list(dict.fromkeys(result["next_steps"]))
    result["answer"] = title + "。"
    if mode == "rail":
        result["warnings"][0] = (
            "这是国铁集团中国大陆境内铁路的通用准备信息；具体接应地点和保障安排请向实际乘车站确认。"
            "尚未核对你的具体行程，也未提交或预约任何服务。")
    if result["next_steps"]:
        result["answer"] += "\n" + "\n".join(f"{index}．{step}" for index, step in enumerate(result["next_steps"], 1))
    if result["missing"]:
        result["answer"] += "\n" + "\n".join(result["missing"])
    return _focused_information(result, query, question)


def travel_source_catalogue(registry):
    """List only sources reachable through a supported preparation topic.

    Airline entries remain explicitly operator-scoped. The directory is useful
    before asking a question and does not infer an itinerary or call a model.
    """
    modes = []
    labels = {**GENERAL_MODES, "rail": "高铁／火车", "air": "飞机"}
    general_note = "全国性无障碍原则；准备清单是应用整理的询问建议，具体线路、设施和服务仍向当地确认。"
    for mode in ("metro", "bus", "taxi", "rail", "air", "coach", "ferry", "walk"):
        if mode == "rail":
            selections = [("CR", service) for service in ("visual_assistance", "guide_dog", "transfer")]
            scope_note = "国铁集团中国大陆境内铁路的官方服务说明与运输规程；具体车站接应及受理安排仍需确认。"
        elif mode == "air":
            selections = [(operator, service) for operator in ("MU", "FM", "CA")
                          for service in ("visual_assistance", "guide_dog", "cabin_aids")]
            scope_note = "仅收录东航／上航、国航的有限国内服务规则，须按实际承运方和每条资料的覆盖范围核对；不代表所有航空公司。"
        else:
            selections = [(None, service) for service in (("visual_assistance",) if mode == "walk"
                                                          else ("visual_assistance", "guide_dog"))]
            scope_note = general_note
            if mode == "walk":
                scope_note += "仅用于出发前接驳准备，不提供实时过街或避障判断。"
        sources = {}
        for operator, service in selections:
            result = travel_information(dict(mode=mode, operator=operator, service=service), registry)
            for item in result["evidence"]:
                sources[item["source_id"]] = item
        modes.append(dict(mode=mode, label=labels[mode], scope_note=scope_note, sources=list(sources.values())))
    return dict(modes=modes)


def evaluate_journey(legs, registry, now):
    """Evaluate each leg and surface the separate-application rule when relevant."""
    views = [{**leg, "result": evaluate_leg(leg, registry, now)} for leg in legs]
    rail = [view for view in views if view["mode"] == "rail" and view.get("operator") == "CR"
            and view.get("scope") == "mainland_domestic" and "visual_assistance" in (view.get("services") or [])]
    if len(rail) > 1:
        item = _registered_source(registry, "rail-12306-transfer", "rail", "CR", "visual_assistance")
        if item:
            reminder = "这两段若涉及中转换乘：" + item["text"]
            rail[0]["result"]["next_steps"].append(reminder)
            rail[0]["result"]["evidence"].append(source_evidence(item))
        else:
            rail[0]["result"]["missing"].append("中转协助资料暂不可用，请向各段实际乘车站核实。")
            rail[0]["result"]["status"] = "needs_info"
    return views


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
            result["evidence"].append(source_evidence(item))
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
