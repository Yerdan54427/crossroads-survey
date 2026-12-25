"""Distinguish a video-supported halt from momentary low velocity."""

import numpy as np
from evidence import project
from scipy.ndimage import median_filter
from scipy.optimize import isotonic_regression


def intervals(tr):
    """Use the same millisecond clock as the packed motion keyframes."""
    t = tr["t"] - tr["t"][0]
    changes = np.diff(np.r_[False, tr["waiting"], False])
    return [
        [round(float(t[a]), 3), round(float(t[min(b, len(t) - 1)]), 3)]
        for a, b in np.flatnonzero(changes).reshape(-1, 2)
    ]


def recorded_bouts(raw, entry, first, last, duration):
    """Resolve repeated stops using the original samples, before clip cropping."""
    if abs(last - first - duration) < 0.002:
        return [(first, last)]
    # At ~12 Hz, take a 3-of-5 vote on the binary low-speed flag. Bridge
    # at most three sample periods including timestamp jitter. This only
    # locates pauses and never filters the speed readout or supplies motion.
    t = raw["t"]
    low = raw["speed"] < float(entry["stopped_threshold_est_mps"])
    low = median_filter(low, size=5, mode="nearest")
    points = t[low & (t >= first - 1e-5) & (t <= last + 1e-5)]
    minimum = float(entry["minimum_bout_s"])
    groups = np.split(points, np.flatnonzero(np.diff(points) > 0.26) + 1)
    bouts = [(g[0], g[-1]) for g in groups if len(g) and g[-1] - g[0] >= minimum - 1e-5]
    # Validate all three annotations before using any inferred boundaries.
    if (
        not bouts
        or abs(bouts[0][0] - first) > 1e-5
        or abs(bouts[-1][1] - last) > 1e-5
        or abs(sum(b - a for a, b in bouts) - duration) > 0.002
    ):
        raise ValueError("Stop intervals disagree with the survey for " + entry["journey_id"])
    return bouts


def stops(tr, raw, entry, gate, passed):
    """Record the survey duration, including explicit zero, without summing isolated frames."""
    t = tr["t"]
    tr["waiting"] = np.zeros(len(t), dtype=bool)
    # The survey clock starts at the upstream gate. A queue may already
    # extend beyond it. Mark those frames without adding time to the label.
    if gate is not None and gate > t[0]:
        mark_bouts(tr, t[0], gate)
    # A zero on the upstream survey says nothing about a subsequent stop.
    # Keep visible downstream pauses for animation too. The statistics window
    # ends at the exit crossing, even if the track continues for much longer.
    if passed is not None:
        mark_outbound(tr, passed)
    measured = entry is not None and entry["strict_stop_s"] != ""
    recorded = float(entry["strict_stop_s"]) if measured else None
    if recorded == 0:
        return 0.0, False

    first, last = project(entry, "first_stop_clip_s"), project(entry, "last_stop_end_clip_s")
    lo, hi = gate if gate is not None else t[0], passed if passed is not None else t[-1]
    if measured and first is not None and last is not None:
        for a, b in recorded_bouts(raw, entry, first, last, recorded):
            tr["waiting"][(t >= max(a, lo) - 1e-5) & (t < min(b, hi) - 1e-5)] = True
        return recorded, False

    duration = mark_bouts(tr, lo, hi)
    return (recorded if measured else float(duration)), True


def mark_bouts(tr, lo, hi):
    t = tr["t"]
    # With missing labels require BOTH sustained low speed and low net travel.
    dt = np.maximum(0, np.minimum(t[1:], hi) - np.maximum(t[:-1], lo))
    low = (tr["v"][:-1] < 0.5) & (dt > 1e-5)
    low &= ((tr["quality"][:-1] | tr["quality"][1:]) & 1) == 0
    duration = 0.0
    for a, b in np.flatnonzero(np.diff(np.r_[False, low, False])).reshape(-1, 2):
        length = dt[a:b].sum()
        if length < 1 - 0.002:
            continue
        move = np.hypot(tr["x"][b] - tr["x"][a], tr["y"][b] - tr["y"][a])
        if move > 0.5 * length:
            continue
        tr["waiting"][a:b] = True
        duration += length
    return duration


def mark_outbound(tr, passed):
    """Estimate stops after the stop/yield line without bridging missing video."""
    t = tr["t"]
    valid = (t >= passed) & ((tr["quality"] & 1) == 0)
    low = valid & median_filter(tr["v"] < 0.5, size=5, mode="nearest")
    if not low.any():
        return

    # A brief detector fluctuation can move the box and immediately return it
    # to the same spot. Only bridge it if both sides are stationary, the
    # centre returns within 30 cm and the whole excursion stays within 60 cm.
    def offset(i, j):
        return np.hypot(tr["x"][j] - tr["x"][i], tr["y"][j] - tr["y"][i])

    groups = np.flatnonzero(np.diff(np.r_[False, low, False])).reshape(-1, 2)
    for (a, b), (c, d) in zip(groups, groups[1:]):
        if t[c] - t[b - 1] > 2 or not valid[b:c].all():
            continue
        if min(t[b - 1] - t[a], t[d - 1] - t[c]) < 0.5:
            continue
        if offset(b - 1, c) <= 0.30 and offset(b - 1, slice(b, c)).max() <= 0.60:
            low[b:c] = True

    for a, b in np.flatnonzero(np.diff(np.r_[False, low, False])).reshape(-1, 2):
        # Do not extrapolate across a missing observation or past the last frame.
        end = b if b < len(t) and valid[b] else b - 1
        if t[end] - t[a] < 1 - 0.002:
            continue
        # Compare short medians so a single jittery frame at a boundary
        # cannot reject a pause. Also reject gradual creeping or a round trip.
        centre = np.array([tr["x"][a:b], tr["y"][a:b]])
        shift = np.median(centre[:, -5:], axis=1) - np.median(centre[:, :5], axis=1)
        if np.linalg.norm(shift) > 0.5 or np.max(np.ptp(centre, axis=1)) > 1.0:
            continue
        tr["waiting"][a:end] = True


def hold_positions(tr, x, y):
    """Pin each stop and taper small projection corrections into adjacent motion."""
    t = tr["t"]
    bouts = np.flatnonzero(np.diff(np.r_[False, tr["waiting"], False])).reshape(-1, 2)
    if not len(bouts):
        return
    # Warp the along-path distance monotonically. This avoids reversing,
    # changing lanes or jumping forward on the first frame after a pause.
    distance = np.r_[0., np.hypot(np.diff(x), np.diff(y)).cumsum()]
    corrected = distance.copy()
    for a, b in bouts:
        b = min(b, len(t) - 1)
        corrected[a:b + 1] = np.median(distance[a:b + 1])
    for a, b in zip(np.r_[0, bouts[:, 1]], np.r_[bouts[:, 0], len(t) - 1]):
        if b <= a + 1:
            continue
        sl = slice(a, b + 1)
        fade = min(0.75, (t[b] - t[a]) / 2)
        left = np.maximum(0, 1 - (t[sl] - t[a]) / fade)
        right = np.maximum(0, 1 - (t[b] - t[sl]) / fade)
        corrected[sl] = distance[sl] + left * (corrected[a] - distance[a]) + right * (corrected[b] - distance[b])
    for column in (x, y):
        column[:] = np.interp(corrected, distance, column)


def right_progress(tr, travel, gate, passed):
    """Remove false plateaus only on the right-turn approach.

    Keep observed progress at each boundary. Confirmed waits remain still.
    On unconfirmed flat spots redistribute a little of the same distance
    from nearby frames. Do not edit the camera velocity or the event clock.
    """
    t = tr["t"]
    start = 0 if gate is None else np.searchsorted(t, gate)
    end = len(t) - 1 if passed is None else min(len(t) - 1, np.searchsorted(t, passed))
    if end <= start:
        return travel
    result = travel.copy()
    waiting = tr["waiting"][start:end]
    breaks = np.flatnonzero(np.diff(np.r_[False, waiting, False])).reshape(-1, 2) + start
    for a, b in breaks:
        result[a : b + 1] = np.median(travel[a : b + 1])
    for a, b in zip(np.r_[start, breaks[:, 1]], np.r_[breaks[:, 0], end]):
        if b <= a + 1:
            continue
        pace = min(0.18, 0.5 * (result[b] - result[a]) / (t[b] - t[a]))
        if pace <= 0:
            continue
        sl = slice(a, b + 1)
        floor = pace * (t[sl] - t[a])
        moving = result[sl] - floor
        result[sl] = isotonic_regression(moving).x.clip(moving[0], moving[-1]) + floor
    return result


def occupied_crossing(release, start, end, distance, times, length, walks):
    """Reject an uncertain link through a pedestrian instead of inventing a stop."""
    if release["turn_final"] != "right":
        return False
    for lo, hi in walks[release["arm"]]:
        a, b = max(start, lo), min(end, hi)
        if a >= b:
            continue
        # The short zebra is 3.14 m deep, centred 2.90 m past the yield line.
        first, last = -np.interp([a, b], times, distance)
        if first - length / 2 < 2.90 + 1.57 and last + length / 2 > 2.90 - 1.57:
            return True
    return False
