"""Replay the chosen V5 timetables in the frozen SUMO environment, without a GPU.

Run in the traffic project root. Reads one JSON result, emits one compressed
paired replay. All times are relative to the end of the 330 s warm-up.
"""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import traffic

sim = traffic.sim
traffic.NET = Path('v5/yield')
design = json.loads((traffic.NET / 'design.json').read_text())
states = design['states']
net = ET.parse(traffic.NET / 'intersection.net.xml')
lengths = {lane.get('id'): float(lane.get('length')) for lane in net.iter('lane')}
arms = 'WNSE'  # order of controlled phases, not the WNES queue vector
body_types = dict(car='car', bike='bike', trike='trike', trike2='covered',
                  truck='dump', van='van', bus='bus')


class ReplayMismatch(ValueError):
    """A checked replay invariant failed. Never forward remote diagnostics to the UI."""


def require(ok, message):
    if not ok:
        raise ReplayMismatch(message)


def signal_sha256(spans):
    # Arrays of integer seconds and ASCII phase codes, identical to JSON.stringify.
    return hashlib.sha256(json.dumps(spans, separators=(',', ':')).encode()).hexdigest()


def junction_ranges():
    # Some left-turn links span two internal lanes. Join them before normalizing.
    following = {c.get('from') + '_' + c.get('fromLane'): c.get('via')
                 for c in net.iter('connection') if c.get('from').startswith(':')}
    result = {}
    for c in net.iter('connection'):
        if not c.get('from').startswith('in'):
            continue
        chain = []
        lane = c.get('via')
        while lane:
            chain.append(lane)
            lane = following[lane]
        total = sum(lengths[x] for x in chain)
        offset = 0.0
        for lane in chain:
            result[lane] = (offset, total, int(c.get('fromLane')))
            offset += lengths[lane]
    return result


inside = junction_ranges()


def sample(cars, tick, types):
    # One signed longitudinal coordinate per second. Before the stop line use
    # centimetres. 0..10000 denotes junction progress. Above 10000 use exit cm.
    for vid in sim.vehicle.getIDList():
        lane = sim.vehicle.getLaneID(vid)
        pos = sim.vehicle.getLanePosition(vid)
        if lane.startswith('in'):
            distance = pos - lengths[lane]
            if distance < -222:
                continue
            code, idx = round(distance * 100), int(lane.rsplit('_', 1)[1])
        elif lane.startswith('out'):
            if pos > 222:
                continue
            code, idx = 10000 + round(pos * 100), -1
        else:
            offset, total, idx = inside[lane]
            code = min(10000, max(0, round((offset + pos) * 10000 / total)))
        if vid not in cars:
            # For a car already on its exit edge the prior entry lane is unknown.
            if idx < 0:
                idx = 0 if vid[1] == '3' else int(lane.rsplit('_', 1)[1])
            cars[vid] = [vid, types[vid], idx, tick, []]
        trip = cars[vid]
        if idx >= 0:
            trip[2] = idx  # lane at the junction, or last known approach lane
        require(trip[3] + len(trip[4]) == tick, 'non-contiguous positions')
        trip[4].append(code)


def replay(r, tag, route, types, prefix, cohort=None):
    plan = r[tag]
    start, end, finish = r['start'], r['end'], r['finish']
    require([s[0] for s in plan['samples']] == list(range(start, finish+1, 5)), 'missing sample')
    cars, frames = {}, []
    entered = set()
    traffic.start(route, r['seed'])
    c = traffic.Controller()
    elapsed = -330

    def capture():
        snap = [elapsed, *c.queue, c.cost[0] - initial_wait, sum(c.passes) - initial_count]
        if elapsed % 5 == 0:
            require(snap == plan['samples'][(elapsed-start)//5], f'{tag} queue/metric mismatch at {elapsed}')
        if elapsed in (end, finish):
            metrics = plan['metrics' if elapsed == end else 'with_recovery']
            require([after - before for before, after in zip(initial_arms, c.arm_cost)] == metrics['arms']
                    and c.queue == metrics['tail'] and snap[-2:] == [metrics['wait'], metrics['passed']],
                    'summary mismatch')
        frames.append(snap[1:])
        sample(cars, elapsed, types)

    def advance(index, n, collect=False):
        nonlocal elapsed
        sim.trafficlight.setRedYellowGreenState('J', states[index])
        for _ in range(n):
            sim.simulationStep()
            c._measure()
            elapsed += 1
            if collect:
                if cohort is not None and elapsed <= end:
                    entered.update(cohort.intersection(sim.simulation.getDepartedIDList()))
                capture()

    try:
        for _ in range(2):
            for j, green in enumerate(design['greens']):
                advance(3*j, green)
                advance(3*j+1, 3)
                advance(3*j+2, 2)
        c.reset_metrics()
        for _, j, _, _, switch, *_ in prefix[:start // 5]:
            if switch:
                advance(3*j+1, 3)
                advance(3*j+2, 2)
            else:
                advance(3*j, 5)
        initial_wait, initial_count, initial_arms = c.cost[0], sum(c.passes), c.arm_cost.copy()
        require((initial_wait, initial_count, initial_arms) ==
                (plan['initial']['wait'], plan['initial']['passed'], plan['initial']['arms']),
                'baseline state mismatch')
        capture()
        for a, b, arm, light in plan['spans']:
            require(type(a) is int and type(b) is int and a == elapsed and a < b <= finish
                    and arm in arms and len(arm) == 1 and light in ('g', 'y', 'r'), 'invalid signal span')
            advance(3 * arms.index(arm) + 'gyr'.index(light), b-a, True)
        require(elapsed == finish and c.collisions == c.teleports == 0, 'invalid SUMO replay')
        record = dict(frames=frames, trips=list(cars.values()), signal_sha256=signal_sha256(plan['spans']))
        if cohort is not None:
            record.update(entered=len(entered), planned=len(cohort))
        return record
    finally:
        sim.close()


def pack(r):
    seed = r['seed']
    require(type(seed) == int and 78000000 <= seed < 78000120, 'invalid V5 group')
    for key in ('start', 'end', 'finish'):
        require(type(r[key]) is int and r[key] % 5 == 0, f'{key} must be an integer aligned to 5 s')
    require(0 <= r['start'] < r['end'] <= r['finish'] <= 1650, 'invalid window')
    route = Path(f'v5/data/test/{seed}.rou.xml')
    ref = json.loads(Path(f'v5/results/test/action/{seed}.json').read_text())
    require(hashlib.sha256(route.read_bytes()).hexdigest() == ref['demand_hash'] == r['route_hash'],
            'wrong route file')
    types = {v.get('id'): body_types[v.get('type')] for v in ET.parse(route).iter('vehicle')}
    same = r['base']['spans'] == r['plan']['spans']
    if same:
        for key in ('initial', 'samples', 'metrics', 'with_recovery'):
            require(r['base'][key] == r['plan'][key], f'identical signals but different {key}')
    base = replay(r, 'base', route, types, ref['trace'])
    plan = None if same else replay(r, 'plan', route, types, ref['trace'])
    result = dict(version=1, seed=seed, route_hash=r['route_hash'], start=r['start'],
                  end=r['end'], finish=r['finish'], base=base, plan=plan)
    raw = json.dumps(result, separators=(',', ':')).encode()
    return base64.b64encode(gzip.compress(raw, compresslevel=5, mtime=0)).decode()


if __name__ == '__main__':
    if sys.argv[1:] == ['--examples']:
        out = Path('v5_language/tracks')
        out.mkdir(exist_ok=True)
        for i in range(12):
            name = f'demo_{i:02d}'
            text = pack(json.loads(Path(f'v5_language/results/{name}.json').read_text()))
            (out / (name + '.b64')).write_text(text, encoding='ascii')
            print(name, 'verified', len(text), flush=True)
    else:
        try:
            print('V5REPLAY ' + pack(json.load(sys.stdin)), flush=True)
        except ReplayMismatch:
            print('V5REPLAY_ERROR mismatch', flush=True)
            sys.exit(2)
