import type {Network, Pt} from '../sumo3d/network';

const DIR: Record<string, string> = {'1': 'l', '2': 's', '3': 'r'};
type P = [number, number];
interface Line { p: P[]; c: number[]; len: number }

const xy = (p: Pt): P =>
  Array.isArray(p)
    ? [p[0], p[1]]
    : [(p as unknown as {x: number; y: number}).x, (p as unknown as {x: number; y: number}).y];

const line = (raw: Pt[]): Line => {
  const p: P[] = [];
  for (const q of raw) {
    const v = xy(q), e = p[p.length - 1];
    if (!e || e[0] !== v[0] || e[1] !== v[1]) p.push(v);
  }
  const c = [0];
  for (let i = 1; i < p.length; i++) {
    c.push(c[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  }
  return {p, c, len: c[c.length - 1] ?? 0};
};

const head = (l: Line, d: number): [number, number, number] => {
  if (l.p.length < 2) return [l.p[0]?.[0] ?? 0, l.p[0]?.[1] ?? 0, 0];
  const t = Math.max(0, Math.min(l.len, d));
  let i = 0;
  while (i < l.c.length - 2 && t > l.c[i + 1]) i++;
  const a = l.p[i], b = l.p[i + 1];
  const k = (t - l.c[i]) / (l.c[i + 1] - l.c[i]);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    Math.atan2(b[1] - a[1], b[0] - a[0]),
  ];
};

export function makePath(
  net: Network,
  id: string,
  index: number,
): (code: number, length: number) => [number, number, number] {
  const edge = 'in' + (id[0] ?? '');
  const dir = DIR[id[1] ?? ''];
  let best: Network['links'][number] | undefined;
  let bd = Infinity;
  for (const l of net.links) {
    if (l.from.edge !== edge || l.dir !== dir) continue;
    const d = Math.abs(l.from.index - index);
    if (d < bd || (d === bd && l.to.index === index && best?.to.index !== index)) {
      best = l;
      bd = d;
    }
  }
  if (!best) throw new Error(`no matching link for ${id}#${index}`);

  const from = line(best.from.points), path = line(best.path), to = line(best.to.points);

  const locate = (l: Line, d: number, length: number): [number, number, number] => {
    const [hx, hy, yaw] = head(l, d);
    const half = length / 2;
    return [hx - Math.cos(yaw) * half, hy - Math.sin(yaw) * half, yaw];
  };

  return (code, length) => {
    if (code < 0) return locate(from, from.len - (-code / 100) * (from.len / 340), length);
    if (code <= 10000) return locate(path, (code / 10000) * path.len, length);
    return locate(to, ((code - 10000) / 100) * (to.len / 340), length);
  };
}
