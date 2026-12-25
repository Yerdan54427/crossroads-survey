from pathlib import Path
import math
import xml.etree.ElementTree as ET


def convert(root, key, lengths, ids, bodies, count):
    root = Path(root)
    frames = []
    total = 0
    for ts in ET.parse(root / f"{key}.fcd.xml").getroot().iter("timestep"):
        t = float(ts.get("time"))
        if not t.is_integer() or not 0 <= t < 990 or int(t) != len(frames):
            raise ValueError("fcd time")
        t = int(t)
        seen = set()
        row = []
        for v in ts.findall("vehicle"):
            vid = v.get("id")
            if vid in seen:
                raise ValueError("duplicate id")
            seen.add(vid)
            total += 1
            typ = v.get("type")
            if typ in ("car", "van", "bus", "truck"):
                body = typ
                width = {"car": 1.8, "van": 2.0, "bus": 2.5, "truck": 2.5}[typ]
            elif typ in ("bike", "trike", "trike2"):
                body = "car"
                # 非机动车适配小尺寸 car；宽度按原车型经验估算
                width = {"bike": 0.7, "trike": 1.2, "trike2": 1.2}[typ]
            else:
                raise ValueError("type")
            if typ not in lengths:
                raise ValueError("length")
            if vid not in ids:
                ids[vid] = len(ids)
                bodies.append([body, lengths[typ], width])
            x, y = float(v.get("x")), float(v.get("y"))
            ang, speed = float(v.get("angle")), float(v.get("speed"))
            a = math.radians(ang)
            half = lengths[typ] / 2
            row.append([
                ids[vid],
                round(x - half * math.sin(a), 4),
                round(y - half * math.cos(a), 4),
                round(math.radians(90 - ang), 6),
                speed,
            ])
        frames.append([t, row])
    if len(frames) != 990 or total != count:
        raise ValueError("frames/count")

    states = []
    for s in ET.parse(root / f"{key}.tls.xml").getroot().iter("tlsState"):
        if s.get("id") != "J":
            continue
        t = float(s.get("time"))
        state = s.get("state")
        if not t.is_integer() or not 0 <= t < 990 or int(t) != len(states):
            raise ValueError("tls time")
        if state is None or len(state) != 19:
            raise ValueError("state length")
        if any(state[i] != "g" for i in (0, 5, 9, 15)):
            raise ValueError("right-turn state")
        states.append((int(t), state))
    if len(states) != 990:
        raise ValueError("tls count")

    signals = []
    prev = None
    for i, (t, state) in enumerate(states):
        if i == 0 or i == len(states) - 1 or state != prev:
            signals.append([t, "J", state])
        prev = state
    return {"frames": frames, "signals": signals}
