import * as THREE from 'three';
import type { Network, Pt } from '../network';
import { vehicle } from '../../scene/vehicles';

type Kind = 'car' | 'van' | 'bus' | 'dump';
type Spec = { kind: Kind; len: number; bodyOnly: boolean; color: string };

/** 与 vehicle(color, type, bodyOnly) 的长度约定一致：car 4 / van 5 / bus 8 / dump 8 m */
const LEN: Record<Kind, number> = { car: 4, van: 5, bus: 8, dump: 8 };
const MAX = 120;
const Y = 0.02; // 贴地防 z-fight；车头局部 +X
const CAR_COLORS = ['#e5e7eb', '#f2f3f5', '#ffffff', '#c9ccd1', '#9ca3af', '#b8bdc4'];

/** 同型同色原型：每次 addCars 开始时清空，避免引用上一场景已销毁资源 */
const PROTOTYPES = new Map<string, THREE.Mesh>();

function protoFor(spec: Spec): THREE.Mesh {
  const key = `${spec.kind}|${spec.color}`;
  let proto = PROTOTYPES.get(key);
  if (!proto) {
    proto = vehicle(spec.color, spec.kind, false);
    proto.name = `dioramaCar:${key}`;
    const mats = Array.isArray(proto.material) ? proto.material : [proto.material];
    for (const m of mats) {
      (m as THREE.Material).clippingPlanes = null;
      m.needsUpdate = true;
    }
    PROTOTYPES.set(key, proto);
  }
  const c = proto.clone(true);
  c.castShadow = true;
  c.receiveShadow = false;
  mod5(c);
  return c;
}

/** 确保克隆体及其子网格都开启投影阴影（不改共享材质/几何） */
function mod5(o: THREE.Object3D): void {
  o.traverse((ch) => {
    const m = ch as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = false;
    }
  });
}

/** 确定性伪随机：整数哈希，不依赖 Math.random 或调用顺序 */
function rand(i: number, salt: number): number {
  let x = (Math.imul(i + 0x9e37, 0x85ebca6b) ^ Math.imul(salt + 0x632be5, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39) >>> 0;
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

/** 直接使用 lane.points（仅去重相邻重合点），不翻转、不按符号判断方向 */
function clean(points: Pt[]): Pt[] | null {
  const out: Pt[] = [];
  for (const p of points) {
    const a = out[out.length - 1];
    if (a && Math.hypot(p[0] - a[0], p[1] - a[1]) <= 1e-4) continue;
    out.push(p);
  }
  return out.length >= 2 ? out : null;
}

type Pose = { x: number; y: number; dx: number; dy: number };

/** 沿折线弧长采样位置与单位航向 */
function sample(pts: Pt[], s: number): Pose {
  let d = s;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const sx = b[0] - a[0], sy = b[1] - a[1];
    const l = Math.hypot(sx, sy);
    if (d <= l || i === pts.length - 1) {
      const t = Math.max(0, Math.min(1, d / l));
      return { x: a[0] + sx * t, y: a[1] + sy * t, dx: sx / l, dy: sy / l };
    }
    d -= l;
  }
  const a = pts[0], b = pts[pts.length - 1];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return { x: a[0], y: a[1], dx: (b[0] - a[0]) / l, dy: (b[1] - a[1]) / l };
}

type Slot = { laneId: string; pts: Pt[]; s: number; len: number; spec: Spec; prio: number; seed: number };

function pickSpec(i: number): Spec {
  const r = rand(i, 11), r2 = rand(i, 23);
  if (r < 0.19) return { kind: 'van', len: LEN.van, bodyOnly: false, color: r2 < 0.5 ? '#2f6fd6' : r2 < 0.8 ? '#e8862e' : '#e5e7eb' };
  if (r < 0.31) return { kind: 'dump', len: LEN.dump, bodyOnly: false, color: r2 < 0.45 ? '#e8862e' : r2 < 0.75 ? '#2f6fd6' : '#d4d6da' };
  return { kind: 'car', len: LEN.car, bodyOnly: false, color: CAR_COLORS[Math.floor(r2 * CAR_COLORS.length) % CAR_COLORS.length] };
}

export function addCars(net: Network, group: THREE.Group): void {
  if (!net || !group || !Array.isArray(net.lanes)) return;
  PROTOTYPES.clear();

  let existing = 0;
  for (const c of group.children) if (c.userData && c.userData.dioramaCar) existing++;
  if (existing >= MAX) return;

  // 入向判定：toNode 属于非 dead_end 路口节点
  const junctionIds = new Set<string>();
  for (const j of net.junctions || []) if (j.type !== 'dead_end') junctionIds.add(j.id);

  const slots: Slot[] = [];
  net.lanes.forEach((lane, li) => {
    // 仅普通非行人车道；implicitWidth（默认宽度由上游 width 提供）照常处理
    if (!lane || lane.walk || lane.kind !== 'normal') return;
    const pts = clean(lane.points);
    if (!pts) return;
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const laneW = lane.width > 0 ? lane.width : 3.2;
    if (!isFinite(L) || L < 7 || laneW < 2.2) return;

    const incoming = !!lane.toNode && junctionIds.has(lane.toNode);
    const queueN = incoming && L >= 10 ? (L >= 26 ? 2 : 1) : 0;
    const sparse = !incoming && L >= 60 ? (rand(li, 5) < 0.55 ? 1 : 0) : !incoming && L >= 30 && rand(li, 7) < 0.3 ? 1 : 0;
    const n = Math.max(queueN, sparse);
    if (!n) return;

    // 入向：首车中心距末端 5~8m，后车与首车中心间隔约 11~16m；送出/长路段更稀疏
    let s = incoming ? L - (5 + rand(li, 3) * 3) : L * (0.22 + 0.46 * rand(li, 13));
    for (let k = 0; k < n; k++) {
      const allowBus = incoming && !!lane.fromNode && L >= 40 && k === 0 && laneW >= 3.2;
      const id = li * 7 + k * 3 + 1;
      const spec: Spec = allowBus && rand(id, 31) < 0.08
        ? { kind: 'bus', len: LEN.bus, bodyOnly: false, color: '#1fb6c9' }
        : pickSpec(id);
      const half = spec.len / 2;
      if (s - half >= 0.5 && s + half <= L - 0.5) {
        slots.push({ laneId: lane.id, pts, s, len: spec.len, spec, prio: rand(li * 31 + k * 17, 17), seed: li * 13 + k });
      }
      s -= spec.len + (incoming ? 11 + rand(li, 29 + k) * 5 : 20 + rand(li, 41 + k) * 14);
    }
  });

  slots.sort((a, b) => a.prio - b.prio || a.seed - b.seed);

  const placed: { x: number; y: number; r: number }[] = [];
  const CELL = 24;
  const bins = new Map<string, number[]>();
  const ck = (ix: number, iy: number) => ix + ',' + iy;
  let count = 0;

  for (const sl of slots) {
    if (count >= MAX - existing) break;
    const p = sample(sl.pts, sl.s);
    if (!isFinite(p.x) || !isFinite(p.y)) continue;
    const r = sl.len / 2;
    let clash = false;
    const cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
    for (let ox = -1; ox <= 1 && !clash; ox++) {
      for (let oy = -1; oy <= 1 && !clash; oy++) {
        const list = bins.get(ck(cx + ox, cy + oy));
        if (!list) continue;
        for (const pi of list) {
          const o = placed[pi];
          if (Math.hypot(o.x - p.x, o.y - p.y) < o.r + r + 0.8) { clash = true; break; }
        }
      }
    }
    if (clash) continue;

    const mesh = protoFor(sl.spec);
    // SUMO 米坐标 (x, y) → Three (x, 高, -y)；航向 rotation.y = atan2(dy, dx)
    mesh.position.set(p.x, Y, -p.y);
    mesh.rotation.set(0, Math.atan2(p.dy, p.dx), 0);
    mesh.userData.dioramaCar = true;
    mesh.userData.laneId = sl.laneId;
    group.add(mesh);
    const pi = placed.push({ x: p.x, y: p.y, r }) - 1;
    const k = ck(cx, cy);
    const arr = bins.get(k);
    if (arr) arr.push(pi);
    else bins.set(k, [pi]);
    count++;
  }
}
