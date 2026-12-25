import assert from 'node:assert/strict'
import { cameraAnalysis } from '../src/friday/analysis.ts'
import { createFridayPlayback } from '../src/friday/scene.ts'
import { loadFridayReplay } from './friday-parts.ts'
import {
  createPlayer,
  decode,
  sample,
  nextGreen,
  quality,
  signalAt,
  junctionSeconds,
  stopSummary,
  type Motor,
  type Walker,
} from '../src/friday/replay.ts'
import { intersectionRoads } from '../src/intersection/roads.ts'
import { chassis, wheelPose } from '../src/intersection/wheels.ts'
import { approaches } from '../src/scene/lanes.ts'

const data = loadFridayReplay()
const cars = data.agents.filter((a): a is Motor => a.body !== 'walk')
const people = data.agents.filter((a): a is Walker => a.body === 'walk')
const close = (actual: number, expected: number, tol = 0.001) =>
  assert.ok(Math.abs(actual - expected) <= tol, actual + ' ≠ ' + expected)
assert.equal(data.version, 'L5-camera-3')
assert.equal(data.stride, 12)
assert.deepEqual(
  Object.keys(data.evidence)
    .filter((x) => x.endsWith('.parquet'))
    .sort(),
  ['tracks/pedestrian_tracks.parquet', 'tracks/vehicle_tracks.parquet'],
)
assert.ok(Object.keys(data.inputs).every((x) => !x.startsWith('simulation/')))
assert.equal(data.report.motorSamples, 2478041)
assert.equal(data.report.walkSamples, 66558)
assert.equal(data.report.exitMatches, 29)
assert.equal(data.report.linkCandidates, 84)
assert.equal(data.report.links, 58)
assert.equal(data.report.linkedSamples, 5851)
assert.equal(data.report.contextSamples, 39998)
assert.equal(data.report.longerWalks, 242)
const outletIds = cars.flatMap((a) => (a.continuation ? [a.continuation] : []))
assert.equal(outletIds.length, data.report.links)
assert.equal(new Set(outletIds).size, outletIds.length)
assert.ok(cars.every((a) => !outletIds.includes(a.id)))
const rights = cars.filter((a) => a.gate !== null && a.release !== null && a.turn === 'right')
assert.equal(rights.filter((a) => !a.stopEstimated && a.approachStopped === 0).length, 532)
assert.equal(rights.filter((a) => !a.stopEstimated && a.approachStopped > 0).length, 118)
assert.equal(rights.filter((a) => a.stopEstimated).length, 89)
assert.equal(rights.filter((a) => a.stopEstimated && a.approachStopped > 0).length, 30)
const through = new Map<string, number>()
for (const a of people) {
  for (const key of new Set([a.id, a.legs[0].journey])) {
    assert.ok(a.start >= (through.get(key) ?? 0), 'duplicate person or raw walk ' + key)
    through.set(key, a.end)
  }
}
assert.equal(cars.length, 3726)
assert.equal(new Set(cars.map((a) => a.id)).size, 3726)
const inbound = cars.filter((a) => a.gate !== null)
assert.equal(inbound.length, 3333)
assert.equal(cars.filter((a) => a.release !== null).length, 3315)
assert.equal(inbound.filter((a) => a.release !== null).length, 2922)
assert.equal(inbound.filter((a) => !a.filled).length, 2839)
assert.equal(inbound.filter((a) => a.filled && a.src === 'B').length, 289)
assert.equal(inbound.filter((a) => a.src === 'C').length, 205)
assert.equal(new Set(people.map((a) => a.id)).size, 259)
assert.equal(people.flatMap((a) => a.legs).filter((l) => l.kind === 'main').length, 154)
assert.equal(people.flatMap((a) => a.legs).filter((l) => l.kind === 'slip').length, 164)
assert.equal(approaches.find((r) => r.direction === 'E')!.left, 3, 'keep the other surveys unchanged')
for (const r of intersectionRoads) {
  const opposite = intersectionRoads.find((x) => x.direction === r.throughFrom)!
  close(r.laneWidth, 3.2)
  close(r.inboundStart + r.outboundStart, r.medianWidth)
  close(r.halfWidth - r.outboundStart, (r.outbound - 1) * 3.2)
  assert.equal(r.straight, opposite.outbound - 1)
  for (const lane of r.lanes.slice(r.left)) {
    close(lane.center, opposite.outboundStart + (lane.index - r.left + 0.5) * 3.2)
    close(lane.center, lane.straightExit)
  }
}
assert.deepEqual(
  intersectionRoads
    .find((r) => r.direction === 'W')!
    .lanes.slice(1)
    .map((l) => +l.center.toFixed(1)),
  [8, 11.2, 14.4, 17.6],
)

let frames = 0,
  linked = 0,
  recovered = 0
for (const [i, a] of data.agents.entries()) {
  const track = decode(data.tracks[i], a)
  assert.ok(a.start >= 0 && a.start < a.end && a.end <= 3600)
  if (a.id.startsWith('L5A')) assert.ok(a.end <= data.gap.start)
  else assert.ok(a.start >= data.gap.end)
  frames += track.time.length
  for (let k = 0; k < a.points; k++) {
    assert.ok(Number.isFinite(track.east[k]) && Number.isFinite(track.north[k]))
    assert.ok(Math.max(Math.abs(track.x[k]), Math.abs(track.y[k])) < 227)
    assert.ok(track.speed[k] >= 0 && track.speed[k] < 35)
    if (!k) continue
    const ds = track.travelled[k] - track.travelled[k - 1],
      dt = track.time[k] - track.time[k - 1]
    assert.ok(ds >= 0 && ds / dt < 32, a.id + ' excessive position jump ' + ds / dt)
    if (a.body !== 'walk')
      assert.ok(Math.abs(track.yaw[k] - track.yaw[k - 1]) < 0.42, a.id + ' heading discontinuity')
  }
  if (a.body === 'walk') continue
  for (const [begin, end] of a.stopSpans) {
    assert.ok(end > begin)
    const p = sample(track, (begin + end) / 2)
    assert.equal(p.stopped, true)
    assert.deepEqual([p.speed, p.accel, p.heading], [0, 0, null])
    close(sample(track, begin).travelled, sample(track, end).travelled)
  }
  if (!a.stopEstimated && a.gate !== null && a.release !== null) {
    // Do not count a queue still upstream of the survey gate. With repeated
    // waits the driving time between the first and last pause is excluded.
    const lo = a.gate - a.start
    const hi = a.release - a.start
    const total = a.stopSpans.reduce(
      (sum, [start, end]) => sum + Math.max(0, Math.min(hi, end) - Math.max(lo, start)),
      0,
    )
    // Each end of an interval is rounded to its nearest packed millisecond.
    close(total, a.approachStopped, 0.002 + 0.001 * a.stopSpans.length)
  }
  if (a.turn === 'right' && a.gate !== null && a.release !== null) {
    let frozen = 0,
      waiting = false
    for (const [begin, end] of a.stopSpans) {
      if (a.start + begin >= a.gate) close(sample(track, begin).travelled, sample(track, end).travelled, 0.1)
    }
    for (let k = 1; k < a.points; k++) {
      const t = a.start + track.time[k]
      if (t < a.gate || t > a.release) continue
      waiting ||= sample(track, track.time[k]).stopped
      if (a.approachStopped === 0 && !a.stopEstimated) {
        const ds = track.travelled[k] - track.travelled[k - 1]
        frozen = ds < 0.001 ? frozen + track.time[k] - track.time[k - 1] : 0
        assert.ok(frozen < 1, a.id + ' artificial wait')
      }
    }
    assert.equal(waiting, a.approachStopped > 0, 'inconsistent stop ' + a.id)
  }
  assert.equal(
    track.quality.some((q) => q & quality.linkedOutlet),
    !!a.continuation,
  )
  if (track.quality.some((q) => q & quality.estimatedCrossing)) {
    assert.equal(a.release, null, 'an estimated passage must not count as an observed release')
    assert.equal(a.src, 'B')
    assert.ok(track.distance.at(-1)! < 0)
    recovered++
  }
  if (track.quality.some((q) => q & quality.partialTrack)) assert.equal(a.release, null)
  if (a.release !== null && a.gate !== null) {
    assert.ok(a.release >= a.gate)
    linked++
  }
}
assert.equal(linked, 2922)
assert.equal(recovered, data.report.exitMatches)
assert.ok(frames > 500000 && frames < data.report.motorSamples)
const get = createPlayer(data)
function observe(id: string, time: number) {
  const v = get(data, time).visible.find((item) => item.agent.id === id)
  assert.ok(v, id + ' missing at ' + time)
  return v
}
// Frame 2732 in L5A and a pedestrian crossing, both on the camera clock.
const car = observe('L5A-V000406', 59.85)
close(car.pose.speed, 5.16134, 0.06)
close(car.pose.accel!, -2.49, 0.08)
close(car.pose.heading!, 64.102, 0.5)
close(car.pose.east, -28.074, 0.09)
close(car.pose.north, -39.15, 0.09)
close(car.pose.distance, 20.38, 0.15)
assert.equal(car.pose.lane, 6)
const ped = observe('L5A-P000153', 15.76)
close(ped.pose.speed, 1.564, 0.08)
close(ped.pose.heading!, 148.51, 1.5)
close(ped.pose.east, 11.45, 0.12)
close(ped.pose.north, 21.85, 0.12)
const pre = observe('L5A-P000054', 76)
assert.equal(pre.index, observe('L5A-P000054', 80).index)
assert.ok(pre.pose.quality & quality.footway)
assert.ok(observe('L5A-P000153', 35).pose.quality & quality.footway)

const original = observe('L5A-V007150', 1899)
assert.equal((original.agent as Motor).approachStopped, 0)
assert.equal(original.pose.stopped, false)
assert.ok(original.pose.speed < 0.5)
assert.ok(observe('L5A-V007150', 1900).pose.travelled > original.pose.travelled + 0.12)
const joined = observe('L5A-V007150', 1916)
assert.equal(joined.index, original.index)
assert.equal((joined.agent as Motor).continuation, 'L5A-V007151')
assert.ok(joined.pose.quality & quality.linkedOutlet)
assert.ok(!get(data, 1980).visible.some((a) => a.index === joined.index))
// A different right turn has a measured pause during a pedestrian crossing.
const waiting = observe('L5A-V001646', 426)
assert.equal(waiting.pose.stopped, true)
assert.equal((waiting.agent as Motor).approachStopped, 1.75)
assert.equal((waiting.agent as Motor).stopEstimated, false)
close(waiting.pose.travelled, observe('L5A-V001646', 427).pose.travelled)
assert.equal(observe('L5A-P003991', 426).agent.body, 'walk')
// Multiple stops with real progress in between, even inside one second.
const resumed = observe('L5A-V002607', 689.98)
assert.equal((resumed.agent as Motor).stopSpans.length, 2)
assert.equal(observe('L5A-V002607', 689.6).pose.stopped, true)
assert.equal(resumed.pose.stopped, false)
assert.equal(observe('L5A-V002607', 690.4).pose.stopped, true)
assert.ok(observe('L5A-V002607', 690.15).pose.travelled > resumed.pose.travelled)
assert.equal((observe('L5A-V000406', 66).agent as Motor).stopEstimated, true)
assert.equal(observe('L5A-V000406', 66).pose.stopped, true)
// This truck stopped inside the junction. The original upstream survey
// ends before that stop. Rewinding must subtract the unplayed portion.
const truck = observe('L5A-V008262', 2191.55)
const truckAgent = truck.agent as Motor
assert.equal(truckAgent.approachStopped, 0)
assert.equal(truckAgent.stopSpans.length, 1)
assert.equal(truck.pose.stopped, true)
assert.deepEqual([truck.pose.speed, truck.pose.accel], [0, 0])
assert.ok(truck.pose.distance < 0 && truck.pose.lane === 0)
close(observe(truckAgent.id, 2156).pose.travelled, observe(truckAgent.id, 2268).pose.travelled)
const movingAgain = observe(truckAgent.id, 2272)
assert.ok(!movingAgain.pose.stopped && movingAgain.pose.speed > 1)
close(stopSummary([truckAgent]).average, 114.85, 0.15)
close(stopSummary([truckAgent], 2191.55).average, 37.06, 0.1)
close(stopSummary([truckAgent], 2153).average, 0)
close(stopSummary([truckAgent], 2181.55).average, 27.06, 0.1)
const truckOnly = { ...data, agents: [truckAgent], tracks: [data.tracks[truck.index]] }
const insideFrame = createPlayer(truckOnly)(truckOnly, 2191.55)
assert.equal(insideFrame.visible.length, 1)
assert.ok(insideFrame.queues.every(q => !q.n && !q.m))
// A downstream stop after the outlet is visible but outside the statistic.
const downstream = observe('L5A-V004792', 1400)
assert.ok(downstream.pose.stopped)
assert.equal(junctionSeconds(downstream.agent as Motor), 0)
const both = { ...truckAgent, start: 0, release: 10, junctionEnd: 24, approachStopped: 3,
  stopSpans: [[2, 5], [12, 16], [19, 28]] as [number, number][] }
assert.deepEqual([9, 10, 15, 18, 21, 28].map(t => stopSummary([both], t).average), [0, 3, 6, 7, 9, 12])
const show = createFridayPlayback(data)
const screen = show(data, 1916, joined.index)
assert.deepEqual(screen.trace!(1911), observe('L5A-V007150', 1911).pose)
assert.equal(show(data, 0, null).lights?.E.straight, 'green')
assert.equal(show(data, 9.7, null).lights?.S.left, 'green')
assert.equal(observe('L5A-V010650', 2486).pose.lane, 5)
assert.equal(observe('L5A-V010650', 2580).pose.lane, 4)
// Both vehicles enter from the west in the same lane.
// The car moves over before reaching the far zebra. The truck stays straight.
close(observe('L5A-V001431', 420).pose.x, 11.2, 0.08)
close(observe('L5A-V001431', 425).pose.x, 8, 0.12)
close(observe('L5A-V001623', 425).pose.x, 11.2, 0.12)
const busA = observe('L5A-V001011', 301).pose
const busB = observe('L5A-V001148', 301).pose
assert.ok(Math.abs(busA.y - busB.y) > data.sizes.bus[1])
assert.ok(Math.abs(busA.yaw) < 0.06 && Math.abs(busB.yaw) < 0.06)
const beyond = observe('L5A-V003178', 882.5)
assert.ok(beyond.pose.quality & quality.estimatedCrossing)
assert.ok(beyond.pose.distance < -75 && beyond.pose.speed > 10)
const partial = observe('L5B-V002874', 3269)
assert.ok(partial.pose.quality & quality.partialTrack)
assert.ok(partial.pose.distance < -20)
const paused = observe('L5A-V000110', 30)
const later = observe('L5A-V000110', 60)
close(paused.pose.travelled, later.pose.travelled)
assert.equal(paused.pose.heading, null)
const tire = (v: typeof car, side = 0) => wheelPose(v.pose, 'car', side, true)
close(tire(paused).roll, tire(later).roll)
const next = observe('L5A-V000406', 59.95)
close((tire(car).roll - tire(next).roll) * chassis.car.radius, next.pose.travelled - car.pose.travelled)
const turn = observe('L5A-V000264', 47)
assert.ok(tire(turn).steer > 0.035 && tire(turn, -0.7).steer > tire(turn, 0.7).steer)
const turning = observe('L5A-V000264', 49)
const revolved = (side: number) => tire(turn, side).roll - tire(turning, side).roll
assert.ok(revolved(0.7) > revolved(-0.7), 'outside wheel must roll farther on a left turn')
assert.equal(wheelPose(turn.pose, 'car', 0, false).steer, 0)
assert.deepEqual(observe('L5A-V000406', 59.85).pose, car.pose)
assert.deepEqual(sample(car.track, 59.85 - car.agent.start), car.pose)
assert.equal(get(data, 2058).cars, 63)
assert.equal(get(data, 2058).people, 14)
assert.equal(get(data, 2721).people, 6)
assert.ok(get(data, 3600).visible.length > 0)
assert.deepEqual(data.gap, { start: 2956.273333, end: 3051 })
assert.ok(get(data, 0).cars > 0)
assert.ok(get(data, 2956.27).cars > 0)
assert.ok(get(data, 3051).cars > 0)
for (const t of [data.gap.start, 3000, 3010, 3050.999]) {
  assert.equal(get(data, t).visible.length, 0)
  assert.equal(signalAt(data, t), null)
  assert.equal(show(data, t, null).lights, null)
  assert.equal(nextGreen(data, t, 'S'), Infinity)
}
assert.equal(nextGreen(data, 2950, 'S'), Infinity)
for (const [arm, gates, releases] of [['E',1237,1186], ['S',696,752], ['W',920,904], ['N',480,473]] as const) {
  const fromArm = cars.filter(a => a.arm === arm)
  assert.equal(fromArm.filter(a => a.gate !== null).length, gates)
  assert.equal(fromArm.filter(a => a.release !== null).length, releases)
}
assert.equal(data.signals.length, 390)
for (const [t, dir, light, left] of [
  [0, 'E', 'green', 3],
  [2.7, 'E', 'amber', 3],
  [5.7, 'E', 'red', 4],
  [9.7, 'S', 'green', 26],
  [2956, 'W', 'green', 1],
  [3051, 'S', 'green', 17],
  [3600, 'S', 'green', 0],
] as const) {
  const p = signalAt(data, t)
  assert.ok(p)
  assert.deepEqual([p.dir, p.light, p.left], [dir, light, left])
}
close(nextGreen(data, 0, 'S'), 9.626667)
assert.equal(nextGreen(data, 10, 'S'), 0)
for (const phase of data.signals) assert.match(phase.walk, /^[01]{8}$/)

// Independently tallied from the source camera entry/release tables.
const dashboard = cameraAnalysis(data)
const totals = dashboard.totals
assert.deepEqual([totals.volume, totals.released, totals.n, totals.known], [3333, 3315, 2922, 2839])
assert.deepEqual(totals.classes, [2207, 390, 671, 65])
assert.deepEqual(totals.turns, [1819, 719, 765, 30])
assert.equal(totals.coverage, '85.18%')
close(totals.speed, 3.5983)
close(totals.delay, 33.34015)
close(totals.stopped, 25.521)
assert.equal(cars.filter(a => junctionSeconds(a) > 0).length, 6)
close(cars.reduce((sum, a) => sum + junctionSeconds(a), 0), 359.302)
assert.equal(stopSummary(cars, 3600).average, totals.stopped)
assert.deepEqual(stopSummary([both], 9), { count: 0, inside: 0, average: 0 })
assert.equal(dashboard.minutes.reduce((sum, m) => sum + m.n, 0), 3333)
close(dashboard.minutes.reduce((sum, m) => sum + m.seconds, 0), 3505.273333)
assert.deepEqual(dashboard.minutes.slice(49, 51).map(m => m.n), [16, 5])
assert.deepEqual([dashboard.peak, dashboard.peakLabel], [963, '17:34–17:49'])
assert.deepEqual(dashboard.byDir.map(g => g.los), ['D', 'B', 'D', 'C'])
assert.deepEqual(dashboard.byDir.map(g => g.n), [1101, 652, 744, 425])
assert.deepEqual(dashboard.byDir.map(g => g.speed.toFixed(2)), ['3.94', '3.65', '3.61', '1.94'])
assert.deepEqual(dashboard.byDir.map(g => g.delay.toFixed(2)), ['42.00', '12.63', '43.90', '24.21'])
assert.equal(dashboard.longest, 106.15)
for (const g of dashboard.byDir) {
  assert.equal(g.turns.reduce((a, b) => a + b), g.volume)
  assert.equal(g.classes.reduce((a, b) => a + b), g.volume)
  for (const i of [0, 49, 50, 59]) {
    let max = 0
    for (let t = i * 60; t < (i + 1) * 60; t++) {
      if (t < data.gap.start || t >= data.gap.end)
        max = Math.max(max, get(data, t).queues.find(q => q.dir === g.dir)!.m)
    }
    close(dashboard.lengths.get(g.dir)![i]!, max, 0.00501)
  }
}
const files = new Map<string, string>()
const stream = loadFridayReplay(files)
const { span, urls } = stream.stream!
assert.equal(urls.length, 30)
assert.equal(stream.tracks.length, 0)
assert.deepEqual(cameraAnalysis(stream), dashboard)
for (const [i, url] of urls.entries()) {
  const tracks = Object.assign([] as string[], JSON.parse(files.get(url)!))
  const part = { ...stream, tracks }
  const partPlayer = createPlayer(part)
  data.agents.forEach((a, k) => {
    if (a.start <= (i + 1) * span && a.end > i * span) assert.equal(tracks[k], data.tracks[k])
  })
  for (const offset of [0, 0.1, span / 2, span - 0.1, span]) {
    const t = i * span + offset,
      whole = get(data, t),
      partial = partPlayer(part, t)
    assert.deepEqual(partial.queues, whole.queues)
    const record = ({ index, pose, gap }: typeof car) => ({ index, pose, gap })
    assert.deepEqual(partial.visible.map(record), whole.visible.map(record))
  }
}
console.log(
  '周五原始视频核验通过，3726 个机动车标识、259 个行人标识、' +
    frames +
    ' 个关键帧、四向车道对齐、停车与滚动、信号和 30 个分段。',
)
