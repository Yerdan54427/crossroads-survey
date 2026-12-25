import { bearings, type Direction } from '../survey/types.ts'
import { intersectionRoads, layout } from '../intersection/roads.ts'
import { slipPose, slipCrossing } from '../scene/slip.ts'
import { limit } from '../scene/lanes.ts'
import { createSumoPlayback, type SumoObject, type SumoReplay } from '../intersection/sumo.ts'
import type { Lights, Placement } from '../intersection/frame.ts'
import map from './friday-map.json' with { type: 'json' }

const network = 'friday-l5-v1'
const lengths: Record<string, number> = map.lengths
const turns: Record<string, typeof map.turns[keyof typeof map.turns]> = map.turns
const road = (arm: Direction) => intersectionRoads[bearings.indexOf(arm)]
const exits: Record<Direction, number> = { N: 4, E: 4, S: 3, W: 5 }
const rotation = (arm: Direction) => -bearings.indexOf(arm) * Math.PI / 2
const routes = ['uturn', 'left', 'through', 'right']
type Observation = SumoObject & {
  edge?: string; lanePosition?: number; arm?: Direction; exitArm?: Direction; turn?: string
}
type Recording = Omit<SumoReplay, 'frames'> & {
  frames: (SumoReplay['frames'][number] & { tlsState: string })[]
}

// The scene uses (X, -Z). SUMO lane 1 is the outermost motor lane.
function place(arm: Direction, x: number, z: number, angle: number): Placement {
  const a = rotation(arm)
  return { x: x * Math.cos(a) + z * Math.sin(a), y: x * Math.sin(a) - z * Math.cos(a), yaw: a - angle }
}
function end(arm: Direction, lane: number, incoming: boolean, offset = 0) {
  const r = road(arm)
  if (incoming) return place(arm, -r.stop - offset, r.lanes[r.lanes.length - lane].center, 0)
  const spacing = (r.halfWidth - r.outboundStart) / exits[arm]
  return place(arm, r.stop + offset, (lane - 0.5) * spacing - r.halfWidth, Math.PI)
}

function connector(link: typeof turns[string], pos: number): Placement {
  const a = end(link.entry as Direction, link.start, true)
  const b = end(link.exit as Direction, link.end, false)
  const t = Math.min(1, (link.offset + pos) / link.distance)
  const s = 1 - t
  const reach = link.entry === link.exit ? 9 : Math.hypot(b.x - a.x, b.y - a.y) * 0.42
  function axis(start: number, finish: number, component: (angle: number) => number) {
    const c = start + reach * component(a.yaw)
    const d = finish - reach * component(b.yaw)
    return [s ** 3 * start + 3 * s * t * (s * c + t * d) + t ** 3 * finish,
      s * s * (c - start) + 2 * s * t * (d - c) + t * t * (finish - d)]
  }
  const [x, dx] = axis(a.x, b.x, Math.cos)
  const [y, dy] = axis(a.y, b.y, Math.sin)
  return { x, y, yaw: Math.atan2(dy, dx) }
}
function slip(arm: Direction, distance: number) {
  const r = road(arm)
  const p = slipPose(slipCrossing + distance)
  return place(arm, p.x - r.dx, p.z + r.dz, p.angle)
}

// Curb and refuge edges in friday.net.xml, in native east/north coordinates.
const crossings = {
  N: [-12.93, -1.08, 1.08, 11.93], E: [-13.30, -1.15, 1.15, 21.75],
  S: [-12.45, -1.15, 1.15, 16.90], W: [-16.08, -1.18, 1.18, 18.38],
}
const slips = {
  N: [-21.24, 27.65, -25.09, 29.95], E: [21.54, 30.13, 24.71, 35.35],
  S: [25.39, -22.90, 30.51, -26.00], W: [-21.96, -24.50, -24.75, -29.14],
}
function scale(v: number, source: number[], target: number[]) {
  let k = 1
  while (k + 1 < source.length && v > source[k]) k++
  return target[k-1] + (v - source[k-1]) / (source[k] - source[k-1]) * (target[k] - target[k-1])
}
function across(value: number, arm: Direction, low: Direction, high: Direction) {
  const r = road(arm)
  const sign = arm === 'E' || arm === 'S' ? 1 : -1
  const sides = [-sign * r.outboundStart, sign * r.inboundStart].sort((a,b) => a-b)
  const raw = arm === 'N' || arm === 'S'
    ? [-21.56, arm === 'N' ? -19.24 : -18.71, ...crossings[arm], 20.67, 23.57]
    : [-22.68, arm === 'E' ? -20.38 : -20.43, ...crossings[arm], arm === 'E' ? 24.2 : 24.17, 26.67]
  const a = road(low).stop - layout.zebraOffset, b = road(high).stop - layout.zebraOffset
  return scale(value, raw, [-a-layout.zebraWidth/2, -a, -r.halfWidth, ...sides, r.halfWidth, b, b+layout.zebraWidth/2])
}
function walk(row: Observation, edge: string) {
  const { x, y } = row
  const main = { x: -across(y, x > 0 ? 'E' : 'W', 'S', 'N'),
    y: across(x, y > 0 ? 'N' : 'S', 'W', 'E'), yaw: Math.PI - row.angle * Math.PI / 180 }
  if (!/^(foot|:R)_/.test(edge)) return main
  const arm = edge.split('_')[1] as Direction
  const [x0,y0,x1,y1] = slips[arm]
  const dx = x1-x0, dy = y1-y0, width = Math.hypot(dx, dy)
  const fraction = ((x-x0)*dx+(y-y0)*dy)/width ** 2
  const side = ((y-y0)*dx-(x-x0)*dy)/width
  const p = slip(arm, 0)
  const shift = (fraction - 0.5) * layout.slipWidth
  const weight = edge.endsWith('_corner') ? Math.min(1, Math.max(0, (fraction*width+4)/3)) : 1
  main.x += weight * (p.x + shift*Math.sin(p.yaw) + side*Math.cos(p.yaw) - main.x)
  main.y += weight * (p.y - shift*Math.cos(p.yaw) + side*Math.sin(p.yaw) - main.y)
  return main
}

export function project(row: Observation): Placement {
  if (row.body === 'walk') {
    if (!row.edge || !map.walk.includes(row.edge)) throw Error('未知行人边 ' + row.edge)
    return walk(row, row.edge)
  }
  const { lane, lanePosition: pos, arm, exitArm, turn } = row
  if (!lane || !Object.hasOwn(lengths, lane) || typeof pos !== 'number' || !Number.isFinite(pos) ||
    pos < 0 || pos > lengths[lane] + 0.01) throw Error('车道或纵向位置无效 ' + lane)
  if (!arm || !exitArm || !bearings.includes(arm) || !bearings.includes(exitArm) ||
    routes[(bearings.indexOf(exitArm)-bearings.indexOf(arm)+4)%4] !== turn ||
    (turn === 'uturn' && arm !== 'W' && arm !== 'E')) throw Error('进口、转向和出口不匹配')
  if (turn === 'right') {
    const via = ':R_' + arm + '_0_0', half = lengths[via] / 2
    if (lane === 'slip_' + arm + '_in_0') return slip(arm, pos - lengths[lane] - half)
    if (lane === via) return slip(arm, pos - half)
    if (lane === 'slip_' + arm + '_out_0') return slip(arm, pos + half)
  } else {
    if (lane.startsWith(arm + '_in_')) return end(arm, Number(lane.at(-1)), true, lengths[lane] - pos)
    if (lane.startsWith(exitArm + '_out_')) return end(exitArm, Number(lane.at(-1)), false, pos)
    const link = turns[lane]
    if (link && link.entry === arm && link.exit === exitArm) return connector(link, pos)
  }
  throw Error('行驶路径不匹配 ' + lane)
}

// links.csv uses zero-based indices. Opposite directions on one zebra can disagree.
export function decodeLights(state: string) {
  if (typeof state !== 'string' || !/^[rGygY]{25}[rGg]{16}$/.test(state)) throw Error('需要 41 位有效灯态')
  const lights = {} as Lights
  const green = (i: number) => /[gG]/.test(state[i])
  const color = (i: number) => green(i) ? 'green' : /[yY]/.test(state[i]) ? 'amber' : 'red'
  bearings.forEach((d,i) => {
    const motor = [0,5,13,19][i], left = [3,10,16,23][i]
    const crossing = 25 + 2*i
    lights[d] = { left: color(left), straight: color(motor),
      walkIn: green(crossing+8), walkOut: green(crossing+1),
      walkInFromRefuge: green(crossing), walkOutFromRefuge: green(crossing+9) }
  })
  return lights
}

export function decodeFriday(raw: unknown) {
  const replay = raw as Recording
  if (replay?.version !== 1 || replay.network !== network || replay.step !== 0.5)
    throw Error('需要周五 L5 v1 路网与 0.5 秒步长')
  if (!Array.isArray(replay.frames) || replay.frames.length < 2 || replay.frames.length > 120)
    throw Error('仅支持 1 至 60 秒的短回放')
  const start = replay.frames[0].time
  const ids = new Map<string, string>()
  const placements = new WeakMap<Observation, Placement>()
  for (const [i, frame] of replay.frames.entries()) {
    if (frame.time !== start+i*0.5 || !Number.isInteger(start*2) || start < 0 || frame.time >= 4500)
      throw Error('回放时间轴不连续')
    if (!Array.isArray(frame.objects) || frame.objects.length > 500) throw Error('帧内对象数无效')
    const lights = decodeLights(frame.tlsState)
    for (const d of bearings) {
      const old = frame.lights?.[d]
      if (!old || old.left !== lights[d].left || old.straight !== lights[d].straight ||
        old.walkIn !== lights[d].walkIn || old.walkOut !== lights[d].walkOut)
        throw Error(frame.time+' 秒的信号摘要与实放灯态不符')
    }
    frame.lights = lights
    for (const row of frame.objects) {
      if (typeof row.id !== 'string' || !row.id || row.id.length > 128) throw Error('对象 ID 无效')
      const spec = row.body === 'walk' ? row.body : [row.body,row.length,row.width].join('/')
      if (ids.has(row.id) && ids.get(row.id)!==spec) throw Error('车型或尺寸变化 '+row.id)
      ids.set(row.id,spec)
      try { placements.set(row,project(row)) }
      catch (e) { throw Error(frame.time+' 秒，'+row.id+'，'+(e as Error).message) }
    }
  }
  const playback = createSumoPlayback(replay, { network, project: row => placements.get(row)! })
  // SUMO has ~350 m of approach, while this WebGL tile only draws the first 200 m.
  // Keep the original tracks and unique IDs in exports and totals.
  const at = (time: number, selected: number | null = null) => {
    const frame = playback(time, selected)
    const visible = frame.visible.filter(({ pose, size }) =>
      Math.abs(pose.x) + size[0]/2 <= limit(road(pose.x < 0 ? 'N' : 'S')) &&
      Math.abs(pose.y) + size[0]/2 <= limit(road(pose.y < 0 ? 'W' : 'E')))
    return { ...frame, visible }
  }
  const people = [...ids.values()].filter(t => t === 'walk').length
  return { replay, at, start, end: replay.frames.at(-1)!.time, people, vehicles: ids.size-people }
}

export async function readRecording(file: Blob) {
  const limit = 8 * 1024 * 1024
  if (!file.size || file.size > limit) throw Error('请选择不超过 8 MB 的回放文件')
  const magic = new Uint8Array(await file.slice(0,2).arrayBuffer())
  const source = magic[0] === 31 && magic[1] === 139
    ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream()
  const reader = source.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, json = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > limit) { await reader.cancel(); throw Error('解压后超过 8 MB') }
    json += decoder.decode(value,{stream:true})
  }
  return decodeFriday(JSON.parse(json+decoder.decode()))
}
