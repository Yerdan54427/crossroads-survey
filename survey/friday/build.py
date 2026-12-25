"""Bake the Friday home page directly from the original TrafficVision Parquet files."""

import gzip
import json
from collections import defaultdict

import numpy as np
from continuity import LINK, candidates, footway, link, walk_windows
from evidence import (
    ARMS,
    CALIBRATION,
    GAP_START,
    GAP_END,
    OUTPUT,
    SOURCES,
    digest,
    load,
    movement,
    project,
    rows,
    select,
    signals,
    span,
)
from outlets import outlet, receiving_lane, references
from pack import STRIDE, pack
from projection import car, fade, outlet_crossing, walk, yield_lines
from registration import SIZES, fit_approach, stop_lanes
from stopping import hold_positions, intervals, occupied_crossing, stops


def tag(raw):
    r, g, b = [float(np.nanmedian(raw["top_" + c])) for c in "rgb"]
    if r > b + 23 and r > g + 10:
        return "red"
    if b > r + 16 and b > g + 5:
        return "blue"
    if g > r + 10 and g > b:
        return "green"
    if (r + g + b) / 3 > 156:
        return "white"
    if (r + g + b) / 3 < 78:
        return "dark"
    return "grey"


def motors(report):
    entries, releases = [
        {r["journey_id"]: r for r in rows("model/motor_" + name + ".csv") if r["in_camera_hour"] == "True"}
        for name in ("entries", "releases")
    ]
    for key in entries.keys() & releases.keys():
        assert entries[key]["release_event_id"] == releases[key]["event_id"]
    report.update(
        entries=len(entries), releases=len(releases), linked=len(entries.keys() & releases.keys())
    )
    keys = entries.keys() | releases.keys()
    # Only consume unused, explicitly associated outlet IDs, at most once.
    matches = candidates(releases, keys)
    walks = defaultdict(list)
    for row in rows("model/slip_walks.csv"):
        walks[row["arm"]].append((project(row, "start_clip_s"), project(row, "end_clip_s")))
    report.update(linkCandidates=len(matches), links=0, linkedSamples=0, yieldConflicts=0)
    raw, refs = load("vehicle", keys | set(matches.values()))
    exits = references(refs, releases)
    lines = yield_lines(refs, releases)
    resolved = stop_lanes(releases)
    report["laneTies"] = len(resolved)
    report["exitMatches"] = 0
    report["motorSamples"] = 0
    grouped = defaultdict(list)
    for key in sorted(keys):
        entry, release = entries.get(key), releases.get(key)
        event = entry or release
        times = raw[key]["t"]
        mask = (times >= span(key)[0]) & (times < span(key)[1])
        part = select(raw[key], mask)
        report["motorSamples"] += len(part["t"])
        gate = float(entry["t_camera_s"]) if entry else None
        passed = float(release["t_camera_s"]) if release else None
        other = raw.get(matches.get(key))
        combined = link(part, other, release)
        while True:
            tr = movement(combined)
            stopped, estimated = stops(tr, raw[key], entry, gate, passed)
            joined = combined is not part
            paint_event = {**release, "lane": resolved[key]} if key in resolved else release
            if not paint_event:
                paint_event = outlet_crossing(tr, entry, refs[key], lines)
                report["exitMatches"] += int(paint_event is not None)
            exit_lane = receiving_lane(tr, paint_event, exits)
            x, y, d, lane, origin, final, measured = car(
                tr, entry, paint_event, refs[key], lines, exit_lane
            )
            if not joined:
                break
            if occupied_crossing(
                release, part["t"][-1], other["t"][0], d, tr["t"], SIZES[event["class_final"]][0], walks
            ):
                combined = part
                report["yieldConflicts"] += 1
                continue
            report["links"] += 1
            report["linkedSamples"] += len(combined["t"]) - len(part["t"])
            tr["quality"][tr["t"] > part["t"][-1]] |= LINK
            break
        if key in resolved:
            tr["quality"] |= 16
        x, y = outlet(tr, paint_event, x, y, exits)
        meta = dict(
            id=key,
            arm=event["arm"],
            body=event["class_final"],
            turn=event["turn_final"],
            src=event["turn_src"],
            filled=event["turn_filled"] == "True",
            gate=gate,
            release=passed,
            # Only use pairs observed within the same camera hour for analysis.
            # The source also includes donor lags for unmatched entries.
            sectionMetres=float(entry["gate_offset_est_m"]) if entry and release else None,
            delayProxy=float(entry["delay_proxy_s"]) if entry and release else None,
            approachStopped=round(stopped, 3),
            junctionEnd=tr["junctionEnd"] if release else None,
            stopSpans=intervals(tr),
            stopEstimated=estimated,
            continuation=matches[key] if joined else None,
            linkStart=round(float(part["t"][-1]), 6) if joined else None,
            paint=tag(part),
            firstLane=origin,
            lastLane=final,
        )
        grouped[meta["arm"]].append((meta, tr, x, y, d, lane, measured))
    del raw, refs
    for arm in ARMS:
        vehicles = grouped.pop(arm)
        fit_approach(arm, vehicles)
        for meta, tr, x, y, d, lane, _ in vehicles:
            hold_positions(tr, x, y)
            yield pack(tr, x, y, d, lane, meta)


def walkers(report):
    trips, slips = rows("source/friday/walk/trips.csv"), rows("model/slip_walks.csv")
    tracks, _ = load("pedestrian", {i["journey_id"] for i in trips + slips})
    by_person = defaultdict(list)
    report.update(main=0, slip=0, walkSamples=0, contextSamples=0, longerWalks=0)
    for slip, source in [(False, trips), (True, slips)]:
        for row in source:
            key = row["journey_id"]
            raw = tracks[key]
            if slip:
                lo, hi = project(row, "start_clip_s"), project(row, "end_clip_s")
                mask = (raw["t"] >= lo) & (raw["t"] <= hi)
            else:
                mask = (raw["frame_id"] >= int(row["start_frame"])) & (
                    raw["frame_id"] <= int(row["end_frame"])
                )
            mask &= (raw["t"] >= span(key)[0]) & (raw["t"] < span(key)[1])
            if mask.sum() < 2:
                continue
            label = "slip" if slip else "main"
            report[label] += 1
            info = dict(
                kind=label,
                arm=row["direction"][0],
                direction=row["direction"],
                journey=key,
                start=round(float(raw["t"][mask][0]), 6),
                end=round(float(raw["t"][mask][-1]), 6),
                inferred=slip and (row["start_src"] == "C" or row["end_src"] == "C"),
            )
            by_person[row.get("person_key") or key].append((info, row, slip))
    report["people"] = len(by_person)
    for person, group, source, original in walk_windows(by_person, tracks):
        infos = [leg[0] for leg in group]
        report["walkSamples"] += original
        report["contextSamples"] += len(source["t"]) - original
        report["longerWalks"] += int(len(source["t"]) > original)
        tr = movement(source, True)
        t = tr["t"]
        x, y, d = [np.zeros_like(t) for _ in range(3)]
        joins = []
        for i, (info, row, slip) in enumerate(group):
            k = (t >= info["start"] - 0.00001) & (t <= info["end"] + 0.00001)
            x[k], y[k], d[k] = walk(select(tr, k), row, slip)
            if info["inferred"]:
                tr["quality"][k] |= 8
            if i:
                joins.append((infos[i - 1]["end"], info["start"]))
        for lo, hi in joins:
            # There is no painted line between these two measured legs.
            # Blend positions on the island and explicitly tag the link.
            a = max(0, np.searchsorted(t, lo - 1.65) - 1)
            b = min(len(t) - 1, np.searchsorted(t, hi + 1.65))
            sl = slice(a, b + 1)
            f = (t[sl] - t[a]) / (t[b] - t[a])
            for p in (x, y, d):
                p[sl] = p[a] + (p[b] - p[a]) * (0.55 * f + 0.45 * fade(f))
            tr["quality"][sl] |= 8
        footway(tr, x, y, d, infos[0], True)
        footway(tr, x, y, d, infos[-1], False)
        meta = dict(id=person, arm=infos[0]["arm"], body="walk", legs=infos)
        yield pack(tr, x, y, d, np.zeros_like(t), meta)


def main():
    report = dict(checkError=round(CALIBRATION["map_check_rmse_est_m"], 2))
    packed = list(motors(report)) + list(walkers(report))
    agents, tracks = zip(*sorted(packed, key=lambda p: (p[0]["start"], p[0]["id"])))
    phases = signals()
    inputs = {
        name: digest(name)
        for name in (
            "src/intersection/roads.ts",
            "src/scene/slip.ts",
            "src/scene/lanes.ts",
            "survey/friday/build.py",
            "survey/friday/continuity.py",
            "survey/friday/stopping.py",
            "survey/friday/projection.py",
            "survey/friday/evidence.py",
            "survey/friday/pack.py",
            "survey/friday/outlets.py",
            "survey/friday/registration.py",
        )
    }
    data = dict(
        version="L5-camera-3",
        gap=dict(start=GAP_START, end=GAP_END),
        step=1,
        stride=STRIDE,
        agents=agents,
        tracks=tracks,
        inputs=inputs,
        evidence=SOURCES,
        signals=phases,
        report=report,
        sizes=SIZES,
    )
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUTPUT.with_suffix(".tmp")
    tmp.write_bytes(gzip.compress(payload, compresslevel=6, mtime=0))
    tmp.replace(OUTPUT)
    print(report)
    print(
        len(agents),
        "spans",
        sum(a["points"] for a in agents),
        "key frames",
        round(len(payload) / 1e6, 2),
        "MB standalone",
        round(OUTPUT.stat().st_size / 1e6, 2),
        "MB gzip",
    )


if __name__ == "__main__":
    main()
