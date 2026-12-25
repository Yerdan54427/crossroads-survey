// SUMO coordinates are kept in metres, east/north. Only the display origin is subtracted.
export type Pt = [number, number]
export type Lane = {
  id: string
  edge: string
  kind: string
  walk: boolean
  implicitWidth: boolean
  width: number
  points: Pt[]
  index: number
  fromNode?: string
  toNode?: string
  turns?: string[]
}
export type Junction = { id: string; center: Pt; shape: Pt[]; type: string }
export type Link = {
  tl: string
  index: number
  from: Lane
  to: Lane
  dir: string
  path: Pt[]
  via: string[]
  approx: boolean
}
export type Network = {
  origin: Pt
  lanes: Lane[]
  junctions: Junction[]
  links: Link[]
  controllers: string[]
  widthDefaults: number
  span: number
  issues: string[]
}
const attr = (e: Element, k: string) => e.getAttribute(k) ?? ''
const number = (s: string) => {
  if (!s.trim() || !Number.isFinite(+s) || Math.abs(+s) > 1e10) throw Error('坐标或索引无效')
  return +s
}
const unique = <T>(a: T[]) => [...new Set(a)]
export const turns: Record<string, string> = {
  r: '右转',
  l: '左转',
  s: '直行',
  t: '掉头',
  T: '掉头',
  L: '偏左',
  R: '偏右',
}
export const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])
export const clean = (p: Pt[]) => p.filter((v, i) => !i || dist(v, p[i - 1]) > 1e-6)
export function readNet(text: string): Network {
  if (/<!DOCTYPE/i.test(text)) throw Error('请使用不含 DTD 的 SUMO 路网')
  const root = new DOMParser().parseFromString(text, 'application/xml').documentElement
  if (root.nodeName !== 'net' || root.querySelector('parsererror'))
    throw Error('请选择有效的 SUMO .net.xml 路网文件')
  const all = (tag: string) => Array.from(root.getElementsByTagName(tag))
  const issues: string[] = []
  const js = all('junction').filter((j) => attr(j, 'type') !== 'internal')
  const major = js.filter((j) => !['dead_end', 'unregulated'].includes(attr(j, 'type')) && attr(j, 'shape'))
  const keys = major.filter((j) => attr(j, 'type').startsWith('traffic_light'))
  const anchors = keys.length ? keys : major.length ? major : js
  if (!anchors.length) throw Error('路网缺少节点')
  function middle(axis: string) {
    let min = Infinity,
      max = -Infinity
    for (const j of anchors) {
      const v = number(attr(j, axis))
      min = Math.min(v, min)
      max = Math.max(v, max)
    }
    return (min + max) / 2
  }
  const origin: Pt = [middle('x'), middle('y')]
  const point = (x: string, y: string): Pt => [number(x) - origin[0], number(y) - origin[1]]
  function shape(e: Element): Pt[] {
    const raw = attr(e, 'shape').trim()
    return raw
      ? clean(
          raw.split(/\s+/).map((p) => {
            const [x, y] = p.split(',')
            return point(x, y)
          }),
        )
      : []
  }
  const junctions = js.map((j) => ({
    id: attr(j, 'id'),
    center: point(attr(j, 'x'), attr(j, 'y')),
    type: attr(j, 'type'),
    shape: shape(j),
  }))
  const laneMap = new Map<string, Lane>(),
    edgeMap = new Map<string, Map<number, Lane>>()
  let span = 1,
    widthDefaults = 0,
    total = 0,
    vertices = 0
  for (const e of all('edge')) {
    const edge = attr(e, 'id'),
      kind = attr(e, 'function') || 'normal',
      rows = new Map<number, Lane>()
    if (!edge || edgeMap.has(edge)) throw Error('道路 ID 缺失或重复')
    edgeMap.set(edge, rows)
    for (const l of e.getElementsByTagName('lane')) {
      const id = attr(l, 'id'),
        index = number(attr(l, 'index')),
        points = shape(l)
      if (!id || laneMap.has(id) || rows.has(index)) throw Error('车道 ID 或编号重复 ' + id)
      if (points.length < 2) {
        issues.push('缺少几何 ' + id)
        continue
      }
      const explicit = attr(l, 'width') || attr(e, 'width')
      if (!explicit) widthDefaults++
      vertices += points.length
      for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i])
      if (vertices > 150000 || total > 350000) throw Error('超出小型路网预览范围，请先裁剪路网')
      const width = explicit ? number(explicit) : 3.2
      if (width <= 0) throw Error('车道宽度无效 ' + id)
      const lane: Lane = {
        id,
        index,
        edge,
        points,
        kind,
        width,
        implicitWidth: !explicit,
        walk: attr(l, 'allow') === 'pedestrian' || ['walkingarea', 'crossing'].includes(kind),
      }
      if (kind === 'normal') {
        const fromNode = attr(e, 'from'),
          toNode = attr(e, 'to')
        if (fromNode) lane.fromNode = fromNode
        if (toNode) lane.toNode = toNode
      }
      for (const [x, y] of points) span = Math.max(span, 2 * Math.abs(x), 2 * Math.abs(y))
      laneMap.set(id, lane)
      rows.set(index, lane)
    }
  }
  if (span > 100000) throw Error('路网跨度超过静态预览范围')
  if (!laneMap.size) throw Error('未找到可绘制的车道')
  const rows = all('connection').map((e) => ({
    from: edgeMap.get(attr(e, 'from'))?.get(number(attr(e, 'fromLane'))),
    to: edgeMap.get(attr(e, 'to'))?.get(number(attr(e, 'toLane'))),
    via: attr(e, 'via'),
    tl: attr(e, 'tl'),
    dir: attr(e, 'dir'),
    index: attr(e, 'linkIndex'),
  }))
  for (const r of rows) {
    if (!r.from || !r.dir) continue
    const list = (r.from.turns ??= [])
    if (!list.includes(r.dir)) list.push(r.dir)
  }
  const next = new Map<Lane, typeof rows>()
  for (const r of rows)
    if (r.from) {
      const group = next.get(r.from) ?? []
      group.push(r)
      next.set(r.from, group)
    }
  const links: Link[] = []
  for (const r of rows) {
    if (!r.tl) continue
    const { from, to } = r
    if (!from || !to || !/^\d+$/.test(r.index)) {
      issues.push('缺失信号连接 ' + r.tl + ' / ' + r.index)
      continue
    }
    // Follow all continuation lanes (e.g. a left turn split by a waiting point).
    let via = r.via,
      approx = false
    const ids: string[] = [],
      path: Pt[] = []
    const append = (pts: Pt[]) => {
      for (const p of pts) path.push(p)
    }
    while (via) {
      const lane = laneMap.get(via)
      if (!lane || ids.includes(via)) {
        approx = true
        break
      }
      ids.push(via)
      append(lane.points)
      const tail = next.get(lane)?.find((link) => link.to === to)
      via = tail?.via ?? ''
    }
    if (from.kind === 'crossing') append(from.points.slice().reverse())
    else if (to.kind === 'crossing') append(to.points)
    else {
      path.unshift(from.points.at(-1)!)
      path.push(to.points[0])
      if (!ids.length) approx = true
    }
    const trace = clean(path)
    if (trace.length < 2) {
      issues.push('连接没有长度 ' + r.tl + ' / ' + r.index)
      continue
    }
    links.push({
      tl: r.tl,
      index: +r.index,
      from,
      to,
      dir: from.walk || to.walk ? 'p' : r.dir,
      path: trace,
      via: ids,
      approx,
    })
  }
  links.sort((a, b) => a.tl.localeCompare(b.tl) || a.index - b.index)
  return {
    origin,
    junctions,
    lanes: [...laneMap.values()],
    links,
    span,
    widthDefaults,
    issues,
    controllers: unique(links.map((x) => x.tl)),
  }
}
