import { elapsedClock as clock } from '../elapsed.ts'
import { saveFile } from '../download.ts'
import { tripSnapshots } from '../survey/motion.ts'
import { bearings, type Body, type Direction, type Trip, type Turn } from '../survey/types.ts'
import { approaches } from '../scene/lanes.ts'
import { routeFor } from '../scene/routes.ts'

export type Light = 'g' | 'y' | 'r'
export type Span = [number, number, Direction, Light]
export type Side = 'base' | 'plan'
export type Metrics = { wait: number; arms: number[]; passed: number; tail: number[]
  active: number; pending: number; aged: number; long: number }
type Plan = {
  name: string; spans: Span[]; samples: number[][]; metrics: Metrics; target_wait: number
  with_recovery: Metrics; initial: Metrics
  green: number[]; edits: [number, Direction, number, string, string][]; limited: number
}
export interface Decision {
  text: string; seed: number; route_hash: string; start: number; end: number; finish: number
  goal: { label: string; target: string; arms: string; seconds: number; duration: number; mode: string; strength: string }
  base: Plan; plan: Plan; target_saved: number; saved: number; after_saved: number; changed: boolean
  variants: { name: string; reason: string; metrics: Metrics; target_wait: number; eligible: boolean }[]
  choice: number
}
export type Example = { result: Decision; tracks: string }
type Path = [string, Body, number, number, number[]]
type Tracks = { frames: number[][]; trips: Path[]; signal_sha256: string }
interface Recording {
  version: number; seed: number; route_hash: string; start: number; end: number; finish: number
  base: Tracks; plan: Tracks | null
}
export type Simulation = { trips: Trip[]; snapshots: number[][]; lights: Span[]; frames: number[][] }
export type Pair = { base: Simulation; plan: Simulation }
export const dirs: Direction[] = ['W', 'N', 'E', 'S']
export const cases = ['常态', '整体高峰', '低峰', '北进口突增', '西侧高峰', '东西不均',
  '货车增加', '车团到达', '高峰消退', '多向高峰', '集中高峰', '北进口积压']
export const cn = { W: '西', N: '北', E: '东', S: '南' }
export const fmt = (n: number) => n.toLocaleString('zh-CN')
export { clock }
export const signed = (n: number) => (n > 0 ? '+' : '') + fmt(n)
export const tone = (n: number) => n > 0 ? 'gain' : n < 0 ? 'loss' : ''
export const colors = { W: '#189e86', N: '#397fda', E: '#976ccc', S: '#d88544', y: '#f2c34b', r: '#c1c9d0' }
export const label = (span: Span) => span[3] === 'r' ? '全红' : cn[span[2]] + '进口' + (span[3] === 'y' ? '黄灯' : '绿灯')
export const ink = (span: Span) => colors[span[3] === 'g' ? span[2] : span[3]]
export function phaseAt(lights: Span[], time: number) {
  // Intervals are half-open. At the recording end keep the last displayed state.
  return lights.find(s => time < s[1]) || lights[lights.length - 1]
}

const descriptions: Record<string, string> = {
  base:'沿用原配时', early:'提前结束其他方向绿灯', both:'提前切相并延长目标绿灯', hold:'延长目标绿灯',
  set:'按指定秒数放行', add:'增加绿灯时长', cut:'缩短绿灯时长', fixed:'参考固定配时',
  demand:'响应近端来车', clear:'空闲时提前切相', ppo:'窗口内只用 PPO',
}
export function describe(name: string) {
  if (name in descriptions) return descriptions[name]
  const [,t,ab] = name.split('_')
  if (!ab) return name
  return clock(Number(t)) + ' 从' + cn[ab[0] as Direction] + '进口调 5 秒给' + cn[ab[1] as Direction] + '进口'
}

// V5 yield network: count the distinct fromLane values of inbound dir="s"
// connections in v5/yield/intersection.net.xml. The two outer lanes are
// dedicated to turns. Do not spread one simulated queue across extra lanes.
const through = { W: 4, N: 2, E: 3, S: 2 }
export function displayLane(dir: Direction, turn: Turn, index: number) {
  const road = approaches[bearings.indexOf(dir)]
  // SUMO counts from the right edge, the survey from the median. A vehicle
  // sampled only after crossing can have an exit lane instead of its entry lane.
  const thru = Math.max(1, Math.min(index, through[dir]))
  if (turn === '左转') return Math.floor((road.left - 1) / 2)
  if (turn === '右转') return road.lanes.length - 1 // routeFor uses the separate slip curve
  return road.left + Math.round((through[dir] - thru) * (road.straight - 1) / (through[dir] - 1))
}
const turns: Turn[] = ['左转','直行','右转']
function project([id, body, index, start, samples]: Path): Trip | null {
  if (samples.length < 2) return null
  const dir = id[0] as Direction
  const turn = turns[Number(id[1]) - 1]
  const lane = displayLane(dir, turn, index)
  const path = routeFor(dir, lane, turn)
  const span = turn === '右转' ? 12 : path.finish - 200 - path.stop
  const points: number[] = []
  let cross = start + samples.length
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    const d = v < 0 ? v / 100 : v <= 10000 ? v * span / 10000 : span + (v-10000)/100
    if (v >= 0 && cross === start + samples.length) cross = start + i
    points.push(start+i, d)
  }
  const end = start + samples.length - 1
  const paint = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0)
  return { id, body, dir, turn, lane, start, end, cross, paint, points,
    target: cross, duration: end-start, simTravel: cross-start }
}
const equal = (a:number[], b:number[]) => a.length === b.length && a.every((n,i) => n === b[i])
function sameMetrics(a: Metrics, b: Metrics) {
  return equal(a.arms, b.arms) && equal(a.tail, b.tail) &&
    (['wait','passed','active','pending','aged','long'] as const).every(k => a[k] === b[k])
}

async function verify(record: Tracks, row: Plan, r: Decision) {
  // Same compact JSON as nl_tracks.signal_sha256 (integer times, ASCII codes).
  const bytes = new TextEncoder().encode(JSON.stringify(row.spans))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  if (hex !== record.signal_sha256) throw Error('信号配时与车辆轨迹不匹配。')
  const frames = record.frames
  if (frames.length !== r.finish-r.start+1 || row.samples.length !== (r.finish-r.start)/5+1 ||
      row.samples.some(([t,...sample],i) => t !== r.start+5*i || !equal(sample,frames[i*5])))
    throw Error('逐步采样与车辆轨迹不匹配。')
  const waits = [0,0,0,0]
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    if (i) for (let j = 0; j < 4; j++) waits[j] += f[j]
    if (f.length !== 6 || f[4] !== waits.reduce((a,b) => a+b) || (!i && f[5] !== 0))
      throw Error('逐秒等待与排队不匹配。')
    for (const k of ['metrics','with_recovery'] as const) {
      if (i+r.start !== (k === 'metrics' ? r.end : r.finish)) continue
      const m = row[k]
      if (!equal(m.arms,waits) || !equal(f,[...m.tail,m.wait,m.passed]))
        throw Error('汇总指标与逐秒轨迹不匹配。')
    }
  }
  const target = dirs.reduce((sum,d,i) => sum + (!r.goal.arms || r.goal.arms.includes(d) ? row.metrics.arms[i] : 0), 0)
  const green = [0,0,0,0]
  for (const [a,b,arm,lamp] of row.spans)
    if (lamp === 'g') green[dirs.indexOf(arm)] += Math.max(0,Math.min(b,r.end)-a)
  if (row.target_wait !== target || !equal(row.green,green))
    throw Error('目标等待或绿灯统计与轨迹不匹配。')
}

function scene(record: Tracks, row: Plan, r: Decision): Simulation {
  const trips = record.trips.map(project).filter((t): t is Trip => !!t)
  const snapshots = tripSnapshots(trips, r.finish)
  return { trips, snapshots, frames: record.frames, lights: row.spans }
}

export async function verifiedRecording({result:r, tracks}: Example): Promise<Recording> {
  const raw = Uint8Array.from(atob(tracks), c => c.charCodeAt(0))
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))
  const data: Recording = await new Response(stream).json()
  if (data.version !== 1 || data.route_hash !== r.route_hash || data.seed !== r.seed ||
     data.start !== r.start || data.end !== r.end || data.finish !== r.finish ||
     ![r.start,r.end,r.finish].every(t => Number.isInteger(t) && t%5 === 0) ||
     !(0 <= r.start && r.start < r.end && r.end <= r.finish && r.finish <= 1650))
    throw Error('车流或仿真时段与结果不匹配。')
  // Sharing positions never bypasses validation of the command's own result.
  await Promise.all([verify(data.base,r.base,r), verify(data.plan ?? data.base,r.plan,r)])
  if (!data.plan && !(['initial','metrics','with_recovery'] as const).every(k => sameMetrics(r.base[k],r.plan[k])))
    throw Error('复用轨迹与指令方案汇总不匹配。')
  if (r.saved !== r.base.metrics.wait-r.plan.metrics.wait ||
      r.target_saved !== r.base.target_wait-r.plan.target_wait ||
      r.after_saved !== r.base.with_recovery.wait-r.plan.with_recovery.wait)
    throw Error('方案差值与轨迹不匹配。')
  return data
}

export async function decode(example: Example): Promise<Pair> {
  const {result:r} = example
  const data = await verifiedRecording(example)
  const base = scene(data.base, r.base, r)
  return { base, plan: data.plan ? scene(data.plan, r.plan, r) : base }
}

export function exportFile(r: Decision, type: 'json' | 'csv') {
  const rows = ['方案,起始秒_预热后,结束秒_预热后,时长秒,相位进口,灯色,时段']
  if (type === 'csv') for (const key of ['base', 'plan'] as const) {
    for (const [a,b,arm,light] of r[key].spans) {
      const cut = a < r.end && r.end < b ? [a,r.end,b] : [a,b]
      for (let i = 1; i < cut.length; i++) {
        const from = cut[i-1], to = cut[i]
        rows.push([key === 'base' ? '原方案' : '指令方案', from,to,to-from,cn[arm],
          {g:'绿',y:'黄',r:'全红'}[light],from >= r.end ? '恢复段':'指令段'].join(','))
      }
    }
  }
  const blob = type === 'json' ? new Blob([JSON.stringify(r,null,2)], {type:'application/json'})
    : new Blob(['\uFEFF'+rows.join('\r\n')], {type:'text/csv;charset=utf-8'})
  saveFile('三维配时_'+r.seed+'_'+r.goal.mode+'.'+type, blob)
}
