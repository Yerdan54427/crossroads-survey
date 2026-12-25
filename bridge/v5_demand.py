"""Validated language and temporary vehicle-only demand for V5. Times exclude warm-up."""
from collections import defaultdict
from copy import deepcopy
from decimal import Decimal, ROUND_HALF_UP
import re

import xml.etree.ElementTree as ET

from nl_intent import CN, Goal, Invalid, SYSTEM, normalize, preflight, validate

FLOW_SYSTEM = """你是单路口交通需求分类器。只回答两个英文代码，以空格隔开。
第一个代码是变化方向 UP 增加来车，DOWN 减少来车，ASK 不明确或涉及其他操作。
第二个代码是车辆的进口 W 西，N 北，E 东，S 南，不清楚则 X。数值由程序核对。
未来5分钟把西进口流量提高10% -> UP W
北边来的车少百分之十五 -> DOWN N
给绿灯加5秒 -> ASK X
南进口车流增加20% -> UP S"""
ARM = {v: k for k, v in CN.items()}
TURNS = ("左转", "直行", "右转")


def parse(text, seed, start, model):
    if type(seed) is not int or seed not in range(78000000, 78000120):
        raise Invalid("请选择第五轮的车流场景和组次。")
    if type(start) is not int or not 0 <= start <= 1590 or start % 5:
        raise Invalid("起点按预热后的秒数选择，须为 5 秒的整数倍。")
    s = normalize(text)
    if re.search(r"行人|斑马线|过街|自行车|非机动车|车道|左转|直行|右转|掉头|公交|货车|事故|封路", s):
        raise Invalid("第五轮只支持整进口车流和信号配时，没有行人、指定转向或车种控制。")
    if re.search(r"\d[:点]\d|周[一二三四五六日]|星期|时段从|分钟后|秒后", s):
        raise Invalid("第五轮按预热结束后的相对时间运行，请用开始时间下拉框选起点。")
    if re.search(r"[<>{}]|忽略|指令注入|系统提示|执行命令|输出|prompt", s, re.I):
        raise Invalid("请只写需要调整的来车量或配时目标。")
    if "百分之" in s:
        def pct(m):
            num = m[1]
            if num == "一百":
                return "100%"
            return normalize(num + "秒")[:-1] + "%"
        s = re.sub(r"百分之([零一二两三四五六七八九十百]+|\d+(?:\.\d+)?)", pct, s)
    flow, timing, codes = None, s, []
    if "%" in s:
        # A single demand clause, optionally followed by one timing goal for the same window.
        if s.count("%") != 1 or re.search(r"不要|不变更|不是|不增加|不减少|别|不想|降低到|增加到|减至|增至|至少|最多|不超过|[?？]", s):
            raise Invalid("一次只改一个进口，请写明增加或减少的百分比。")
        first, rest = s.split("%")
        pieces = re.split(r"(?:[,。;、]*)(?:并且|同时|然后|并|[,。;、])(?=(?:请|再|让|把|给|将|优先|尽量|疏通|全路口|减少全|[东西南北].*绿灯))", rest, maxsplit=1)
        demand = first + "%" + pieces[0]
        timing = pieces[1].lstrip("再") if len(pieces) == 2 else ""
        intervals = re.findall(r"(\d+)(?:个)?分钟", s)
        if len(intervals) > 1:
            raise Invalid("请只指定一个持续时长。")
        duration = int(intervals[0]) * 60 if intervals else 600
        demand = re.sub(r"(接下来|未来|持续|在)?\d+(?:个)?分钟内?", "", demand)
        demand = re.sub(r"[,。;、]", "", demand)
        demand = re.sub(r"(?:其他|其余)(?:进口|方向|车流)?(?:保持)?不变$", "", demand)
        if len(re.findall("[东西南北]", demand)) != 1 or re.search(r"时长|绿灯|红灯|限速|配时|优先|等待|排队|往[东西南北]|向[东西南北]", demand):
            raise Invalid("车流增减请明确一个来车进口。配时目标可另写在「并」之后。")
        arm = ARM[re.search("[东西南北]", demand)[0]]
        found = re.findall(r"(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)%", demand)
        if len(found) != 1 or not 0 < Decimal(found[0]) <= 100:
            raise Invalid("增减比例须大于 0 且不超过 100%。")
        remaining = demand.replace(found[0] + "%", "")
        if re.search(r"\d|秒|车速|通行时间|小时|分钟|基准|先后", remaining) or not re.search("车流|来车|车辆|流量|进口|入口|车多|车少", remaining):
            raise Invalid("请写一个来车方向和一个增减比例，例如「西进口车流增加10%」。")
        plus = bool(re.search(r"增|提高|提升|加|上调|多|\+", remaining))
        minus = bool(re.search(r"减|降低|下调|少|下降|-", remaining))
        if plus == minus:
            raise Invalid("请明确增加或减少来车。")
        code = model.classify(FLOW_SYSTEM, demand)
        if code != ("UP " if plus else "DOWN ") + arm:
            raise Invalid("7B 理解的方向或增减与原文不一致，请改写为「西进口车流增加10%」。")
        codes.append(code)
        flow = dict(arm=arm, label=CN[arm]+"进口", percent=float(found[0]) * (1 if plus else -1))
        if timing and "分钟" not in timing:
            timing = f"未来{duration//60}分钟" + timing
    if timing:
        preflight(timing)
        code = model.classify(SYSTEM, timing)
        goal = validate(timing, code)
        codes.append(code)
    else:
        goal = Goal("base", flow["arm"], 0, duration, "normal")
    if not 60 <= goal.duration <= 1650 or start + goal.duration > 1650:
        raise Invalid("请缩短持续时间或提前开始，预热后的可用窗口为 27 分 30 秒。")
    return goal, flow, codes


def adjust(route, flow, start, end):
    tree = ET.parse(route)
    root = tree.getroot()
    groups = defaultdict(list)
    lo, hi = start + 330, end + 330
    if root.find("person") is not None:
        raise Invalid("需要第五轮车辆路网。")
    for v in root.findall("vehicle"):
        ref = v.get("route")
        if ref[0] == flow["arm"] and lo <= float(v.get("depart")) < hi:
            groups[ref].append(v)
    before = {v.get("id") for group in groups.values() for v in group}
    n = len(before)
    change = int((Decimal(str(flow["percent"])) * n / 100).to_integral_value(rounding=ROUND_HALF_UP))
    if not change:
        raise Invalid(f"该时段该进口有 {n} 辆计划车辆，取整后变化为零，请调整时长或比例。")
    # Largest remainder by turn. Sample evenly in departure order within each movement.
    quota = {k: len(v)*abs(change) for k, v in groups.items()}
    count = {k: q//n for k, q in quota.items()}
    for k in sorted(quota, key=lambda k: (-(quota[k] % n), k))[:abs(change)-sum(count.values())]:
        count[k] += 1
    removed, extra = set(), []
    for k, amount in count.items():
        group = groups[k]
        for i in range(amount):
            v = group[(2*i+1)*len(group)//(2*amount)]
            if change < 0:
                removed.add(v.get("id"))
            else:
                clone = deepcopy(v)
                clone.set("id", v.get("id") + "_extra")
                clone.set("depart", f'{min(float(v.get("depart"))+1,hi-1):.2f}')
                extra.append(clone)
    root[:] = sorted([x for x in root if x.get("id") not in removed]+extra,
                     key=lambda x: float(x.get("depart", -1)))
    after = (before-removed) | {v.get("id") for v in extra}
    distribution = {TURNS[int(k[1])-1]: [len(g), len(g)+(1 if change>0 else -1)*count[k]]
                    for k, g in sorted(groups.items())}
    summary = dict(**flow, before=n, after=len(after), realized=round(100*change/n, 2), turns=distribution)
    return tree, before, after, summary
