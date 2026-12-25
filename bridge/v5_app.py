"""Vehicle-only V5 bridge for a local Windows demo. No SSH credentials or remote model required."""
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
import xml.etree.ElementTree as ET

import nl_crossroads as web
from nl_intent import Goal, Invalid
from v5_demand import parse, adjust
from v5_inference import Client
from v5_model import InferenceError, RUNTIME

SITE = web.SITE
ROOT = web.ROOT
ui = web.ui
os.chdir(ROOT)
os.environ["OMP_NUM_THREADS"] = os.environ["OPENBLAS_NUM_THREADS"] = "1"


def initialize(client):
    home = RUNTIME / "sumo126/sumo"
    if home.exists():
        os.environ["SUMO_HOME"] = str(home)
        if os.name == "nt":
            global dll_handle
            dll_handle = os.add_dll_directory(str(home / "bin"))
    import libsumo
    if home.exists():
        # The SUMO 1.26 Windows library uses a narrow path for XML schemas.
        os.environ["SUMO_HOME"] = os.path.relpath(home)
    if not libsumo.getVersion()[1].startswith("SUMO 1.26.0"):
        raise Invalid("第五轮需要 SUMO 1.26.0，请使用启动脚本。")
    from v5_planner import Planner
    from scene_v5 import OUT, read
    frozen = read(OUT / "freeze.json")
    if any(frozen["weights"][k] != v for k, v in read(RUNTIME / "v5.json")["source"].items()):
        raise Invalid("运行权重与第五轮冻结记录不一致。")
    return Planner(None, client.score)


def goal_info(goal, flow):
    if flow and goal.mode == "base":
        return dict(goal.json(), label="调整车流", target=flow["label"], mode="flow")
    return goal.json()


def source_route(seed):
    return Path(f"v5/data/test/{seed}.rou.xml")


def reference(result, record):
    return dict(route_hash=result["route_hash"], steps=result["base"]["steps"],
                events=[dict(e, t=e["t"]-330) for e in record["events"]
                        if result["start"] <= e["t"]-330 < result["end"]])


def replay(result, route, record, cohort=None, side="base"):
    import nl_tracks
    if hashlib.sha256(route.read_bytes()).hexdigest() != result["route_hash"]:
        raise Invalid("仿真和回放使用的需求文件不一致。")
    types = {v.get("id"): nl_tracks.body_types[v.get("type")] for v in ET.parse(route).iter("vehicle")}
    frames = nl_tracks.replay(result, side, route, types, record["trace"], cohort)
    frames["demand_sha256"] = result["route_hash"]
    return frames


def pack(result, a, b):
    frames = {k: result[k] for k in ("seed", "route_hash", "start", "end", "finish")}
    frames.update(version=1, base=a, plan=b)
    raw = json.dumps(frames, allow_nan=False, separators=(",", ":")).encode()
    return dict(result=result, tracks=base64.b64encode(gzip.compress(raw, compresslevel=5, mtime=0)).decode())


def compare_flow(info, summary, original, changed, old_track, new_track, old_ref, new_ref):
    a, b = original["base"], changed["base"]
    arm = "WNES".index(summary["arm"])
    base = dict(a, name="beforeFlow", target_wait=a["metrics"]["arms"][arm])
    plan = dict(b, name="afterFlow", target_wait=b["metrics"]["arms"][arm])
    sides = (base, plan)
    cards = [dict(name=q["name"], reason="observed", eligible=True, metrics=q["metrics"],
                  target_wait=q["target_wait"]) for q in sides]
    summary = dict(**summary, enteredBefore=old_track["entered"], enteredAfter=new_track["entered"])
    output = dict(original, **info, goal=dict(original["goal"], label="调整车流", mode="flow",
                  arms=summary["arm"], target=summary["label"]), base=base, plan=plan,
                  plan_route_hash=changed["route_hash"], flow=summary, changed=True,
                  variants=cards, choice=1, audit=[old_ref, new_ref],
                  saved=a["metrics"]["wait"]-b["metrics"]["wait"],
                  target_saved=base["target_wait"]-plan["target_wait"],
                  after_saved=a["with_recovery"]["wait"]-b["with_recovery"]["wait"])
    return pack(output, old_track, new_track)


class Local:
    def __init__(self):
        self.lock = threading.Lock()
        self.client = Client()
        self.planner = None
        self.parsed = None

    def stop(self):
        self.client.stop()

    def status(self):
        return dict(app="crossroads-natural-v1", backend="local-v5", configured=True,
                    busy=self.lock.locked(), ready=self.client.ready())

    def call(self, req):
        if not self.lock.acquire(blocking=False):
            raise Invalid("已有本机任务在运行，请稍后再试。")
        try:
            if req.get("stop") is True:
                self.stop()
                self.parsed = None
                return dict(ok=True, stopped=True)
            return self.execute(req)
        except Invalid:
            raise
        except InferenceError as e:
            raise Invalid(str(e)) from e
        except Exception as e:
            import traceback
            traceback.print_exc()
            raise Invalid("本机第五轮推演或数据核验失败，请检查启动窗口，当前结果保留。") from e
        finally:
            self.lock.release()

    def execute(self, req):
        t0 = time.monotonic()
        text, seed, start = req.get("text"), req.get("seed"), req.get("start")
        if not isinstance(text, str) or type(seed) is not int or type(start) is not int:
            raise Invalid("缺少文字、场景或起点。")
        key = (text, seed, start)
        if not self.parsed or self.parsed[0] != key or not self.client.ready():
            self.parsed = (key, parse(text, seed, start, self.client))
        goal, flow, codes = self.parsed[1]
        route = source_route(seed)
        if flow:
            tree, before, after, summary = adjust(route, flow, start, start+goal.duration)
        info = dict(text=text, engine="V5 · PPO + Qwen2.5-7B-Instruct Q4_K_M · LoRA",
                    codes=codes, sumo_version="1.26.0", warmup=330)
        if req.get("preview") is True:
            return dict(ok=True, result=dict(**info, seed=seed, start=start, end=start+goal.duration,
                        goal=goal_info(goal, flow), flow=summary if flow else None))
        if self.planner is None:
            self.planner = initialize(self.client)
        if hashlib.sha256(route.read_bytes()).hexdigest() != self.planner.streams[seed]["demand_hash"]:
            raise Invalid("原始车流与第五轮冻结清单不符。")
        with tempfile.TemporaryDirectory(prefix="v5flow-") as tmp:
            target = route
            if flow:
                target = Path(tmp) / "changed.rou.xml"
                tree.write(target, encoding="utf-8", xml_declaration=True)
                normal = Goal("base", flow["arm"], 0, goal.duration, "normal")
                old, previous = self.planner.live(route, normal, seed, start)
                old_track = replay(old, route, previous, before)
            result, report = self.planner.live(target, goal, seed, start)
            new_track = replay(result, target, report, after if flow else None)
            result.update(info, audit=[reference(result, report)])
            if flow:
                if old["base"]["initial"] != result["base"]["initial"] or old_track["frames"][0] != new_track["frames"][0]:
                    raise Invalid("两次仿真的初始状态不一致，已停止对比。")
                packet = compare_flow(info, summary, old, result, old_track, new_track,
                                      reference(old, previous), reference(result, report))
                if goal.mode == "base":
                    return dict(ok=True, **packet)
                result["appliedFlow"] = summary
            chosen = replay(result, target, report, side="plan") if result["changed"] else None
            result.update(seconds_elapsed=round(time.monotonic()-t0, 2))
            timing = pack(result, new_track, chosen)
            if flow:
                return dict(ok=True, **packet, timing=timing)
            return dict(ok=True, **timing)


def main():
    ui.remote = Local()
    if (web.WEB / "v5/index.html").is_file():
        web.WEB = web.WEB / "v5"
    if not (web.WEB / "index.html").is_file():
        raise SystemExit("请先在网页项目中执行 npm run build:v5。")
    try:
        server = web.Server(("127.0.0.1", ui.PORT), web.Handler)
    except OSError:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(ui.URL + "/status", timeout=3) as reply:
            if json.load(reply).get("backend") != "local-v5":
                raise SystemExit("端口已被其他程序使用，请设置 CROSSROADS_PORT 后重试。")
        if "--no-open" not in sys.argv:
            webbrowser.open(web.URL)
        return
    print("第五轮 7B + PPO 机动车推演", web.URL, "（Ctrl+C 停止）", flush=True)
    if "--no-open" not in sys.argv:
        webbrowser.open(web.URL)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        ui.remote.stop()


if __name__ == "__main__":
    main()
