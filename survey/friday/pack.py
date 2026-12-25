"""Time-adaptive compression. Positions are centimetres, time is milliseconds."""

import base64

import numpy as np
from evidence import span
from projection import smooth

STRIDE = 12


def reduce(t, x, y, tr, yaw, walking):
    # Preserve every change of provenance, including the two samples bordering
    # an occlusion. Preserve turns, braking and real stops at higher resolution.
    moving = tr["v"] > (0.13 if walking else 0.33)
    dt = np.where(moving, 0.25, 1.0)
    grid = (t / dt + 0.5).astype(np.int64)
    keep = np.r_[True, (np.diff(grid) != 0) | (np.diff(tr["quality"]) != 0)]
    keep[:-1] |= np.diff(tr["quality"]) != 0
    if not walking:
        # Keep both endpoints of each plateau even when all motion is subpixel.
        keep[1:] |= np.diff(tr["waiting"])
    keep[-1] = True
    for _ in range(3):
        idx = np.flatnonzero(keep)
        if len(idx) == len(t):
            break

        def error(col):
            return np.abs(col - np.interp(t, t[idx], col[idx]))

        missed = (
            (error(x) > 0.025)
            | (error(y) > 0.025)
            | (error(yaw) > 0.012)
            | (error(tr["v"]) > np.where(moving, 0.095, 0.17))
            | ((error(tr["east"]) > 0.11) | (error(tr["north"]) > 0.11))
        )
        if not missed.any():
            break
        keep |= missed
    return keep


def encode(table):
    # Delta + ZigZag + little-endian base-128, then base64 for file:// and
    # online playback. Each actor is independently seekable in every chunk.
    diff = np.diff(table, axis=0, prepend=np.zeros((1, STRIDE), dtype=np.int32)).reshape(-1)
    zz = (diff << 1) ^ (diff >> 31)
    assert zz.max() < 2**21
    rows = np.empty((len(zz), 3), dtype=np.uint8)
    for i in range(3):
        n = zz >> (7 * i)
        rows[:, i] = (n & 127) | ((n > 127) << 7)
    return base64.b64encode(rows[(rows != 0) | (np.arange(3) == 0)].tobytes()).decode("ascii")


def pack(tr, x, y, d, lanes, metadata):
    t = tr["t"]
    walk = metadata["body"] == "walk"
    distance = np.r_[0.0, np.hypot(np.diff(x), np.diff(y)).cumsum()]
    # Tangents are measured in metres, not frames. When a car pauses, it
    # retains its previous tangent and the wheels also stop rotating.
    window = 0.43 if walk else 1.2

    def tangent(p):
        return np.interp(distance + window, distance, p) - np.interp(distance - window, distance, p)

    yaw = np.unwrap(np.arctan2(tangent(y), tangent(x)))
    if walk:
        yaw = smooth(yaw, 2.5)
    keep = reduce(t, x, y, tr, yaw, walk)
    columns = [
        1000 * (t - t[0]),
        x * 100,
        y * 100,
        yaw * 10000,
        tr["v"] * 100,
        tr["east"] * 100,
        tr["north"] * 100,
        tr["heading"] * 10,
        tr["a"] * 100,
        d * 100,
        lanes * 10,
        tr["quality"],
    ]
    table = np.column_stack(columns)[keep]
    if not np.isfinite(table).all():
        raise ValueError("nonfinite track " + metadata["id"])
    table = np.rint(table).astype(np.int32)
    # The last exposure is displayed until its own clip boundary. Do not
    # extend into the gap. The last L5A exposure lasts four 24 Hz ticks.
    end = float(t[-1])
    cutoff = span(metadata["id"])[1]
    if 0 < cutoff - end <= 4 / 24 + 1e-5:
        end = float(cutoff)
        tick = round(1000 * (end - t[0]))
        if tick > table[-1, 0]:
            table = np.vstack((table, table[-1]))
            table[-1, 0] = tick
    assert np.all(np.diff(table[:, 0]) > 0)
    metadata.update(
        start=round(float(t[0]), 6),
        end=round(end, 6),
        points=len(table),
        confidence=round(float(np.nanmedian(tr["confidence"])) * 100),
    )
    return metadata, encode(table)
