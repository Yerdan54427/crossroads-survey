"""Camera plane -> aligned WebGL surface. No traffic or signal model."""

import math

import numpy as np
from evidence import ARMS, LAYOUT, MARKINGS, ROADS, SCALE, offset, project
from scipy.ndimage import gaussian_filter1d
from scipy.optimize import isotonic_regression
from stopping import right_progress


def smooth(x, width=2.1):
    if len(x) < 3:
        return x
    # Linear padding keeps velocity at the ends of a short observed segment.
    pad = int(4 * width + 1)
    return gaussian_filter1d(np.pad(x, pad, mode="reflect", reflect_type="odd"), width)[pad:-pad]


def fade(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * x * (10.0 + x * (-15.0 + 6.0 * x))


def rotate(arm, x, z):
    # Match createRoadStage: the nose of an incoming north car points along +X.
    # Pose is (X, -Z), so atan2 yields Three's positive Y rotation.
    i = ARMS.index(arm)
    co, si = (1, 0, -1, 0)[i], (0, 1, 0, -1)[i]
    return x * co - z * si, -x * si - z * co


def monotonic(s, tr):
    """Suppress camera shake at rest before fitting a non-reversing path."""
    # A detector can report motion while the ground point has barely moved
    # over an entire second. A plateau must be stationary in both tests.
    parked = (tr["v"] < 0.19) | (gaussian_filter1d(tr["v"], 3.5) < 0.55) & (
        np.abs(np.gradient(gaussian_filter1d(s, 5.0))) * 12 < 0.33
    )
    s = s.copy()
    for start, end in np.flatnonzero(np.diff(np.r_[False, parked, False])).reshape(-1, 2):
        if end - start >= 5:
            s[start:end] = np.median(s[start:end])
    return isotonic_regression(s).x


def station(tr, d, lat, road, slip):
    """Signed displacement along the trajectory, including a curved bypass."""
    x, y = smooth(tr["x"], 1.5), smooth(tr["y"], 1.5)
    if slip:
        # Integrating noisy speed magnitudes makes stopped vehicles creep.
        # Project signed increments onto the tangent of the observed bend.
        n = len(road["lanes"])
        a = np.clip((19.0 - d + lat - 3.0 * n - 2.0) / 39.0, 0, 1) * np.pi / 2
        a = (a[1:] + a[:-1]) * 0.5
        line = np.array(MARKINGS["arms"][road["direction"]]["stop_plan"])
        u, v = (line[-1] - line[0]) / np.linalg.norm(line[-1] - line[0])
        dx, dy = np.diff(x), np.diff(y)
        delta = (v * dx - u * dy) * np.cos(a) + (u * dx + v * dy) * np.sin(a)
    else:
        delta = np.hypot(np.diff(x), np.diff(y))
        w = fade((smooth(tr["v"]) - 0.20) / 0.28)
        delta *= (w[1:] + w[:-1]) / 2
    # Do not integrate detector jitter as distance travelled during a stop.
    if not slip:
        delta[tr["waiting"][:-1]] = 0
    return monotonic(np.r_[0.0, delta.cumsum()], tr)


def axes(tr, arm, ref, key):
    """Project every raw position, correcting for the skew/step in the painted stop line."""
    t, x, y = tr["t"], tr["x"], tr["y"]
    a, *_, b = np.array(MARKINGS["arms"][arm]["stop_plan"])
    u, v = (b - a) / np.linalg.norm(b - a)

    def calibrate(px, py, labels):
        # Residual relative to a straight stop line. Its change is small and
        # slow. The motion between labels comes from the original detections.
        error = labels - (ref["mx"] * px + ref["my"] * py)
        return x * px + y * py + np.interp(t - offset(key), ref["t"], error)

    return calibrate(-v, u, ref["d_m"]), calibrate(u, v, ref["lane_m"])


def yield_lines(refs, releases):
    # At the diagonal right-turn crossing, lateral minus longitudinal
    # position is the normal coordinate. Fit it from witnessed passages.
    positions = {arm: [] for arm in ARMS}
    for key, event in releases.items():
        if event["turn_final"] == "right":
            ref = refs[key]
            at = float(event["t_clip_s"])
            positions[event["arm"]].append(np.interp(at, ref["t"], ref["lane_m"] - ref["d_m"]))
    return {arm: np.median(values) for arm, values in positions.items()}


def outlet_crossing(tr, entry, ref, lines):
    """Anchor a visible exit across a gap in the stop-line table, for drawing only."""
    if entry["turn_method"] != "separate_outlets":
        return None
    key, arm = entry["journey_id"], entry["arm"]
    d, lateral_m = axes(tr, arm, ref, key)
    if entry["turn_final"] == "right":
        d = lines[arm] - (lateral_m - d)
    # Interpolate the signed gate distance on the original camera clock.
    t = tr["t"]
    crossing = np.flatnonzero((d[:-1] > 0) & (d[1:] <= 0) & (t[1:] >= float(entry["t_camera_s"])))
    if not len(crossing):
        return None
    k = crossing[0]
    passed = t[k] + (t[k + 1] - t[k]) * d[k] / (d[k] - d[k + 1])
    out = ref["out_distance_m"]
    usable = (ref["t"] + offset(key) > passed) & (out > -30)
    exit_time = None
    if usable.any() and out[usable].min() <= 0 <= out[usable].max():
        exit_time = np.interp(0, np.maximum.accumulate(out[usable]), ref["t"][usable])
    tr["quality"][t >= passed - 1] |= 32
    return {
        **entry,
        "lane": entry["late_lane"] or entry["lane"],
        "t_camera_s": passed,
        "exit_t_clip_s": exit_time,
    }


def lateral(road, d, u, entry, release, slip):
    """Keep witnessed changes of lane. Blend over distance so stopped cars never slide."""
    width = road["laneWidth"]
    n = len(road["lanes"])
    arm = road["direction"]
    # Centre of lane 1 and typical pitch on the original camera plane.
    # Recovered from the median offset for each labelled inbound lane.
    first, pitch = dict(E=(2.05, 2.96), W=(2.12, 2.95), N=(1.43, 2.92), S=(0.92, 2.94))[arm]
    measured = 1 + (smooth(u, 3) - first) / pitch
    last = release or entry
    final = int(last["lane"] if release else last["late_lane"] or last["lane"])
    if slip:
        final = n + 1
    else:
        final = min(final, n)
        if release and release["turn_final"] == "through":
            final = max(road["left"] + 1, final)
        elif release and release["turn_final"] == "left":
            final = min(final, road["left"] + road["sharedCount"])
    origin = int(entry["lane"]) if entry else final
    if not slip and origin > n:
        origin = n

    def centre(lane):
        if lane > n:
            return road["halfWidth"] + LAYOUT["slipWidth"] / 2
        return road["inboundStart"] + (lane - 0.5) * width

    p, q = centre(origin), centre(final)
    limit = float(entry["gate_offset_est_m"]) if entry else 0
    # A slip lane separates from the outermost main lane before the arc.
    until = LAYOUT["bend"] + road["dx"] - road["stop"]
    z = np.full_like(d, q)
    if p != q:
        # Use the measured lateral midpoint where possible. Keep the departure
        # and arrival tangent to both lane axes, even for a late detection.
        usable = (d > until) & (d < limit + 7.0)
        half = max(8.0, 3.6 * abs(q - p))
        if usable.any():
            error = np.abs(measured - (origin + final) * 0.5)
            k = np.argmin(np.where(usable, error, np.inf))
            mid = d[k]
        else:
            mid = limit * 0.55
        mid = np.clip(mid, until + half + 1, max(until + half + 1, limit - 1))
        z = q + (p - q) * fade((d - mid + half) / (2 * half))
    if not slip:
        # The lane occupied while queuing may differ from the exit annotation,
        # even when there is no upstream event. Use observed lateral positions
        # on a distance grid, so a later merge cannot drag a waiting car sideways.
        grid = np.arange(0, 206, 0.5)
        # The south approach bends upstream. Its lane-1 datum drifts more
        # than twenty metres from the extrapolated stop normal. Use median
        # lateral offsets by station from observed, gate-labelled passages.
        stations, baseline, pitches = {
            "N": ([0, 10, 18, 30], [1.46, 1.35, 1.28, 1.28], [2.92] * 4),
            "S": (
                [0, 10, 18, 30, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140],
                [
                    0.9,
                    0.76,
                    0.66,
                    0.64,
                    1.18,
                    1.45,
                    -1.12,
                    -3.9,
                    -6.5,
                    -9.6,
                    -12.6,
                    -16.35,
                    -20.25,
                    -24.1,
                ],
                [2.94, 2.94, 2.94, 2.94, 3.15, 3.1, 3.0, 2.96, 2.73, 2.59, 2.34, 2.22, 2.13, 2.1],
            ),
            "W": (
                [0, 10, 18, 30, 50, 60, 70, 80, 90, 100],
                [2.1, 2.02, 1.83, 1.46, 1.14, 1.14, 1.65, 2.7, 4.05, 5.56],
                [2.95, 2.95, 2.95, 2.97, 2.96, 2.95, 2.93, 2.8, 2.61, 2.32],
            ),
            "E": ([0, 10, 18, 30, 50, 70], [2.1, 2.04, 1.85, 1.65, 1.44, 1.23], [2.96] * 6),
        }[arm]
        datum = np.interp(grid, stations, baseline)
        pitch = np.interp(grid, stations, pitches)
        # While stopped, retain the lane where the actual observations were
        # concentrated, rather than the final noisy frame of a long queue.
        before = d >= 0
        if not before.any():
            return z, q, origin, final
        bins = np.clip(np.rint(d[before] * 2).astype(int), 0, len(grid) - 1)
        count = np.bincount(bins, minlength=len(grid))
        total = np.bincount(bins, weights=u[before], minlength=len(grid))
        raw = np.interp(grid, grid[count > 0], total[count > 0] / count[count > 0])
        observed = 1 + (raw - datum) / pitch
        observed = np.clip(observed, 1, n + fade((grid - until) / 11))
        # Preserve actual lateral transitions while centering each track
        # within the stripe. The bias towards the centre fades at lane lines.
        band = np.floor(observed)
        fraction = observed - band
        centered = band + 0.25 * fraction + 0.75 * fade(fraction)
        trace = road["inboundStart"] + (centered - 0.5) * width
        # A kerb-side queue should be rendered at its recorded position even
        # when the track eventually changes lanes after pulling away.
        weights = np.ones_like(grid) + np.minimum(420, count * 0.55)
        trace = gaussian_filter1d(trace * weights, 6, mode="nearest") / gaussian_filter1d(
            weights, 6, mode="nearest"
        )
        # Lock the longest wait in a local neighbourhood to its observed
        # lane. A short mistaken association must not shift an entire queue.
        peaks = np.flatnonzero(count > 26)
        while peaks.size:
            peak = peaks[np.argmax(count[peaks])]
            spacing = np.abs(grid - grid[peak])
            peaks = peaks[spacing[peaks] > 8]
            anchor = centre(int(np.clip(round(observed[peak]), 1, n)))
            if grid[peak] < 8 and release:
                anchor = q
            trace += (anchor - trace) * (1 - fade((spacing - 1.25) / 10.0))
        if release:
            trace = q + (trace - q) * fade(grid / 13)
        trace = gaussian_filter1d(trace, 4.6, mode="nearest")
        if release:
            trace[:6] = q + (trace[:6] - q) * fade(grid[:6] / 3.0)
        z = np.interp(d, grid, trace)
    return z, q, origin, final


def slip_path(road, s):
    # s=0 at the photographed yield line, not a new signal.
    radius = LAYOUT["radius"]
    bend = LAYOUT["bend"]
    arc = s + LAYOUT["slipCrossing"] - 2.9
    angle = np.clip(arc / radius, 0, np.pi / 2)
    x = -bend - road["dx"] + radius * np.sin(angle) + np.minimum(arc, 0)
    z = bend + road["dz"] - radius * np.cos(angle) + np.maximum(arc - radius * np.pi / 2, 0)
    return x, z


def path(road, turn, center, lane):
    stop = road["stop"]
    i = ARMS.index(road["direction"])
    if turn == "through":
        return (lambda s: (s - stop, np.full_like(s, center))), stop * 2
    if turn == "uturn":
        exit_z = -road["outboundStart"] - 0.5 * road["laneWidth"]
        radius = (center - exit_z) * 0.5
        length = math.pi * radius

        def loop(s):
            tangent = s - 8
            a = np.clip(tangent / radius, 0, np.pi)
            x = 8 - stop + radius * np.sin(a) + np.minimum(tangent, 0) - np.maximum(tangent - length, 0)
            z = center - radius * (1 - np.cos(a))
            return x, z

        return loop, 16 + length
    if turn == "left":
        cross = ROADS[ARMS[(i + 1) % 4]]
        exit_x = cross["outboundStart"] + (min(lane, cross["outbound"] - 1) - 0.5) * road["laneWidth"]
        # Tangent straights over the zebras, then a quarter ellipse parametrised
        # by arc length. Each source lane keeps its receiving lane.
        lead = 5.7
        rx, rz = stop + exit_x - lead, cross["stop"] + center - lead
        theta = np.linspace(0, np.pi / 2, 301)
        arc = np.r_[0.0, np.hypot(np.diff(rx * np.sin(theta)), np.diff(rz * np.cos(theta))).cumsum()]

        def left(s):
            r = s - lead
            a = np.interp(r, arc, theta)
            return (
                lead - stop + np.minimum(r, 0) + rx * np.sin(a),
                center - rz * (1 - np.cos(a)) - np.maximum(r - arc[-1], 0),
            )

        return left, arc[-1] + lead * 2
    raise ValueError(turn)


def car(tr, entry, release, ref, lines, exit_lane):
    event = release or entry
    key, arm = event["journey_id"], event["arm"]
    road = ROADS[arm]
    t = tr["t"]
    stop = road["stop"]
    turn = event["turn_final"]
    slip = (release and turn == "right") or (not release and int(entry["lane"]) == road["inbound"])
    d, lat = axes(tr, arm, ref, key)
    travel = station(tr, d, lat, road, slip)
    # Preserve the physical video crossing time; fit the measured progression
    # to the display arc length rather than advancing it with a model speed.
    passed = float(release["t_camera_s"]) if release else None
    if slip:
        gate = float(entry["t_camera_s"]) if entry else None
        travel = right_progress(tr, travel, gate, passed)
    if passed is not None:
        s = travel - np.interp(passed, t, travel)
    else:
        # A partial right-turn trace ends relative to the diagonal yield
        # line, not the main stop bar. The main road uses signed d below.
        remaining = (lines[arm] - (lat[-1] - d[-1])) / np.sqrt(2) if slip else 0
        s = travel - travel[-1] - max(0.0, remaining)
    if slip:
        length = LAYOUT["radius"] * np.pi / 2 - LAYOUT["slipCrossing"] + 2.9
        x, z = slip_path(road, s)
        distance = -s
        lateral_d = distance + LAYOUT["bend"] + road["dx"] - stop - (LAYOUT["slipCrossing"] - 2.9)
        change, q, origin, lane = lateral(road, lateral_d, lat, entry, release, True)
        z += change - q
    else:
        # Regress noisy along-road observations onto a non-reversing path.
        d = smooth(d, 1.35)
        observed = -d
        if release:
            observed -= np.interp(passed, t, observed)
            before = t <= passed
            lead = observed[before]
            if len(lead) > 1:
                lead = monotonic(lead, {"v": tr["v"][before]})
            s[before] = np.minimum(0.0, lead)
        else:
            s = monotonic(observed, tr)
        change, q, origin, lane = lateral(road, -s, lat, entry, release, False)
        move, length = path(road, turn if release else "through", q, exit_lane or lane)
        exit_time = project(release, "exit_t_clip_s")
        if exit_time and passed < exit_time <= t[-1] + 0.2:
            measured = np.interp(exit_time, t, s)
            if measured > 1:
                ratio = np.clip(length / measured, 0.70, 1.32)
                portion = np.clip(s / measured, 0, 1)
                # Endpoint corrections have zero derivative at the stop lines.
                s += (ratio - 1) * measured * portion**2 * (3 - 2 * portion)
        distance = -s
        x, z = move(s)
        z += change - q
        if not release and s[-1] > 0:
            # A few tracks end *inside* the intersection. Keep the visible
            # fragment, including its measured sideways motion. Do not pin
            # a moving vehicle to the bar or complete a guessed turn.
            grid = np.arange(0, np.ceil(s[-1]) + 1, 0.5)
            lateral_m = gaussian_filter1d(np.interp(grid, s, lat), 4, mode="nearest")
            z += np.interp(s, grid, lateral_m - lateral_m[0]) * fade(s / 6)
            tr["quality"][s > 0] |= 64
    if release:
        exit_time = project(release, "exit_t_clip_s")
        if exit_time is None or exit_time <= passed:
            # No timestamp for the exit. Limit the estimate to the modelled
            # crossing path (for a right turn, the end of the slip curve).
            exit_time = np.interp(length, s, t)
        tr["junctionEnd"] = min(exit_time, t[-1])
    # Lane is an observation-based display estimate, numbered from the median.
    lane_now = (change - road["inboundStart"]) / road["laneWidth"] + 0.5
    lane_now = np.where(distance >= 0, np.clip(lane_now, 1, road["inbound"]), 0)
    X, Y = rotate(arm, x, z)
    return X, Y, distance, lane_now, origin, lane, lat


def walk(tr, row, slip):
    """Project footsteps onto the matching stripe or refuge, never onto a motor lane."""
    arm = row["direction"][0]
    road = ROADS[arm]
    xy = np.c_[tr["x"], tr["y"]]
    if slip:
        length = MARKINGS["right_turns"][arm]["crossing_est_m"]
        # A slip crossing runs perpendicular to the arc at its midpoint.
        # Measured advancement is taken from the person's own raw path.
        d = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))]
        if d[-1] > 0.2:
            f = d / d[-1]
        else:
            f = (tr["t"] - tr["t"][0]) / (tr["t"][-1] - tr["t"][0])
        if row["direction"].endswith("corner"):
            f = 1 - f
        r = LAYOUT["radius"] + (0.5 - f) * (LAYOUT["slipWidth"] + 0.85)
        x = -LAYOUT["bend"] - road["dx"] + r / np.sqrt(2)
        z = LAYOUT["bend"] + road["dz"] - r / np.sqrt(2)
        dist = (1 - f if row["direction"].endswith("sidewalk") else f) * length
    else:
        cross = MARKINGS["crosswalks"][arm]
        a, b = np.array(cross["plan_centerline"]) * SCALE
        unit = (b - a) / np.linalg.norm(b - a)
        u = (xy - a) @ unit
        lateral = (xy - a) @ np.array([-unit[1], unit[0]])
        # Match both curbs and the centre of the refuge. A wider model
        # median must not cause a sudden burst of speed on the island.
        half = road["halfWidth"]
        length = cross["length_est_m"]
        in_end = cross["half_in_est_m"]
        out_start = in_end + cross["island_along_est_m"]
        z = np.interp(u, [0, (in_end + out_start) * 0.5, length], [half, road["medianCenter"], -half])
        over = np.maximum(0, np.maximum(-u, u - length))
        z += np.sign(z) * (1 - np.exp(-over / 4)) * 5.6
        x = LAYOUT["zebraOffset"] - road["stop"] + 1.28 * np.tanh(lateral / 2.35)
        # Waiting pedestrians occupy the triangular island beyond the zebra.
        x -= 0.38 * fade(over / 3) * np.minimum(over, 6.0)
        dist = length - u if row["direction"] == cross["directions"][0] else u
    x, z = smooth(x, 2.6), smooth(z, 2.6)
    parked = smooth(tr["v"]) < 0.18
    for start, end in np.flatnonzero(np.diff(np.r_[False, parked, False])).reshape(-1, 2):
        if end - start >= 6:
            x[start:end] = np.median(x[start:end])
            z[start:end] = np.median(z[start:end])
    X, Y = rotate(arm, smooth(x, 1.6), smooth(z, 1.6))
    return X, Y, dist
