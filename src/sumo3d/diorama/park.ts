import * as T from 'three';
import type {Network, Pt} from '../network';
import {Model} from '../../scene/models';
import {campusBuilding} from '../../scene/campusBuilding';

/** 周五风格景观：行道树、灌木、砖楼、篮球场与熄灭的信号灯，严格避让道路。 */
export function park(net: Network, group: T.Group, clear: (x: number, y: number, r: number) => boolean, showSignals = true): void {
  const m = new Model();
  const crown = new T.DodecahedronGeometry(0.5, 0);
  type C = [number, number, number]; // three 坐标 (x, y, z)
  const P = (p: Pt): C => [p[0], 0, -p[1]];
  const dist = (a: C, b: C) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  let seed = 20240913;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  // 已放置实体（圆近似），用于互不穿模；clear 已覆盖道路
  const placed: {c: C; r: number}[] = [];
  const ok = (c: C, r: number) => clear(c[0], -c[2], r) && placed.every(p => dist(p.c, c) >= p.r + r);
  const put = (c: C, r: number) => placed.push({c, r});

  // —— 先用路口空地：非 dead_end 路口周边搜索，楼/球场各至多一处，全局各 3 个 ——
  const R9 = 9;
  let bld = 0, court = 0, jn = 0;
  const courtAt = (x: number, z: number, ang: number) => {
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const at = (lx: number, lz: number): [number, number] => [x + lx * cs + lz * sn, z - lx * sn + lz * cs];
    const box = (lx: number, lz: number, w: number, h: number, d: number, col: string, y = 0) => {
      const [px, pz] = at(lx, lz);
      m.add(px, y + h / 2, pz, w, h, d, col, ang);
    };
    const Y0 = 0.16, YL = 0.2;
    // 场地底面：青绿色
    box(0, 0, 15, Y0, 8.6, '#278273');
    // 禁区：橙色
    box(-5, 0, 3.6, 0.04, 4.2, '#fa8143', Y0);
    box(5, 0, 3.6, 0.04, 4.2, '#fa8143', Y0);
    // 线段：在局部坐标下由 a 到 b 生成细短盒子，经 at 转换中点并计算朝向
    const arc = (xCenter: number, r: number, start: number, end: number) => {
      const segs = 24;
      for (let i = 0; i < segs; i++) {
        const a = start + ((end - start) * i) / segs, b = start + ((end - start) * (i + 1)) / segs;
        const ax = xCenter + r * Math.cos(a), az = r * Math.sin(a);
        const bx = xCenter + r * Math.cos(b), bz = r * Math.sin(b);
        const [px, pz] = at((ax + bx) / 2, (az + bz) / 2);
        const len = Math.hypot(bx - ax, bz - az);
        m.add(px, YL + 0.03, pz, len + 0.02, 0.04, 0.11, '#f2efe4', ang - Math.atan2(bz - az, bx - ax));
      }
    };
    // 中圈
    arc(0, 1.25, 0, 2 * Math.PI);
    // 三分线（两端半圆）
    arc(7.35, 3, -Math.PI / 2 + Math.PI, Math.PI / 2 + Math.PI);
    arc(-7.35, 3, -Math.PI / 2, Math.PI / 2);
    // 中线
    box(0, 0, 0.12, 0.04, 8.6, '#f2efe4', YL);
    // 边线（两侧长边）
    box(0, 4.23, 15, 0.04, 0.14, '#f2efe4', YL);
    box(0, -4.23, 15, 0.04, 0.14, '#f2efe4', YL);
    box(-7.43, 0, 0.14, 0.04, 8.6, '#f2efe4', YL);
    box(7.43, 0, 0.14, 0.04, 8.6, '#f2efe4', YL);
    // 球板与球架
    for (const s of [1, -1]) {
      const [px, pz] = at(s * 7.6, 0);
      m.add(px, 1.6, pz, 0.12, 3.2, 0.12, '#8a8a8a', ang);
      const [bx, bz] = at(s * 7.2, 0);
      m.add(bx, 3.1, bz, 0.1, 1.05, 1.8, '#f2efe4', ang);
      const [rx, rz] = at(s * 6.95, 0);
      m.add(rx, 2.9, rz, 0.42, 0.06, 0.42, '#fa8143', ang);
    }
    // 深绿端网围栏（两端）
    for (const s of [1, -1]) {
      const [fx, fz] = at(s * 8.15, 0);
      m.add(fx, 1.1, fz, 0.1, 2.2, 9.4, '#1f5c33', ang);
      for (const zz of [-1, 1]) {
        const [px, pz] = at(s * 8.15, zz * 4.65);
        m.add(px, 1.15, pz, 0.22, 2.3, 0.22, '#1f5c33', ang);
      }
    }
  };
  for (const j of net.junctions) {
    if (j.type === 'dead_end' || jn >= 8) continue;
    jn++;
    const c0 = P(j.center);
    let doneB = false, doneC = false;
    for (const R of [26, 33, 40, 44, 48]) {
      for (let degI = 0; degI < 48; degI++) {
        if (doneB && doneC) break;
        const deg = degI * 7.5;
        const a = (deg * Math.PI) / 180;
        const c: C = [c0[0] + Math.sin(a) * R, 0, c0[2] + Math.cos(a) * R];
        const xNeg = c[0] < c0[0], zNeg = c[2] < c0[2];
        // 教学校园建筑优先
        const tryB = !doneB && bld < 3 && xNeg && zNeg;
        const tryC = !doneC && court < 3 && !xNeg && zNeg;
        if (tryB) {
          if (!ok(c, R9)) continue;
          // 检查放大后是否安全
          const ext = 10.9, sc = ok(c, ext) ? 0.43 : 0.35;
          put(c, sc === 0.43 ? ext : R9);
          const g = campusBuilding().campus;
          g.scale.setScalar(sc);
          g.position.set(c[0], 0, c[2]);
          group.add(g);
          bld++;
          doneB = true;
        }
        if (tryC && ok(c, 9.5)) {
          put(c, R9);
          courtAt(c[0], c[2], Math.atan2(-(c[0] - c0[0]), -(c[2] - c0[2])));
          court++;
          doneC = true;
        }
      }
    }
  }

  // —— 行道树：沿普通机动车道每 12m 采样，两侧法向 width/2+5.6 ——
  const greens = ['#467c38', '#638b3b', '#80a641', '#356943'];
  const trunks = ['#6b4a2f', '#7a5636'];
  const tPos: C[] = [];
  let trees = 0;
  const tree = (x: number, z: number) => {
    if (trees >= 750) return;
    const c: C = [x, 0, z];
    if (tPos.some(p => Math.hypot(p[0] - x, p[2] - z) <= 7)) return;
    if (!ok(c, 2.2)) return;
    put(c, 2.2);
    tPos.push(c);
    const h = 4 + rnd() * 2;
    // 树干高 h*0.7、中心 h*0.35；树冠中心 h*0.81，宽深约 h*0.6、高 h*0.74（dodeca 外接半径 0.5，故尺寸为直径）
    m.add(x, h * 0.35, z, 0.3, h * 0.7, 0.3, trunks[trees & 1]);
    m.add(x, h * 0.81, z, h * 0.6, h * 0.74, h * 0.6, greens[trees & 3], rnd() * 6.28, crown);
    trees++;
  };
  const OFS = 5.6, STEP = 12;
  for (const lane of net.lanes) {
    if (lane.kind !== 'normal' || lane.walk || lane.points.length < 2) continue;
    let carry = 0;
    for (let i = 1; i < lane.points.length; i++) {
      const a = P(lane.points[i - 1]), b = P(lane.points[i]);
      const dx = b[0] - a[0], dz = b[2] - a[2], seg = Math.hypot(dx, dz);
      if (seg < 1e-6) continue;
      const ux = dx / seg, uz = dz / seg, nx = -uz, nz = ux, off = lane.width / 2 + OFS;
      for (let d = STEP - carry; d < seg; d += STEP) {
        const x = a[0] + ux * d, z = a[2] + uz * d;
        tree(x + nx * off, z + nz * off);
        tree(x - nx * off, z - nz * off);
      }
      carry = (carry + seg) % STEP;
    }
  }

  // —— 灌木：围绕树与场地随机点缀（局部坐标） ——
  for (let i = 0; i < 180; i++) {
    const x = (rnd() - 0.5) * net.span * 2;
    const z = (rnd() - 0.5) * net.span * 2;
    const c: C = [x, 0, z];
    if (!ok(c, 1.4)) continue;
    put(c, 1.4);
    const s = 1.2 + rnd() * 0.6;
    m.add(x, 0.35 * s, z, s * 1.6, s * 0.9, s * 1.6, greens[i & 3], rnd() * 6.28, crown);
  }

  // —— 小公园：路口中心半径 20-47 的空草地，确定性抽样树群与矮灌木 ——
  const pickJ = net.junctions.filter(j => j.type !== 'dead_end').slice(0, 8);
  for (const j of pickJ) {
    const c0 = P(j.center);
    const parkTrees: C[] = [];
    // 约 10 棵树
    let tries = 0;
    while (parkTrees.length < 10 && tries < 240) {
      tries++;
      const a = rnd() * Math.PI * 2;
      const r = 20 + rnd() * 27;
      const c: C = [c0[0] + Math.sin(a) * r, 0, c0[2] + Math.cos(a) * r];
      if (!ok(c, 2.6)) continue;
      if (parkTrees.some(p => dist(p, c) < 5.2)) continue;
      parkTrees.push(c);
      put(c, 2.6);
      tPos.push(c);
      trees++;
      const h = 4.4 + rnd() * 2.2;
      m.add(c[0], h * 0.35, c[2], 0.3, h * 0.7, 0.3, trunks[trees & 1]);
      m.add(c[0], h * 0.81, c[2], h * 0.62, h * 0.76, h * 0.62, greens[trees & 3], rnd() * 6.28, crown);
    }
    // 矮灌木丛
    let shrubs = 0, st = 0;
    while (shrubs < 12 && st < 200) {
      st++;
      const a = rnd() * Math.PI * 2;
      const r = 20 + rnd() * 27;
      const c: C = [c0[0] + Math.sin(a) * r, 0, c0[2] + Math.cos(a) * r];
      if (!ok(c, 1.3)) continue;
      put(c, 1.3);
      const s = 0.9 + rnd() * 0.6;
      m.add(c[0], 0.32 * s, c[2], s * 1.5, s * 0.85, s * 1.5, greens[(shrubs + 1) & 3], rnd() * 6.28, crown);
      shrubs++;
    }
  }

  if (showSignals) {
    // —— 信号灯：按 net.links 机动车 from.edge 去重，最右车道末端外侧，朝向进口 ——
    const edgeDone = new Set<string>();
    for (const ln of net.links) {
      if (ln.from.walk || ln.to.walk || ln.from.kind !== 'normal') continue;
      const key = ln.from.edge;
      if (edgeDone.has(key)) continue;
      edgeDone.add(key);
      const lane = net.lanes
        .filter(l => l.edge === key && l.kind === 'normal' && !l.walk && l.points.length >= 2)
        .sort((a, b) => a.index - b.index)[0];
      if (!lane) continue;
      const a = P(lane.points[lane.points.length - 2]), b = P(lane.points[lane.points.length - 1]);
      const dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz) || 1;
      const ux = dx / L, uz = dz / L, nx = -uz, nz = ux, hw = lane.width / 2 + 1.4;
      const bx = b[0] + nx * hw, bz = b[2] + nz * hw;
      const pc: C = [bx, 0, bz];
      if (placed.some(p => dist(p.c, pc) < p.r + 0.6)) continue;
      put(pc, 0.6);
      const face = Math.atan2(nx, nz); // 局部 +Z 朝 -n，横臂沿法向入车道中心
      const arm = 5;
      m.add(bx, 3.5, bz, 0.22, 7, 0.22, '#3a3a3a');
      const amx = bx - nx * arm / 2, amz = bz - nz * arm / 2;
      m.add(amx, 6.8, amz, 0.16, 0.16, arm, '#3a3a3a', face);
      const hx = bx - nx * (arm - 0.7), hz = bz - nz * (arm - 0.7);
      m.add(hx, 5.85, hz, 0.34, 1.6, 3, '#1b1b1b', face); // 灯箱横向 3m
      for (let k = 0; k < 3; k++) {
        const o = (k - 1) * 0.95;
        const lx = hx - ux * 0.2 + nx * o, lz = hz - uz * 0.2 + nz * o;
        m.add(lx, 5.85, lz, 0.08, 0.48, 0.48, '#2a2a2a', face); // 三个熄灭灯泡，朝来车侧
      }
    }
  }

  const mesh = m.mesh();
  mesh.castShadow = true;
  group.add(mesh);
}
