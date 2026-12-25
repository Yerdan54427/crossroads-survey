"""Local, reproducible changes to planned Friday motor demand, with fixed signals."""
import base64
import copy
import gzip
import json
import re
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from export_control import SOURCE, observe, recording, rows

ARMS = dict(东="E", 南="S", 西="W", 北="N")
EXAMPLE = "例如「17:30 到 17:40，西进口车流增加 10%」。"


def number(text):
    digits = "零一二三四五六七八九"
    if text == "一百":
        return "100"
    if re.fullmatch("[一二三四五六七八九]?十[一二三四五六七八九]?", text):
        tens, units = text.split("十")
        return str(10 * digits.index(tens or "一") + digits.index(units or "零"))
    if len(text) == 1 and text in digits:
        return str(digits.index(text))
    return text


def parse_command(text):
    if not isinstance(text, str) or not 1 <= len(text) <= 160:
        raise ValueError("请输入一条简短的车流调整指令。" + EXAMPLE)
    s = re.sub(r"[\s,、。!！]", "", unicodedata.normalize("NFKC", text))
    s = re.sub(r"百分之([一二三四五六七八九十百零]+|\d+(?:\.\d+)?)", lambda m: number(m[1]) + "%", s)
    s = re.sub(r"([一二三四五六七八九十]+)分钟", lambda m: number(m[1]) + "分钟", s)
    s = re.sub(r"(\d{1,2})点(?:(\d{1,2})分(?!钟))?", lambda m: m[1] + ":" + (m[2] or "00"), s)
    s = re.sub(r"^(?:请|麻烦)?(?:帮我|给我|我想要|我想)?(?:模拟一下|模拟|生成)?", "", s)
    s = s.replace("周五", "").replace("星期五", "")
    s = re.sub(r"(?:其余|其他)(?:进口|方向|车流|车辆)?(?:都|保持)?不变$", "", s)
    start, duration = 30, 10
    clocks = list(re.finditer(r"(?<!\d)(\d{1,2}):(\d{2})(?!\d)", s))
    minutes = re.findall(r"(\d+)分钟", s)
    if len(clocks) > 2 or len(minutes) > 1 or (len(clocks) == 2 and minutes):
        raise ValueError("只支持一个连续时段，请写起止时间或开始时间和持续分钟数。")
    if clocks:
        times = [(int(m[1]) - 17) * 60 + int(m[2]) for m in clocks]
        if any(int(m[2]) > 59 for m in clocks):
            raise ValueError("请检查起止时间的分钟数。")
        start = times[0]
        if len(times) == 2:
            if s[clocks[0].end():clocks[1].start()] not in ("至", "到", "-", "–", "—", "~"):
                raise ValueError("请用「到」连接起止时间。")
            duration = times[1] - start
        s = s[:clocks[0].start()] + s[clocks[-1].end():]
    if minutes:
        duration = int(minutes[0])
        s = s.replace(minutes[0] + "分钟", "")
    if not 0 <= start < start + duration <= 60:
        raise ValueError("请将整个时段设在周五 17:00 至 18:00 内，至少 1 分钟。")
    if clocks or minutes:
        s = re.sub(r"接下来的?|未来|开始|持续|时段内|时段|期间|从|在|内", "", s)
    if len(re.findall("[东南西北]", s)) != 1:
        raise ValueError("请只指定一个来车进口，东、南、西、北任选一个。" + EXAMPLE)
    direction = re.search(r"(?:来自|从)?([东南西北])(?:侧|边)?(?:进口道?|入口|方向|向)?(?:方向)?(?:驶入|过来|来(?=的))?", s)
    arm = direction[1]
    s = s[:direction.start()] + "口" + s[direction.end():]
    s = re.sub(r"机动车流量|机动车流|车流量|交通流量|车辆流量|车流|流量|来车量|车辆数|来车|车辆|机动车", "流", s)
    s = re.sub(r"增加了?|提高|提升|增大|上调|加大|增多|放大|多加|上升|加|增|多", "+", s)
    s = re.sub(r"减少了?|降低|减小|下调|削减|调低|下降|减|少", "-", s)
    s = re.sub(r"^(?:请)?(?:把|将|让|使|给)?", "", s).replace("的", "")
    s = re.sub(r"^口([+-][\d.]+%)流$", r"口流\1", s)
    match = re.fullmatch(r"(?:口流?([+-])|([+-])口流?)(\d{1,3}(?:\.\d{1,2})?)%", s)
    if not match:
        raise ValueError("仅支持整处进口的机动车流量增减，需写明百分比。" + EXAMPLE)
    percent = Decimal(match[3])
    if not 0 < percent <= 100:
        raise ValueError("增减比例须大于 0 且不超过 100%。")
    if (match[1] or match[2]) == "-":
        percent = -percent
    return dict(arm=ARMS[arm], label=arm + "进口", start=start*60, end=(start+duration)*60,
                percent=float(percent))


def prepare(text):
    """Use route departures, not detector crossing times. Never change initial occupants."""
    plan = parse_command(text)
    roster = {r["agent_id"]: r for r in rows("friday_agents.csv")}
    tree = ET.parse(SOURCE / "friday.rou.xml")
    groups = defaultdict(list)
    for node in tree.iter("vehicle"):
        row = roster[node.get("id")]
        if (plan["start"] <= float(node.get("depart")) < plan["end"]
                and row["arm"] == plan["arm"] and row["carry_in"] == "False"):
            groups[row["turn"]].append(node)
    ids = {v.get("id") for group in groups.values() for v in group}
    count = len(ids)
    delta = int((Decimal(str(plan["percent"])) * count / 100).to_integral_value(rounding=ROUND_HALF_UP))
    if not count:
        raise ValueError("该进口在这段时间没有可调整的计划车辆，请换一个时段。")
    if not delta:
        raise ValueError(f"该时段仅有 {count} 辆计划车辆，取整后变化为 0，请延长时段或提高比例。")
    # Largest remainders keep the total exact. Sample across time within each turn.
    quota = {turn: len(group) * abs(delta) for turn, group in groups.items()}
    amount = {turn: q // count for turn, q in quota.items()}
    for turn in sorted(groups, key=lambda k: (-(quota[k] % count), k))[:abs(delta)-sum(amount.values())]:
        amount[turn] += 1
    removed, added, extra = set(), {}, []
    for turn, k in amount.items():
        group = groups[turn]
        for i in range(k):
            source = group[(2*i+1)*len(group)//(2*k)]
            old_id = source.get("id")
            if delta < 0:
                removed.add(old_id)
                continue
            v = copy.deepcopy(source)
            new_id = "extra-" + old_id
            v.set("id", new_id)
            # Offset by one step, keeping even the last departure inside the requested window.
            depart = min(float(v.get("depart")) + 0.5, plan["end"] - 0.5)
            v.set("depart", f"{depart:.3f}")
            added[new_id] = dict(roster[old_id], agent_id=new_id, depart_s=v.get("depart"))
            extra.append(v)
    root = tree.getroot()
    root[:] = sorted([v for v in root if v.get("id") not in removed] + extra,
                     key=lambda v: float(v.get("depart", "-1")))
    plan.update(before=count, after=count+delta, delta=delta, realized=round(delta*100/count, 2))
    return plan, tree, added, ids, (ids - removed) | set(added)


def simulate(folder, binary, plan, planned, route=None, added=None):
    """Measure inbound stopped vehicle-seconds across the whole window, including existing queues."""
    clips, frames, seen = [], [], set()
    stopped = target = peak = 0
    signals = []
    for frame in observe(folder, binary, plan["start"], plan["end"]-plan["start"], route, added):
        queue = 0
        for o in frame["objects"]:
            if o["body"] == "walk":
                continue
            if o["id"] in planned:
                seen.add(o["id"])
            if "_in_" in o["lane"] and o["speed"] < 0.1:
                queue += 1
                if o["arm"] == plan["arm"]:
                    target += 0.5
        stopped += queue * 0.5
        peak = max(peak, queue)
        signals.append(frame["tlsState"])
        frames.append(frame)
        if len(frames) == 120:
            clip = recording(frames, route)
            clip.update(scenario=plan, variant="changed" if route else "base")
            raw = json.dumps(clip, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
            clips.append(base64.b64encode(gzip.compress(raw, compresslevel=2, mtime=0)).decode("ascii"))
            frames = []
    stats = ET.parse(folder / "stats.xml")
    metrics = dict(planned=len(planned), entered=len(seen), pending=len(planned)-len(seen),
                   targetWait=target, totalWait=stopped, peak=peak,
                   collisions=int(stats.find("safety").get("collisions")),
                   teleports=sum(int(stats.find(k).get("total")) for k in ("teleports", "personTeleports")))
    return dict(metrics=metrics, clips=clips), signals


def compare(text, binary):
    plan, tree, added, before, after = prepare(text)
    with tempfile.TemporaryDirectory(prefix="friday-") as tmp:
        path = Path(tmp)
        route = path / "changed.rou.xml"
        tree.write(route, encoding="utf-8", xml_declaration=True)
        base, original = simulate(path, binary, plan, before)
        changed, modified = simulate(path, binary, plan, after, route, added)
        if original != modified:
            raise ValueError("两组信号灯时序不同，已停止对比。")
        return dict(plan=plan, base=base, changed=changed)
