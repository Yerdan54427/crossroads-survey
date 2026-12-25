"""Bundle the dedicated vehicle page and its three verified replays, never the survey site."""
import csv
import hashlib
import io
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "deploy/7B-PPO-vehicle-demo.zip"


def summary(records):
    stream = io.StringIO(newline="")
    out = csv.writer(stream)
    out.writerow(["案例", "对照类型", "车流编号", "起始秒", "截止秒", "目标进口", "原计划发车", "新计划发车",
                  "原实际入网", "新实际入网", "原目标等待_车秒", "新目标等待_车秒", "原全口等待_车秒",
                  "新全口等待_车秒", "全口等待变化_车秒", "原通过_辆", "新通过_辆", "通过变化_辆",
                  "含恢复段全口等待变化_车秒", "指令"])
    for i, packet in enumerate(records, 1):
        f = packet["result"]["flow"]
        for is_timing, view in [(False, packet), (True, packet.get("timing"))]:
            if not view:
                continue
            r = view["result"]
            if is_timing and packet["result"]["plan_route_hash"] != r["route_hash"]:
                raise ValueError("配时对照的需求文件不一致")
            a, b = r["base"], r["plan"]
            old, new = a["metrics"], b["metrics"]
            # Membership in the demand cohort is the same for timing. Admission can change.
            counts = [f["after"], f["after"], f["enteredAfter"], ""] if is_timing else [
                f["before"], f["after"], f["enteredBefore"], f["enteredAfter"]]
            out.writerow([i, "同车流调配时" if is_timing else "同策略改车流", r["seed"], r["start"],
                          r["end"], r["goal"]["target"], *counts, a["target_wait"], b["target_wait"],
                          old["wait"], new["wait"], -r["saved"], old["passed"], new["passed"],
                          new["passed"] - old["passed"], -r["after_saved"], r["text"]])
    return stream.getvalue().encode("utf-8-sig")


def bundle():
    page = (ROOT / "dist/vehicle/index.html").read_bytes()
    if b"friday-l5-v1" in page or b"BEGIN OPENSSH" in page or b"nl_connection.local" in page:
        raise ValueError("请使用独立的车辆演示入口")
    entries = {"index.html": page, "README.md": (ROOT / "deploy/README.md").read_bytes()}
    records = []
    for n in range(1, 4):
        name = f"v5-{n}.json"
        data = (ROOT / "src/control/vehicle-demo" / name).read_bytes()
        record = json.loads(data)
        if record["tracks"].encode("ascii") not in page:
            raise ValueError(f"{name} 与页面不一致，请重新构建")
        if record.get("timing") and record["timing"]["tracks"].encode("ascii") not in page:
            raise ValueError(f"{name} 配时对照与页面不一致")
        records.append(record)
        entries["replays/" + name] = data
    entries["results.csv"] = summary(records)
    entries["SHA256SUMS.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in entries.items()
    ).encode("ascii")
    with zipfile.ZipFile(DEST, "w") as archive:
        for name, data in entries.items():
            item = zipfile.ZipInfo(name)
            item.external_attr = 0o100644 << 16
            archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(DEST) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != set(entries):
            raise ValueError("离线包校验失败")
    print(DEST.name, DEST.stat().st_size, "bytes", hashlib.sha256(DEST.read_bytes()).hexdigest())


if __name__ == "__main__":
    bundle()
