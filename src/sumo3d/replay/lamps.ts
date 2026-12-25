import * as T from 'three'
import type {Network} from '../network'

type Link = Network['links'][number]
const COLORS: Record<string, number> = {r: 0xff2b2b, R: 0xff2b2b, g: 0x22e06e, G: 0x22e06e, y: 0xffd21f, Y: 0xffd21f, u: 0xff8c1a, s: 0x0b6b34}
const OFF = 0x1b1d20

export function createLights(scene: T.Scene, net: Network): (states: Map<string, string>) => void {
  const bulbs: {tl: string; index: number; mat: T.MeshBasicMaterial}[] = []
  const groups = new Map<string, Link[]>()
  for (const l of (net?.links ?? []) as Link[]) {
    if (!l || !l.tl || !(l.index >= 0)) continue
    const g = groups.get(l.from.edge) ?? []
    g.push(l)
    groups.set(l.from.edge, g)
  }
  const mat = (c: number) => new T.MeshStandardMaterial({color: c, roughness: 0.75, metalness: 0.25})
  const boxMat = mat(0x2e3136)
  const poleMat = mat(0x55595f)
  const mkBulb = (tl: string, index: number, r: number) => {
    const m = new T.MeshBasicMaterial({color: OFF})
    const s = new T.Mesh(new T.SphereGeometry(r, 10, 8), m)
    s.name = tl + ':' + index
    bulbs.push({tl, index, mat: m})
    return s
  }
  const lanes = (net?.lanes ?? []) as {edge: string; id?: string; index: number; points?: [number, number][]; path?: [number, number][]}[]
  for (const [edge, g] of groups) {
    const byId = new Map<string, Link[]>()
    for (const l of g) byId.set(l.from.id, [...(byId.get(l.from.id) ?? []), l])
    // world-plane right vector R of each lane from its last two points
    const info = new Map<string, {end: T.Vector3; D: T.Vector3; R: T.Vector3}>()
    for (const l of g) {
      const p = l.from.points, n = p.length
      const a = n >= 2 ? p[n - 2] : (p[0] ?? [0, 0]), b = n >= 2 ? p[n - 1] : a
      const D = new T.Vector3(b[0] - a[0], 0, -(b[1] - a[1]))
      if (D.lengthSq() < 1e-9) D.set(1, 0, 0)
      D.normalize()
      info.set(l.from.id, {end: new T.Vector3(b[0], 0, -b[1]).addScaledVector(D, -0.7), D, R: new T.Vector3(-D.z, 0, D.x)})
    }
    const heads: T.Vector3[] = []
    for (const [id, ls] of byId) {
      const {end, D, R} = info.get(id)!
      const sorted = [...ls].sort((x, y) => 'lsr'.indexOf(x.dir) - 'lsr'.indexOf(y.dir)) // lsr order left→right
      const left = sorted[0]
      const heads0 = sorted.map((_, k) => end.clone().addScaledVector(R, (k - (sorted.length - 1) / 2) * 0.9))
      if (left.from.walk || left.dir === 'p') {
        // low pedestrian post at the side of the path start, base on ground
        for (const l of sorted) {
          const p0 = l.path?.[0] ?? l.from.points[0] ?? [0, 0]
          const base = new T.Vector3(p0[0], 0, -p0[1]).addScaledVector(R, 0.6)
          const post = new T.Mesh(new T.CylinderGeometry(0.04, 0.05, 1.3, 6), poleMat)
          post.position.set(base.x, 0.65, base.z)
          scene.add(post)
          const head = new T.Vector3(base.x, 1.2, base.z)
          const box = new T.Mesh(new T.BoxGeometry(0.4, 0.5, 0.22), boxMat)
          box.position.copy(head); box.rotation.y = Math.atan2(D.x, D.z)
          scene.add(box)
          const s = mkBulb(l.tl, l.index, 0.14)
          s.position.copy(head).addScaledVector(D, -0.12)
          scene.add(s)
        }
        continue
      }
      sorted.forEach((l, k) => {
        const h = heads0[k].clone().setY(5.6)
        const box = new T.Mesh(new T.BoxGeometry(0.84, 1.12, 0.35), boxMat)
        box.position.copy(h); box.rotation.y = Math.atan2(D.x, D.z)
        scene.add(box)
        const s = mkBulb(l.tl, l.index, 0.34)
        s.position.copy(h).setY(5.8).addScaledVector(D, -0.25)
        scene.add(s)
        heads.push(h)
      })
    }
    if (!heads.length) continue
    // pole at the right edge (0.35 m outside) of the rightmost lane: smallest net.lanes index on this edge
    const lane = lanes.filter((l) => l.edge === edge).sort((a, b) => a.index - b.index)[0]
    if (!lane) continue
    const lp = lane.points ?? lane.path ?? g[0].from.points, n = lp.length
    const a = n >= 2 ? lp[n - 2] : (lp[0] ?? [0, 0]), b = n >= 2 ? lp[n - 1] : a
    const d = new T.Vector3(b[0] - a[0], 0, -(b[1] - a[1]))
    if (d.lengthSq() < 1e-9) d.set(1, 0, 0)
    d.normalize()
    const r = new T.Vector3(-d.z, 0, d.x)
    const w = (lane.id !== undefined ? g.find((l) => l.from.id === lane.id)?.from.width : undefined) ?? g[0].from.width
    const base = new T.Vector3(b[0], 0, -b[1]).addScaledVector(d, -0.7).addScaledVector(r, w / 2 + 0.35)
    const pole = new T.Mesh(new T.CylinderGeometry(0.08, 0.1, 6.12, 6), poleMat)
    pole.position.set(base.x, 3.06, base.z)
    scene.add(pole)
    const p0 = base.clone().setY(6.12)
    let far = heads[0]
    for (const h of heads) if (h.distanceToSquared(base) > far.distanceToSquared(base)) far = h
    const tip = far.clone().setY(6.12), armLen = tip.distanceTo(p0)
    const arm = new T.Mesh(new T.CylinderGeometry(0.06, 0.06, armLen, 6), poleMat)
    arm.position.copy(p0).lerp(tip, 0.5)
    arm.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), tip.sub(p0).normalize())
    scene.add(arm)
  }
  const apply = (states: Map<string, string>) => {
    for (const b of bulbs) {
      const ch = states?.get(b.tl)?.[b.index]
      b.mat.color.setHex(ch !== undefined && ch in COLORS ? COLORS[ch] : OFF)
    }
  }
  apply(new Map())
  return apply
}
