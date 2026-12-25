import base64, gzip, hashlib, json, sys
from pathlib import Path
import xml.etree.ElementTree as ET

BASE = Path(__file__).resolve().parents[1]
INP = BASE / "data" / "第五轮Demo03_SUMO原始输出"
OUT = BASE / "src" / "control" / "demo03"
KEYS = ("original", "baseline", "optimized")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from demo03_xml import convert


def main():
    tl = json.loads((INP / "timeline.json").read_text(encoding="utf-8"))
    names = ["intersection.net.xml", "result.json"] + [
        f"{k}.{ext}" for k in KEYS for ext in ("fcd.xml", "tls.xml")
    ]
    for name in names:
        if hashlib.sha256((INP / name).read_bytes()).hexdigest() != tl["sha256"][name]:
            raise ValueError(f"sha256 mismatch: {name}")
    sc = tl["scenarios"]
    if sc["baseline"]["route_sha256"] != sc["optimized"]["route_sha256"]:
        raise ValueError("baseline/optimized route_sha256 mismatch")

    root = ET.parse(INP / "intersection.net.xml").getroot()
    for parent in root.iter():
        for child in list(parent):
            if child.tag is ET.Comment:
                parent.remove(child)
    network = ET.tostring(root, encoding="unicode")

    ids, bodies, conv = {}, [], {}
    for k in KEYS:
        conv[k] = convert(INP, k, tl["vehicle_length_m"], ids, bodies, sc[k]["vehicle_records"])

    OUT.mkdir(parents=True, exist_ok=True)
    for k in KEYS:
        replay = {
            "format": "sumo3d.replay", "version": 1, "network": network,
            "bodies": bodies, "frames": conv[k]["frames"],
            "signals": conv[k]["signals"], "warnings": [],
        }
        raw = json.dumps(replay, ensure_ascii=False, separators=(",", ":")).encode()
        (OUT / f"{k}.b64").write_text(
            base64.b64encode(gzip.compress(raw, mtime=0)).decode(), encoding="ascii"
        )

    def metrics(k):
        c = sc[k]["command_metrics"]
        return {
            "westWait": c["west_wait_vehicle_seconds"],
            "wait": c["wait_vehicle_seconds"],
            "passed": c["passed"],
            "green": c["protected_green_seconds"]["W"],
        }

    meta = {
        "instruction": tl["instruction"], "seed": tl["seed"],
        "before": tl["demand_change"]["before"], "after": tl["demand_change"]["after"],
        "scenarios": {k: metrics(k) for k in KEYS},
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    result = json.loads((INP / "result.json").read_text(encoding="utf-8"))
    decision = dict(result["timing"]["result"])
    decision.pop("audit", None)
    if decision.get("seed") != tl["seed"] or decision.get("text") != tl["instruction"]:
        raise ValueError("decision seed/text does not match instruction")
    (OUT / "decision.json").write_text(json.dumps(decision, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
