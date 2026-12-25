import type { Lane, Network, Pt } from '../network'

const ASPHALT = '#5b5b61'
const SIDEWALK = '#d9cdb8'
const CURB = '#c9c7c0'
const BEIGE = '#e2d3a8'
const MARK = '#f4f1e8'
const YELLOW = '#e7c24a'
const DASH_W = 0.13
const EDGE_W = 0.15
const END_SOLID = 12

type Tag = 'straight' | 'left' | 'right' | 'uturn'

const len = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1])
const normalize = (v: Pt): Pt => {
  const l = Math.hypot(v[0], v[1])
  return l > 1e-9 ? [v[0] / l, v[1] / l] : [1, 0]
}
const isDrive = (l: Lane) => l.kind === 'normal' && !l.walk && l.points.length >= 2

function polyLength(pts: Pt[]) {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += len(pts[i - 1], pts[i])
  return s
}

function tracePath(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
}

/** 折线按真实法线偏移 d 米，返回 [左, 右]（左 = 行进方向左侧） */
function offsetSides(pts: Pt[], d: number): [Pt[], Pt[]] {
  const n = pts.length
  const tang: Pt[] = []
  for (let i = 0; i < n - 1; i++) tang.push(normalize([pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]))
  const left: Pt[] = []
  const right: Pt[] = []
  for (let i = 0; i < n; i++) {
    const t0 = tang[Math.max(0, i - 1)]
    const t1 = tang[Math.min(n - 2, i)]
    let nx = -(t0[1] + t1[1])
    let ny = t0[0] + t1[0]
    const l = Math.hypot(nx, ny)
    if (l < 1e-9) {
      nx = -t0[1]
      ny = t0[0]
    } else {
      nx /= l
      ny /= l
    }
    left.push([pts[i][0] + nx * d, pts[i][1] + ny * d])
    right.push([pts[i][0] - nx * d, pts[i][1] - ny * d])
  }
  return [left, right]
}

/** 沿折线在 s 米处的点与单位切向 */
function sampleAt(pts: Pt[], s: number): { p: Pt; t: Pt } {
  const total = polyLength(pts)
  if (total <= 1e-9) return { p: pts[0], t: [1, 0] }
  const target = Math.min(Math.max(0, s), total)
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const seg = len(pts[i - 1], pts[i])
    if (acc + seg >= target || i === pts.length - 1) {
      const k = seg > 1e-9 ? (target - acc) / seg : 0
      return {
        p: [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k],
        t: normalize([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]),
      }
    }
    acc += seg
  }
  return { p: pts[0], t: [1, 0] }
}

/** 截取折线的 [a, b] 米区间（含两端插值点） */
function subPath(pts: Pt[], a: number, b: number): Pt[] {
  const total = polyLength(pts)
  const A = Math.max(0, Math.min(a, total))
  const B = Math.max(A, Math.min(b, total))
  if (B - A <= 1e-6 || pts.length < 2) return []
  const out: Pt[] = []
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const seg = len(pts[i - 1], pts[i])
    const s0 = acc
    const s1 = acc + seg
    if (s1 > A && s0 < B && seg > 1e-9) {
      const k0 = Math.max(0, (A - s0) / seg)
      const k1 = Math.min(1, (B - s0) / seg)
      const p0: Pt = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k0, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k0]
      const p1: Pt = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k1, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k1]
      if (out.length === 0) out.push(p0)
      out.push(p1)
    }
    acc = s1
  }
  return out
}

function tagOf(t: string): Tag {
  const s = t.toLowerCase()
  if (s.includes('left') || s === 'l' || s === 'tl') return 'left'
  if (s.includes('right') || s === 'r' || s === 'tr') return 'right'
  if (s.includes('turn') || s === 't' || s === 'u') return 'uturn'
  return 'straight'
}

export function paint(ctx: CanvasRenderingContext2D, net: Network) {
  ctx.save()

  const normalLanes = net.lanes.filter(isDrive)
  const internalLanes = net.lanes.filter(l => l.kind === 'internal' && !l.walk && l.points.length >= 2)
  const crossingLanes = net.lanes.filter(l => l.kind === 'crossing')
  const walkingLanes = net.lanes.filter(l => l.walk && l.kind !== 'walkingarea' && l.kind !== 'crossing')
  const walkAreas = net.lanes.filter(l => l.kind === 'walkingarea' && l.points.length >= 3)
  const junctionShapes = net.junctions.filter(j => j.type !== 'dead_end' && j.shape.length >= 3)

  // ---------- 1. 人行道（所有 normal 机动车道折线加宽 5m） ----------
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = SIDEWALK
  for (const l of normalLanes) {
    ctx.lineWidth = l.width + 5
    tracePath(ctx, l.points)
    ctx.stroke()
  }
  // 路缘（宽度 +0.8m）
  ctx.strokeStyle = CURB
  for (const l of normalLanes) {
    ctx.lineWidth = l.width + 0.8
    tracePath(ctx, l.points)
    ctx.stroke()
  }

  // ---------- 2. 路口有效 shape 原样分层填充 ----------
  for (const j of junctionShapes) {
    tracePath(ctx, j.shape)
    ctx.closePath()
    ctx.fillStyle = SIDEWALK
    ctx.fill()
  }
  for (const j of junctionShapes) {
    tracePath(ctx, j.shape)
    ctx.closePath()
    ctx.fillStyle = ASPHALT
    ctx.fill()
  }

  // ---------- 3. 内部车道：圆端按实际宽度打底补缝 ----------
  ctx.strokeStyle = ASPHALT
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const l of internalLanes) {
    ctx.lineWidth = Math.max(0.5, l.width)
    tracePath(ctx, l.points)
    ctx.stroke()
  }

  // ---------- 4. 机动车道沥青（宽度略重叠） ----------
  ctx.strokeStyle = ASPHALT
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  for (const l of normalLanes) {
    ctx.lineWidth = l.width * 1.02
    tracePath(ctx, l.points)
    ctx.stroke()
  }

  // ---------- 5. 行人道米色 ----------
  ctx.fillStyle = BEIGE
  ctx.strokeStyle = BEIGE
  ctx.lineCap = 'round'
  for (const l of walkingLanes) {
    if (l.points.length < 2) continue
    ctx.lineWidth = Math.max(1, l.width || 2.5)
    tracePath(ctx, l.points)
    ctx.stroke()
  }
  for (const l of walkAreas) {
    tracePath(ctx, l.points)
    ctx.closePath()
    ctx.fill()
  }

  // ---------- 6. crossing 斑马纹（沿中心折线的白色条带） ----------
  ctx.strokeStyle = MARK
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  ctx.setLineDash([0.42, 0.48])
  for (const l of crossingLanes) {
    if (l.points.length < 2) continue
    ctx.lineWidth = Math.max(1, l.width || 3)
    tracePath(ctx, l.points)
    ctx.stroke()
  }
  ctx.setLineDash([])

  // ---------- 7. 标线：按 edge 分组，按 lane.index 从小到大（最右到最左） ----------
  const line = (pts: Pt[], width: number, dashed: boolean, color: string) => {
    if (pts.length < 2) return
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.lineCap = 'butt'
    ctx.setLineDash(dashed ? [3, 3] : [])
    tracePath(ctx, pts)
    ctx.stroke()
    ctx.setLineDash([])
  }

  const byEdge = new Map<string, Lane[]>()
  for (const l of normalLanes) {
    const arr = byEdge.get(l.edge) ?? []
    arr.push(l)
    byEdge.set(l.edge, arr)
  }
  const directions = new Set(normalLanes.map(l => JSON.stringify([l.fromNode, l.toNode])))

  for (const [, lanes] of byEdge) {
    const ordered = lanes.slice().sort((a, b) => a.index - b.index)
    const first = ordered[0]
    const hasOpp = !!first.fromNode && !!first.toNode && directions.has(JSON.stringify([first.toNode, first.fromNode]))
    for (const l of ordered) {
      const [left, right] = offsetSides(l.points, l.width / 2)
      const isRightmost = l === ordered[0]
      const isLeftmost = l === ordered[ordered.length - 1]
      if (isRightmost) line(right, EDGE_W, false, MARK)
      if (!isLeftmost) {
        const total = polyLength(left)
        const pre = subPath(left, 0, Math.max(0, total - END_SOLID))
        const end = subPath(left, Math.max(0, total - END_SOLID), total)
        if (pre.length >= 2) line(pre, DASH_W, true, MARK)
        if (end.length >= 2) line(end, DASH_W, false, MARK)
      } else {
        line(left, EDGE_W, false, hasOpp ? YELLOW : MARK)
      }
    }
  }

  // ---------- 8. 停车线与导向箭头 ----------
  for (const l of normalLanes) {
    if (!l.toNode) continue
    const junc = net.junctions.find(j => j.id === l.toNode)
    if (!junc || junc.type === 'dead_end') continue
    const pts = l.points
    const total = polyLength(pts)
    const { t } = sampleAt(pts, total)
    const n: Pt = [-t[1], t[0]]
    const hw = l.width / 2
    const stop = sampleAt(pts, Math.max(0, total - 0.3))
    ctx.strokeStyle = MARK
    ctx.lineWidth = 0.3
    ctx.lineCap = 'butt'
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.moveTo(stop.p[0] + n[0] * hw, stop.p[1] + n[1] * hw)
    ctx.lineTo(stop.p[0] - n[0] * hw, stop.p[1] - n[1] * hw)
    ctx.stroke()

    const turns = l.turns ?? []
    if (turns.length === 0) continue
    const tags = turns.map(tagOf)
    const a = sampleAt(pts, Math.max(0, total - 10))
    drawArrows(ctx, a.p, a.t, tags, l.width)
  }

  ctx.restore()
}

function drawArrows(ctx: CanvasRenderingContext2D, p: Pt, t: Pt, tags: Tag[], width: number) {
  ctx.save()
  ctx.translate(p[0], p[1])
  ctx.rotate(Math.atan2(t[1], t[0]))
  ctx.fillStyle = MARK
  ctx.strokeStyle = MARK
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  const hasS = tags.includes('straight')
  const hasL = tags.includes('left')
  const hasR = tags.includes('right')
  const hasU = tags.includes('uturn')
  const sw = Math.min(0.2, Math.max(0.1, width * 0.09))
  const shaftLen = hasS ? 5.0 : 3.6
  const head = 0.65

  const headAt = (x: number, y: number, dx: number, dy: number) => {
    const L = Math.hypot(dx, dy) || 1
    const ux = dx / L, uy = dy / L
    const px = -uy, py = ux
    const hw = head * 0.55
    ctx.beginPath()
    ctx.moveTo(x + ux * head, y + uy * head)
    ctx.lineTo(x + px * hw, y + py * hw)
    ctx.lineTo(x - px * hw, y - py * hw)
    ctx.closePath()
    ctx.fill()
  }
  const shaft = (x0: number, y0: number, x1: number, y1: number) => {
    ctx.lineWidth = sw
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
  }

  shaft(-2, 0, 0, 0)
  if (hasS) {
    shaft(0, 0, 1.4, 0)
    headAt(1.4, 0, 1, 0)
  }
  if (hasL) {
    shaft(0, 0, 0, 0.65)
    headAt(0, 0.65, 0, 1)
  }
  if (hasR) {
    shaft(0, 0, 0, -0.65)
    headAt(0, -0.65, 0, -1)
  }
  if (hasU) {
    const r = Math.min(0.6, width * 0.2, 0.65)
    ctx.lineWidth = sw
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0, -r)
    ctx.arc(-r, -r, r, 0, Math.PI, false)
    ctx.lineTo(-2 * r, 0)
    ctx.stroke()
    headAt(-2 * r, 0, 0, -1)
  }
  ctx.restore()
}
