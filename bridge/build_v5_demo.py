"""Generate portable paired replays on the student's own V5 computer."""
import json
from pathlib import Path
from v5_app import Local, SITE

EXAMPLES = [
    ("西进口车流增加10%，持续10分钟", 78000000, 0),
    ("未来5分钟，北进口车流减少15%", 78000015, 120),
    ("未来5分钟，西进口车流增加10%，并优先疏通西进口", 78000004, 300),
]

def export(out):
    local = Local()
    out.mkdir(parents=True, exist_ok=True)
    try:
        for i, (text, seed, start) in enumerate(EXAMPLES, 1):
            req = dict(text=text, seed=seed, start=start)
            prev = local.call(dict(req, preview=True))["result"]
            print("预览", i, text, prev["codes"], prev["flow"], flush=True)
            data = local.call(req)
            data.pop("ok")
            r = data["result"]
            print("已核对", r["seed"], r["base"]["metrics"]["wait"], r["plan"]["metrics"]["wait"],
                  "评估数", [len(a["events"]) for a in r["audit"]], flush=True)
            dest = out / f"v5-{i}.json"
            dest.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False,
                                       separators=(",", ":")), encoding="utf-8")
    finally:
        local.stop()


if __name__ == "__main__":
    export(SITE / "src/control/vehicle-demo")
