import { runningGear } from '../intersection/wheels.ts'
import { pedestrianSize, type BodySize } from '../intersection/frame.ts'
import { bearings, type Direction } from '../survey/types.ts'

export const bodies = { car: '小客车', van: '面包车', truck: '货车', bus: '大客车' }
export const turns = { through: '直行', left: '左转', right: '右转', uturn: '掉头' }
export type CarBody = keyof typeof bodies
// Final field of each packed keyframe in survey/friday/pack.py.
export const quality = {
  interpolated: 1,
  noHeading: 2,
  noAcceleration: 4,
  estimatedCrosswalk: 8,
  adjustedBody: 16,
  estimatedCrossing: 32,
  partialTrack: 64,
  linkedOutlet: 128,
  footway: 256,
} as const
interface Phase {
  start: number
  end: number
  motorEnd: number
  dir: Direction
  light: 'green' | 'yellow' | 'all_red'
  walk: string
  cycle: string
}
interface Actor {
  id: string
  arm: Direction
  start: number
  end: number
  points: number
  confidence: number
}
export interface Motor extends Actor {
  body: CarBody
  turn: keyof typeof turns
  src: 'A' | 'B' | 'C'
  gate: number | null
  release: number | null
  sectionMetres: number | null
  delayProxy: number | null
  approachStopped: number
  junctionEnd: number | null
  stopSpans: [number, number][]
  stopEstimated: boolean
  continuation: string | null
  linkStart: number | null
  filled: boolean
  paint: 'red' | 'blue' | 'green' | 'white' | 'grey' | 'dark'
  firstLane: number
  lastLane: number
}
// The upstream survey ends at release. Intersect subsequent stops with the
// visible part of the junction so seeks never credit time in the future.
export function junctionSeconds(a: Motor, time = Infinity) {
  if (a.release === null || a.junctionEnd === null || time <= a.release) return 0
  const lo = a.release - a.start
  const hi = Math.min(time, a.junctionEnd) - a.start
  let seconds = 0
  for (const [start, end] of a.stopSpans)
    seconds += Math.max(0, Math.min(end, hi) - Math.max(start, lo))
  return seconds
}

// Dashboard and live panel use the same population, including zero-stop cars.
export function stopSummary(cars: Motor[], time = Infinity) {
  let approach = 0, inside = 0, count = 0
  for (const a of cars) {
    if (a.release === null || a.release > time) continue
    approach += a.approachStopped
    inside += junctionSeconds(a, time)
    count++
  }
  return { count, inside, average: count ? (approach + inside) / count : 0 }
}

export interface Leg {
  arm: Direction
  kind: 'main' | 'slip'
  direction: string
  start: number
  end: number
  journey: string
  inferred: boolean
}
export interface Walker extends Actor {
  body: 'walk'
  legs: Leg[]
}
export type Agent = Motor | Walker
export interface Friday {
  gap: { start: number; end: number }
  agents: Agent[]
  tracks: string[]
  sizes: Record<CarBody, [number, number]>
  step: 1
  stride: number
  version: string
  inputs: Record<string, string>
  evidence: Record<string, string>
  signals: Phase[]
  report: {
    linkCandidates: number
    links: number
    linkedSamples: number
    yieldConflicts: number
    longerWalks: number
    contextSamples: number
    laneTies: number
    exitMatches: number
    entries: number
    releases: number
    linked: number
    motorSamples: number
    walkSamples: number
    main: number
    slip: number
    people: number
    checkError: number
  }
  stream?: { urls: string[]; span: number }
}

export function inGap(data: Friday, t: number) {
  return t >= data.gap.start && t < data.gap.end
}

export function signalAt(data: Friday, t: number) {
  const phase = t === 3600 ? data.signals.at(-1) : data.signals.find((p) => p.start <= t && t < p.end)
  if (!phase) return null
  const light = phase.light === 'all_red' ? 'red' : phase.light === 'yellow' ? 'amber' : 'green'
  return {
    ...phase,
    light,
    left: Math.max(0, Math.ceil(phase.motorEnd - t)),
    w: { direction: phase.dir },
  } as const
}
export function nextGreen(data: Friday, t: number, dir: Direction) {
  if (inGap(data, t)) return Infinity
  for (const p of data.signals) {
    if (t < data.gap.start && p.start >= data.gap.end) break
    if (p.end > t && p.dir === dir && p.light === 'green') return Math.max(p.start - t, 0)
  }
  return Infinity
}

export const stride = 12
const scales = [1000, 100, 100, 10000, 100, 100, 100, 10, 100, 100, 10, 1]
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
const mix = (a: number, b: number, f: number) => a + (b - a) * f

export interface Track {
  time: Float64Array
  x: Float64Array
  y: Float64Array
  yaw: Float64Array
  speed: Float64Array
  east: Float64Array
  north: Float64Array
  heading: Float64Array
  accel: Float64Array
  distance: Float64Array
  lane: Float64Array
  stops: [number, number][]
  motor: boolean
  quality: Float64Array
  travelled: Float64Array
  curvature: Float64Array
  frontTravel: Float64Array
  rearTravel: Float64Array
  frontTurn: Float64Array
  dx: Float64Array
  dy: Float64Array
  ds: Float64Array
}

function slope(x: Float64Array, t: Float64Array) {
  // Weighted harmonic means keep a braking car from overshooting and
  // reversing at a stop. Slopes are with respect to irregular camera time.
  const d = new Float64Array(t.length)
  const end = t.length - 1
  d[0] = (x[1] - x[0]) / (t[1] - t[0])
  d[end] = (x[end] - x[end - 1]) / (t[end] - t[end - 1])
  for (let i = 1; i < end; i++) {
    const before = t[i] - t[i - 1],
      after = t[i + 1] - t[i]
    const a = (x[i] - x[i - 1]) / before,
      b = (x[i + 1] - x[i]) / after
    if (a * b <= 0) continue
    const p = 2 * after + before,
      q = 2 * before + after
    d[i] = (p + q) / (p / a + q / b)
  }
  return d
}

export function decode(encoded: string, agent: Agent): Track {
  const bytes = atob(encoded)
  const n = agent.points
  const cols = Array.from({ length: stride }, () => new Float64Array(n))
  const prev = new Int32Array(stride)
  let i = 0
  for (let row = 0; row < n; row++) {
    for (let k = 0; k < stride; k++) {
      let value = 0,
        b = 0,
        shift = 0
      do {
        if (shift > 14 || i >= bytes.length) throw Error('视频轨迹损坏 ' + agent.id)
        b = bytes.charCodeAt(i++)
        value |= (b & 127) << shift
        shift += 7
      } while (b & 128)
      prev[k] += (value >>> 1) ^ -(value & 1)
      cols[k][row] = prev[k] / scales[k]
    }
  }
  const [time, x, y, yaw, speed, east, north, heading, accel, distance, lane, quality] = cols
  if (i !== bytes.length || n < 2 || Math.abs(time[n - 1] - (agent.end - agent.start)) > 0.001)
    throw Error('视频轨迹时间不完整 ' + agent.id)
  const stops = agent.body === 'walk' ? [] : agent.stopSpans
  const travelled = new Float64Array(n)
  for (let j = 1; j < n; j++) {
    if (time[j] <= time[j - 1]) throw Error('视频时间逆序 ' + agent.id)
    travelled[j] = travelled[j - 1] + Math.hypot(x[j] - x[j - 1], y[j] - y[j - 1])
  }
  // Keep the speed history and the live readout on the same zero baseline.
  // A stationary keyframe pair alone is not evidence of a full survey stop.
  if (agent.body !== 'walk') {
    for (let j = 0; j < n; j++) {
      if ((j > 0 && travelled[j - 1] === travelled[j]) ||
          (j + 1 < n && travelled[j + 1] === travelled[j])) {
        speed[j] = 0
        accel[j] = 0
      }
    }
  }
  return {
    time,
    x,
    y,
    speed,
    east,
    north,
    heading,
    accel,
    distance,
    lane,
    quality,
    stops,
    motor: agent.body !== 'walk',
    travelled,
    ...runningGear(agent.body, travelled, yaw),
    dx: slope(x, time),
    dy: slope(y, time),
    ds: slope(travelled, time),
  }
}

// Sampling is a pure function of the requested clock. Seeking, pausing,
// changing speed and changing the camera never integrate a second trajectory.
export function sample(track: Track, time: number) {
  const t = track.time
  let i = 0,
    j = t.length - 1
  while (j - i > 1) {
    const m = (i + j) >>> 1
    if (t[m] <= time) i = m
    else j = m
  }
  const h = t[j] - t[i],
    f = clamp((time - t[i]) / h, 0, 1)
  const f2 = f * f,
    end = f2 * (3 - 2 * f),
    left = h * f * (f - 1) * (f - 1),
    right = h * f2 * (f - 1)
  const linear = (col: Float64Array) => mix(col[i], col[j], f)
  const cubic = (col: Float64Array, d: Float64Array) => mix(col[i], col[j], end) + left * d[i] + right * d[j]
  const travelled = cubic(track.travelled, track.ds)
  const step = track.travelled[j] - track.travelled[i]
  const s = step > 0 ? clamp((travelled - track.travelled[i]) / step, 0, 1) : f
  const stopped = track.stops.some(([begin, end]) => time >= begin && time < end)
  const still = stopped || (track.motor && step === 0)
  const q =
    f <= 0.0001 ? track.quality[i] : f >= 0.9999 ? track.quality[j] : track.quality[i] | track.quality[j]
  return {
    x: cubic(track.x, track.dx),
    y: cubic(track.y, track.dy),
    yaw: mix(track.yaw[i], track.yaw[j], s),
    curvature: mix(track.curvature[i], track.curvature[j], s),
    frontTravel: mix(track.frontTravel[i], track.frontTravel[j], s),
    rearTravel: mix(track.rearTravel[i], track.rearTravel[j], s),
    frontTurn: mix(track.frontTurn[i], track.frontTurn[j], s),
    travelled,
    initialYaw: track.yaw[0],
    stopped,
    still,
    speed: still ? 0 : linear(track.speed),
    accel: still ? 0 : q & quality.noAcceleration ? null : linear(track.accel),
    east: linear(track.east),
    north: linear(track.north),
    heading: still || q & quality.noHeading ? null : ((linear(track.heading) % 360) + 360) % 360,
    distance: linear(track.distance),
    lane: Math.round(linear(track.lane)),
    quality: q,
    key: i,
  }
}

export type Pose = ReturnType<typeof sample>
export interface Visible {
  agent: Agent
  pose: Pose
  index: number
  track: Track
  size: BodySize
  gap: number | null
}

export function createPlayer(source: Friday) {
  const decoded = new Map<number, Track>()
  const buckets = Array.from({ length: 361 }, () => [] as number[])
  source.agents.forEach(({ start, end }, i) => {
    for (let j = Math.floor(start / 10); j < buckets.length && j * 10 < end; j++) buckets[j].push(i)
  })
  return (data: Friday, t: number) => {
    // 17:00 falls between frames. Show the first in-hour exposure at the origin.
    const sampleTime = Math.max(t, source.agents[0].start)
    const visible: Visible[] = []
    const queues = bearings.map((dir) => ({
      dir,
      n: 0,
      present: 0,
      m: 0,
      byTurn: [0, 0, 0, 0],
      tail: null,
      endPoint: null as Pose | null,
    }))
    const lanes = new Map<string, Visible[]>()
    let cars = 0,
      people = 0,
      walking = 0
    for (const index of buckets[Math.min(359, Math.floor(t / 10))] ?? []) {
      const agent = data.agents[index]
      if (sampleTime < agent.start || (t >= agent.end && !(t === 3600 && agent.end === 3600))) continue
      let track = decoded.get(index)
      if (!track) {
        track = decode(data.tracks[index], agent)
        decoded.set(index, track)
      }
      const pose = sample(track, sampleTime - agent.start)
      const size = agent.body === 'walk' ? pedestrianSize : data.sizes[agent.body]
      const item: Visible = { agent, pose, index, size, track, gap: null }
      visible.push(item)
      if (agent.body === 'walk') {
        people++
        if (pose.speed > 0.18) walking++
        continue
      }
      cars++
      if ((agent.release !== null && sampleTime >= agent.release) || pose.distance < 0 || !pose.lane) continue
      const id = agent.arm + pose.lane
      let lane = lanes.get(id)
      if (!lane) lanes.set(id, (lane = []))
      lane.push(item)
      const q = queues[bearings.indexOf(agent.arm)]
      q.present++
      if (!pose.stopped) continue
      q.n++
      const half = data.sizes[agent.body][0] / 2
      const dist = pose.distance + half
      const k = Object.keys(turns).indexOf(agent.turn)
      q.byTurn[k] = Math.max(q.byTurn[k], dist)
      if (dist > q.m) {
        q.m = dist
        q.endPoint = { ...pose, x: pose.x - Math.cos(pose.yaw) * half, y: pose.y - Math.sin(pose.yaw) * half }
      }
    }
    for (const lane of lanes.values()) {
      lane.sort((a, b) => a.pose.distance - b.pose.distance)
      for (let i = 1; i < lane.length; i++) {
        const car = lane[i],
          leader = lane[i - 1]
        const lengths = data.sizes[(car.agent as Motor).body][0] + data.sizes[(leader.agent as Motor).body][0]
        car.gap = Math.max(0, car.pose.distance - leader.pose.distance - lengths / 2)
      }
    }
    // The source may span an hour. Keep only decoded tracks near this tick.
    if (decoded.size > 320) {
      for (const key of decoded.keys()) {
        const a = source.agents[key]
        if (a.end < t - 2 || a.start > t + 2) decoded.delete(key)
      }
    }
    return { queues, visible, cars, people, walking, time: t }
  }
}
export type Frame = ReturnType<ReturnType<typeof createPlayer>>
