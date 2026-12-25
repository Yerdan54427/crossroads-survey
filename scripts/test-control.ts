import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeFriday, readRecording } from '../src/control/friday.ts'
import { decode, dirs, displayLane, phaseAt, type Example } from '../src/control/replay.ts'
import { approaches } from '../src/scene/lanes.ts'
import { routeFor } from '../src/scene/routes.ts'
import { activeAt, position } from '../src/survey/motion.ts'

const examples: Example[] = JSON.parse(
  readFileSync(new URL('../src/control/examples.json', import.meta.url), 'utf8'),
)
assert.equal(examples.length, 12)
// Entry index 1 is the outermost through lane. Display indices start at the median.
const display = { W: [4,3,2,1], N: [3,1], E: [6,5,3], S: [4,2] }
const left = { W: 0, N: 0, E: 1, S: 0 }
for (const d of dirs) {
  const road = approaches.find(a => a.direction === d)!
  const mapped = display[d].map((_, i) => displayLane(d, '直行', i+1))
  assert.deepEqual(mapped, display[d])
  assert(mapped.every(i => road.lanes[i].marking !== 'left'))
  assert.equal(road.straight - new Set(mapped).size, d === 'W' ? 0 : 1)
  assert.equal(displayLane(d, '左转', mapped.length+1), left[d])
  assert.equal(routeFor(d, displayLane(d, '右转', 0), '右转').name, 'right-turn')
}
let frames = 0
let shared: Example | undefined
for (const ex of examples) {
  const r = ex.result
  const pair = await decode(ex)
  if (pair.base === pair.plan) shared = ex
  assert.deepEqual(pair.base.frames[0], pair.plan.frames[0])
  for (const key of ['base', 'plan'] as const) {
    const scene = pair[key]
    let elapsed = r.start
    let wait = 0
    for (const [a, b] of scene.lights) {
      assert.equal(a, elapsed)
      assert(b > a)
      elapsed = b
    }
    assert.equal(elapsed, r.finish)
    for (const [i, frame] of scene.frames.entries()) {
      if (i > 0) wait += frame.slice(0, 4).reduce((a, b) => a + b)
      assert.equal(frame[4], wait)
      if (i === r.end - r.start) {
        assert.equal(wait, r[key].metrics.wait)
        assert.equal(frame[5], r[key].metrics.passed)
      }
    }
    frames += scene.frames.length
    for (const trip of scene.trips) {
      const road = approaches.find(a => a.direction === trip.dir)!
      assert(road.lanes[trip.lane])
      assert.equal(trip.turn, ['左转', '直行', '右转'][Number(trip.id[1]) - 1])
      const t = (trip.start + trip.end) / 2
      assert(activeAt(scene, t).includes(trip))
      assert(Number.isFinite(position(trip, t).d))
    }
  }
}

// The west arm moves from yellow to an extra five seconds of green at 11:35.
const example = examples.find(x => x.result.seed === 78000005 && x.result.end === 780)!
const pair = await decode(example)
assert.deepEqual(phaseAt(pair.base.lights, 695), [695, 698, 'W', 'y'])
assert.equal(phaseAt(pair.base.lights, 698)[3], 'r')
assert.deepEqual(phaseAt(pair.plan.lights, 695).slice(1), [700, 'W', 'g'])
assert.equal(phaseAt(pair.plan.lights, 700)[3], 'y')
const frame = pair.plan.frames[695 - example.result.start]
assert.deepEqual(Object.fromEntries(dirs.map((d, i) => [d, frame[i]])), { W: 0, N: 11, E: 2, S: 4 })
assert.equal(example.result.target_saved, 250)
assert.equal(example.result.saved, 135)
await assert.rejects(decode({ ...example, tracks: examples[0].tracks }), /不匹配/)
const mismatched = structuredClone(example)
mismatched.result.plan.samples[0][1]++
await assert.rejects(decode(mismatched), /不匹配/)
const switched = structuredClone(example)
switched.result.plan.spans = switched.result.base.spans
await assert.rejects(decode(switched), /信号配时与车辆轨迹不匹配/)
const reverse = structuredClone(example)
reverse.result.base.spans = reverse.result.plan.spans
await assert.rejects(decode(reverse), /信号配时与车辆轨迹不匹配/)
assert(shared, 'test data must include a plan sharing the baseline trajectory')
for (const key of ['samples', 'missing', 'window', 'recovery', 'per-arm', 'extra', 'delta']) {
  const bad = structuredClone(shared)
  const p = bad.result.plan
  if (key === 'samples') p.samples[0][1] += 10
  if (key === 'missing') p.samples.pop()
  if (key === 'window') p.metrics.passed++
  if (key === 'recovery') p.with_recovery.wait++
  if (key === 'per-arm') p.metrics.arms[1]++
  if (key === 'extra') p.metrics.aged++
  if (key === 'delta') bad.result.target_saved++
  await assert.rejects(decode(bad), /不匹配/, key)
}
assert.equal(frames, 9384)
console.log('智能配时核验通过 ·', examples.length, '组对照，', frames, '帧，含黄灯、全红与错配拒绝')

const flows: Example[] = [1,2,3].map(i => JSON.parse(
  readFileSync(new URL(`../src/control/vehicle-demo/v5-${i}.json`, import.meta.url), 'utf8'),
))
for (const [i, ex] of flows.entries()) {
  const {result:r} = ex, f = r.flow!
  const pair = await decode(ex)
  assert.deepEqual([f.arm,f.before,f.after,f.enteredBefore,f.enteredAfter],
    [['W',241,265,240,264],['N',122,104,122,104],['W',171,188,171,188]][i])
  assert.deepEqual(pair.base.frames[0],pair.plan.frames[0])
  assert.notEqual(r.route_hash,r.plan_route_hash)
  assert.equal(r.finish-r.end,60)
  const bad = structuredClone(ex)
  bad.result.plan_route_hash = r.route_hash
  await assert.rejects(decode(bad), /不匹配/)
  const wrongCount = structuredClone(ex)
  wrongCount.result.flow!.enteredAfter++
  await assert.rejects(decode(wrongCount), /不匹配/)
}
const combined = flows[2], timing = combined.timing!
const afterFlow = await decode(combined), sameTraffic = await decode(timing)
assert.equal(combined.result.plan_route_hash, timing.result.route_hash)
assert.deepEqual(afterFlow.plan.frames, sameTraffic.base.frames)
assert.deepEqual(afterFlow.plan.lights, sameTraffic.base.lights)
assert.deepEqual(timing.result.plan.green, [110,50,40,30])
assert.deepEqual([timing.result.target_saved,timing.result.saved,timing.result.after_saved], [223,80,104])
console.log('第五轮三组车流及新车流下的配时对照通过，含同一初态、发车与入网、需求摘要和恢复段。')

const friday = await readRecording(new Blob([readFileSync(new URL('../src/control/friday-60.json.gz', import.meta.url))]))
assert.deepEqual([friday.vehicles, friday.people, friday.replay.frames.length, friday.end], [69, 5, 120, 59.5])
const zero = friday.at(0)
assert.deepEqual([zero.lights.S.walkIn, zero.lights.S.walkInFromRefuge], [false, true])
assert.equal(friday.at(4.49).lights.W.straight, 'green')
assert.equal(friday.at(4.5).lights.W.straight, 'amber')
assert.equal(friday.at(7.5).lights.W.straight, 'red')
assert.equal(friday.at(9.5).lights.E.straight, 'green')
const west = zero.visible.find(v => v.agent.id === 'L5A-V000041')!
assert.equal(west.lane, 'W_in_4')
assert.ok(Math.abs(west.pose.x - 8) < 1e-6 && Math.abs(west.pose.y + 79.22) < 1e-6)
assert.equal(friday.at(5.5).visible.find(v => v.agent.id === 'L5A-V000122')?.lane, 'S_in_4')
assert.ok(zero.visible.some(v => v.agent.body === 'walk'))
assert.ok(zero.visible.some(v => v.lane?.startsWith('slip_')))
const restored = decodeFriday(JSON.parse(JSON.stringify(friday.replay)))
// JSON normalises a SUMO acceleration of -0.00 to 0.
assert.equal(JSON.stringify(restored.at(36.5).visible), JSON.stringify(friday.at(36.5).visible))
const brief = () => structuredClone({ ...friday.replay, frames: friday.replay.frames.slice(0,2) })
const badTime = brief()
badTime.frames[1].time = 0
assert.throws(() => decodeFriday(badTime), /时间轴/)
assert.throws(() => decodeFriday({...brief(),network:'old'}), /路网/)
const badLane = brief()
badLane.frames[0].objects[0].lane = 'W_in_99'
assert.throws(() => decodeFriday(badLane), /0 秒.*L5A-V000041.*W_in_99/)
const duplicate = brief()
duplicate.frames[0].objects.push(duplicate.frames[0].objects[0])
assert.throws(() => decodeFriday(duplicate), /重复/)
const lights = brief()
lights.frames[0].lights.S.walkIn = true
assert.throws(() => decodeFriday(lights), /信号摘要/)
console.log('周五人车短回放通过，含分向行人灯、车道映射、导入往返和错误拒绝。')
