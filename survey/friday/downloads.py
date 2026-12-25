"""Build both Friday download archives from the inputs pinned by video.json.gz."""

import gzip
import hashlib
import json
import shutil
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCE = ROOT / "survey/raw/TrafficVision_L5_Friday"
DEST = ROOT / "下载数据"
MANIFEST = ROOT / "src/downloads.json"
FILES = {
    "01 道路几何与标定": ["docs/reference/camera_calibration.json", "source/evidence/road_geometry.json"],
    "02 机动车": [
        "model/motor_entries.csv", "source/evidence/motor_positions.csv.gz",
        "model/motor_releases.csv", "tracks/vehicle_tracks.parquet",
    ],
    "03 行人": ["tracks/pedestrian_tracks.parquet", "model/slip_walks.csv", "source/friday/walk/trips.csv"],
    "04 信号配时": ["input/camera/signals_fit.csv"],
}


def build(path, label, full_url, evidence):
    folder = f"周五路口三维复现数据-{label}/"
    readme = (HERE / "downloads.md").read_text(encoding="utf-8")
    files = {}
    for group, sources in FILES.items():
        for source in sources:
            name = Path(source).name
            if label == "精简版" and name.endswith(".parquet"):
                link = f"[{name}](./{group.replace(' ', '%20')}/{name})"
                readme = readme.replace(link, f"`{name}`（仅完整版）")
                continue
            files[folder + group + "/" + name] = source
    if label == "精简版":
        title, body = readme.split("\n", 1)
        readme = (f"{title}\n\n> **精简版**包含 8 份数据和本说明。两份逐帧 Parquet 仅随"
                  f"[完整版]({full_url})提供。文末第一条 SQL 需要完整版，其余两条可在精简版运行。\n{body}")

    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(zipfile.ZipInfo(folder + "README.md"), readme, zipfile.ZIP_DEFLATED)
        for target, source in files.items():
            info = zipfile.ZipInfo(target)
            info.compress_type = zipfile.ZIP_DEFLATED
            with (SOURCE / source).open("rb") as src, archive.open(info, "w") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)

    # Verify the actual archived bytes, including both large Parquet files.
    with zipfile.ZipFile(path) as archive:
        for target, source in files.items():
            with archive.open(target) as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != evidence[source]:
                    raise ValueError(f"{source} 与周五回放的输入不一致")


def main():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    full = next(item for item in manifest["archives"] if item["label"] == "完整版")
    full_url = f"{manifest['release']}/download/{manifest['tag']}/{full['filename']}"
    with gzip.open(HERE / "video.json.gz") as f:
        replay = json.load(f)
    if replay["version"] != "L5-camera-3" or set(replay["evidence"]) != {
        source for sources in FILES.values() for source in sources
    }:
        raise ValueError("回放版本或输入清单有变，请先核对下载说明")
    DEST.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEST) as tmp:
        for item in manifest["archives"]:
            path = Path(tmp) / item["filename"]
            build(path, item["label"], full_url, replay["evidence"])
            item["bytes"] = path.stat().st_size
            with path.open("rb") as f:
                item["sha256"] = hashlib.file_digest(f, "sha256").hexdigest()
            print(path.name, item["bytes"], item["sha256"], flush=True)
        for item in manifest["archives"]:
            (Path(tmp) / item["filename"]).replace(DEST / item["filename"])
        MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
