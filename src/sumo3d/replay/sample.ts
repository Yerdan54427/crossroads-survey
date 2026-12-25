import type { Replay, Dot, Body } from './data'
import type {
  IntersectionFrame,
  RenderActor,
  Lights,
  Light,
  Paint,
  VehicleBody,
  Motion,
} from '../classic/intersection/frame'
import { pedestrianSize } from '../classic/intersection/frame'
import type { Direction } from '../../survey/types'

export type Sample = IntersectionFrame & { states: Map<string, string> }

const order: Direction[] = ['N', 'E', 'S', 'W']
const straightIdx = [0, 5, 13, 19]
const leftIdx = [3, 10, 16, 23]
const paints: Paint[] = ['red', 'blue', 'green', 'white', 'grey', 'dark']

function wrap(a: number): number {
  let x = a % (2 * Math.PI)
  if (x <= -Math.PI) x += 2 * Math.PI
  if (x > Math.PI) x -= 2 * Math.PI
  return x
}

function lightOf(s: string | undefined): Light {
  if (s === 'g' || s === 'G') return 'green'
  if (s === 'y' || s === 'Y') return 'amber'
  return 'red'
}

function isGo(s: string | undefined, idx: number): boolean {
  if (s === undefined || idx >= s.length) return false
  const c = s[idx]
  return c === 'g' || c === 'G'
}

// Cumulative travelled distance per frame; one Float64Array per frame, same
// length as that frame's dots. Only carries over from the immediately
// preceding frame when the same id is present there.
function buildPaths(frames: Replay['frames']): Float64Array[] {
  const out: Float64Array[] = new Array<Float64Array>(frames.length)
  let prevMap: Map<number, { x: number; y: number; dist: number }> | null = null
  for (let f = 0; f < frames.length; f++) {
    const dots = frames[f][1]
    const dist = new Float64Array(dots.length)
    const curMap = new Map<number, { x: number; y: number; dist: number }>()
    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]
      if (curMap.has(d[0])) continue
      const prev = prevMap !== null ? prevMap.get(d[0]) : undefined
      const v = prev !== undefined ? prev.dist + Math.hypot(d[1] - prev.x, d[2] - prev.y) : 0
      dist[i] = v
      curMap.set(d[0], { x: d[1], y: d[2], dist: v })
    }
    out[f] = dist
    prevMap = curMap
  }
  return out
}

export function createSampler(
  data: Replay,
  origin: [number, number],
  classic = false,
): { start: number; end: number; sample: (time: number) => Sample } {
  const frames = data.frames
  const signals = data.signals
  const bodies = data.bodies

  let start = NaN
  let end = NaN
  if (frames.length > 0) {
    start = frames[0][0]
    end = frames[frames.length - 1][0]
  }
  if (signals.length > 0) {
    const s0 = signals[0][0]
    const s1 = signals[signals.length - 1][0]
    if (!(start <= s0)) start = s0
    if (!(end >= s1)) end = s1
  }

  // First frame time at which each object id appears.
  const firstSeen = new Map<number, number>()
  for (let f = 0; f < frames.length; f++) {
    const t = frames[f][0]
    for (const d of frames[f][1]) {
      if (!firstSeen.has(d[0])) firstSeen.set(d[0], t)
    }
  }

  const paths = buildPaths(frames)

  // Signal records grouped per controller, sorted by time (non-decreasing).
  const byCtrl = new Map<string, { t: number; s: string }[]>()
  for (let i = 0; i < signals.length; i++) {
    const rec = signals[i]
    let arr = byCtrl.get(rec[1])
    if (!arr) {
      arr = []
      byCtrl.set(rec[1], arr)
    }
    arr.push({ t: rec[0], s: rec[2] })
  }
  for (const arr of byCtrl.values()) arr.sort((a, b) => a.t - b.t)

  function findFrame(t: number): number {
    if (frames.length === 0 || t < frames[0][0]) return -1
    let lo = 0
    let hi = frames.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (frames[mid][0] <= t) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  function signalStates(t: number): Map<string, string> {
    const out = new Map<string, string>()
    for (const [id, arr] of byCtrl) {
      if (arr.length === 0) continue
      if (t > arr[arr.length - 1].t) continue
      if (arr[0].t > t) continue
      let lo = 0
      let hi = arr.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (arr[mid].t <= t) lo = mid
        else hi = mid - 1
      }
      out.set(id, arr[lo].s)
    }
    return out
  }

  function classicLights(states: Map<string, string>): Lights | null {
    const s = states.get('J')
    if (s === undefined) return null
    const lights = {} as Lights
    for (let i = 0; i < order.length; i++) {
      lights[order[i]] = {
        left: lightOf(s[leftIdx[i]]),
        straight: lightOf(s[straightIdx[i]]),
        walkIn: isGo(s, 33 + 2 * i),
        walkOut: isGo(s, 26 + 2 * i),
        walkInRefuge: isGo(s, 25 + 2 * i),
        walkOutRefuge: isGo(s, 34 + 2 * i),
      }
    }
    return lights
  }

  function paintFor(index: number, body: Body): Paint | undefined {
    if (body === 'walk') return undefined
    return paints[index % paints.length]
  }

  function sample(time: number): Sample {
    const states = signalStates(time)
    const lights: Lights | null = classic ? classicLights(states) : null
    const base: Sample = { time, visible: [], queues: [], lights, states }

    if (frames.length > 0 && (time < frames[0][0] || time > frames[frames.length - 1][0])) {
      return base
    }
    const i = findFrame(time)
    if (i < 0) return base
    const cur = frames[i]
    const next = i + 1 < frames.length ? frames[i + 1] : null
    const hasNext = next !== null && next[0] > cur[0]
    const alpha = hasNext && next ? (time - cur[0]) / (next[0] - cur[0]) : 0

    let nextMap: Map<number, { d: Dot; dist: number }> | null = null
    if (hasNext && next) {
      nextMap = new Map()
      const ndots = next[1]
      const ndist = paths[i + 1]
      for (let j = 0; j < ndots.length; j++) {
        if (!nextMap.has(ndots[j][0])) nextMap.set(ndots[j][0], { d: ndots[j], dist: ndist[j] })
      }
    }

    const curDist = paths[i]
    const visible: RenderActor[] = []
    const seen = new Set<number>()
    for (let j = 0; j < cur[1].length; j++) {
      const d = cur[1][j]
      const id = d[0]
      if (seen.has(id)) continue
      seen.add(id)
      if (id < 0 || id >= bodies.length) continue
      const info = bodies[id]
      const body = info[0]
      const size = body === 'walk' ? pedestrianSize : [info[1], info[2]]
      let x = d[1]
      let y = d[2]
      let yaw = d[3]
      let speed = d[4]
      let travelled = curDist[j]
      if (hasNext && nextMap) {
        const nd = nextMap.get(id)
        if (nd) {
          x = d[1] + (nd.d[1] - d[1]) * alpha
          y = d[2] + (nd.d[2] - d[2]) * alpha
          yaw = d[3] + wrap(nd.d[3] - d[3]) * alpha
          speed = d[4] + (nd.d[4] - d[4]) * alpha
          travelled = curDist[j] + (nd.dist - curDist[j]) * alpha
        }
      }
      const pose: Motion = {
        x: x - origin[0],
        y: y - origin[1],
        yaw,
        speed,
        travelled,
        initialYaw: yaw,
        curvature: 0,
        frontTravel: travelled,
        rearTravel: travelled,
        frontTurn: 0,
      }
      const agentBody: VehicleBody | 'walk' = body === 'walk' ? 'walk' : (body as VehicleBody)
      visible.push({
        index: id,
        agent: {
          id: String(id),
          body: agentBody,
          paint: paintFor(id, body),
          start: firstSeen.get(id) ?? time,
        },
        pose,
        size: [size[0], size[1]],
      })
    }
    visible.sort((a, b) => a.index - b.index)

    return { time, visible, queues: [], lights, states }
  }

  return { start, end, sample }
}
