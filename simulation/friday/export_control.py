"""Export a short, independently replayable Friday L5 baseline for the control page."""
import argparse
import csv
import gzip
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "sumo"
CONTROL = HERE.parents[1] / "src/control"


def rows(filename):
    with (SOURCE / filename).open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def registration():
    """Index real lane lengths and join split internal turns into one continuous movement."""
    net = ET.parse(SOURCE / "friday.net.xml")
    lengths = {q.get("id"): float(q.get("length")) for q in net.iter("lane")
               if "passenger" in q.get("allow", "")}
    onward = {c.get("from") + "_" + c.get("fromLane"): c.get("via")
              for c in net.iter("connection") if c.get("from").startswith(":J_") and c.get("via")}
    turns = {}
    for c in net.iter("connection"):
        if c.get("tl") != "J" or not c.get("from").endswith("_in"):
            continue
        chain = [c.get("via")]
        while chain[-1] in onward:
            chain.append(onward[chain[-1]])
        distance = sum(lengths[k] for k in chain)
        offset = 0
        for lane in chain:
            turns[lane] = dict(entry=c.get("from")[0], exit=c.get("to")[0],
                               start=int(c.get("fromLane")), end=int(c.get("toLane")),
                               offset=offset, distance=distance)
            offset += lengths[lane]
    walk = [e.get("id") for e in net.iter("edge")
            if any("pedestrian" in lane.get("allow", "") for lane in e.findall("lane"))]
    return dict(lengths=lengths, turns=turns, walk=walk)


def observe(folder, binary, start, duration, route=None, added=None):
    """Stream the requested time window. Run the same prehistory from t=0 for both cases."""
    folder.joinpath("observe.add.xml").write_text(
        '<additional><timedEvent type="SaveTLSStates" source="J" dest="lights.xml"/></additional>',
        encoding="utf-8")
    args = [binary, "-c", str(SOURCE / "friday.sumocfg"), "--seed", "514807",
            "--end", str(start + duration), "--additional-files", "observe.add.xml",
            "--fcd-output", "fcd.xml", "--device.fcd.begin", str(start),
            "--fcd-output.acceleration", "true", "--statistic-output", "stats.xml",
            "--no-duration-log", "--no-step-log"]
    if route:
        args.extend(["--route-files", str(route.resolve())])
    env = os.environ.copy()
    home = env.get("SUMO_HOME", "")
    # SUMO on Windows cannot resolve non-ASCII SUMO_HOME via getenv, even though
    # it accepts those same paths as argv. Keep local XSD validation available.
    if os.name == "nt" and not home.isascii() and (Path(home) / "data/xsd").is_dir():
        local = folder / "schema/data/xsd"
        if not local.exists():
            shutil.copytree(Path(home) / "data/xsd", local)
        env["SUMO_HOME"] = "schema"
    subprocess.run(args, cwd=folder, env=env, check=True, timeout=120, capture_output=True,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    roster = {r["agent_id"]: r for r in rows("friday_agents.csv")}
    roster.update(added or {})
    types = {v.get("id"): v for v in ET.parse(SOURCE / "friday.rou.xml").iter("vType")}
    links = rows("links.csv")
    ref = rows("friday_program.csv")
    vehicles = rows("vehicle_map.csv")
    heads = {}
    for arm in "NESW":
        heads[arm] = {turn: [int(float(r["link_index"])) for r in vehicles
                            if r["turn"] == turn and r["arm"] == arm] for turn in ("left", "through")}
        for half in ("in", "out"):
            heads[arm][half] = next(int(r["link_index"]) for r in links
                                    if r["road_half"] == arm + "_" + half and r["walk_from"] == "curb")

    def lights(state):
        colors = {"G": "green", "g": "green", "r": "red", "y": "amber"}
        return {arm: dict(left=colors[state[h["left"][0]]], straight=colors[state[h["through"][0]]],
                          walkIn=state[h["in"]] in "Gg", walkOut=state[h["out"]] in "Gg")
                for arm, h in heads.items()}

    phases = (p for p in ET.parse(folder / "lights.xml").iter("tlsState")
              if float(p.get("time")) >= start)
    index, last = 0, {}
    for _, f in ET.iterparse(folder / "fcd.xml"):
        if f.tag != "timestep":
            continue
        t = float(f.get("time"))
        phase = next(phases, None)
        if phase is None:
            raise ValueError(f"缺少实放信号 {t}")
        state = phase.get("state")
        if phase.get("id") != "J" or float(phase.get("time")) != t or len(state) != 41:
            raise ValueError(f"信号与轨迹不同步 {t}")
        if state != ref[int(phase.get("phase"))]["state"]:
            raise ValueError(f"原配时与实放灯态不符 {t}")
        if t != start + index * 0.5:
            raise ValueError(f"轨迹缺帧 {t}")
        objects = []
        for elem in f:
            key = elem.get("id")
            r = roster[key]
            obj = dict(id=key, body=r["body"], **{k: float(elem.get(k)) for k in ("x", "y", "angle", "speed")})
            if key in last and last[key] != t - 0.5:
                obj["breakBefore"] = True
            last[key] = t
            if elem.tag == "vehicle":
                spec = types[elem.get("type")]
                obj.update(length=float(spec.get("length")), width=float(spec.get("width")),
                           lane=elem.get("lane"), lanePosition=float(elem.get("pos")),
                           arm=r["arm"], turn=r["turn"], exitArm=r["exit_arm"])
                if "acceleration" in elem.attrib:
                    obj["acceleration"] = float(elem.get("acceleration"))
            else:
                obj["edge"] = elem.get("edge")
            objects.append(obj)
        f.clear()
        index += 1
        yield dict(time=t, objects=objects, tlsState=state, lights=lights(state))
    if index != duration * 2 or next(phases, None) is not None:
        raise ValueError("回放时间范围不完整")


def recording(frames, route=None):
    def sha(file):
        return hashlib.sha256(file.read_bytes()).hexdigest()
    return dict(version=1, network="friday-l5-v1", step=0.5, seed=514807, plan_id="base",
                network_sha256=sha(SOURCE / "friday.net.xml"),
                demand_sha256=sha(route or SOURCE / "friday.rou.xml"), frames=frames)


def export(folder, binary, start, duration):
    frames = list(observe(folder, binary, start, duration))
    users = {o["id"]: o["body"] for f in frames for o in f["objects"]}
    people = sum(body == "walk" for body in users.values())
    print(len(frames), "frames,", len(users) - people, "vehicles,", people, "pedestrians")
    return recording(frames)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--sumo", default="sumo")
    cli.add_argument("--start", type=int, default=0, help="seconds after 17:00")
    cli.add_argument("--duration", type=int, default=60)
    cli.add_argument("--output", type=Path, help="destination .json or .json.gz")
    args = cli.parse_args()
    if args.start < 0 or not 1 <= args.duration <= 60 or args.start + args.duration > 3600:
        cli.error("时段应在 17:00 至 18:00 内，片段长度为 1 至 60 秒")
    if not args.output and (args.start or args.duration != 60):
        cli.error("自选片段请指定 --output，避免覆盖首分钟样例")
    with tempfile.TemporaryDirectory() as tmp:
        result = export(Path(tmp), args.sumo, args.start, args.duration)
    target = args.output or CONTROL / "friday-60.json.gz"
    raw = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    target.write_bytes(gzip.compress(raw, mtime=0) if target.suffix == ".gz" else raw)
    if not args.output:
        (CONTROL / "friday-map.json").write_text(json.dumps(registration(), indent=2) + "\n", encoding="utf-8")
