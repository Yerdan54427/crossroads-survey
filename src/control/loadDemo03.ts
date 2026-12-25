import originalRaw from './demo03/original.b64?raw';
import baselineRaw from './demo03/baseline.b64?raw';
import optimizedRaw from './demo03/optimized.b64?raw';
import { decodeBase64 } from '../sumo3d/replay/data';
import { readNet } from '../sumo3d/network';
import { createSampler } from '../sumo3d/replay/sample';

export type Scenario = 'original' | 'baseline' | 'optimized';

const FRAMES = 990;
type Replay = Awaited<ReturnType<typeof decodeBase64>>;

export async function loadDemo03() {
  const scenarios: Scenario[] = ['original', 'baseline', 'optimized'];
  const raw: Record<Scenario, string> = { original: originalRaw, baseline: baselineRaw, optimized: optimizedRaw };
  const entries = await Promise.all(scenarios.map(async (s) => [s, await decodeBase64(raw[s])] as const));
  const replays = Object.fromEntries(entries) as Record<Scenario, Replay>;
  const network = replays.original.network;

  for (const s of scenarios) {
    const r = replays[s];
    if (r.network !== network) throw new Error(`${s}: network mismatch`);
    if (r.frames.length !== FRAMES) throw new Error(`${s}: expected ${FRAMES} frames`);
    let cars = 0;
    r.frames.forEach(([frame, dots], i) => {
      if (frame !== i) throw new Error(`${s}: non-contiguous frame ${frame}`);
      if (i === 0 && dots.length !== 0) throw new Error(`${s}: first frame is not empty`);
      cars += dots.length;
    });
    if (cars === 0) throw new Error(`${s}: no vehicles`);
    const js = r.signals.filter(([, id]) => id === 'J');
    if (js.length === 0 || js.some(([, , state]) => state.length !== 19)) throw new Error(`${s}: invalid J signal`);
    const signalFrames = new Set(js.map(([frame]) => frame));
    if (!signalFrames.has(0) || !signalFrames.has(FRAMES - 1)) throw new Error(`${s}: J signal does not cover endpoints`);
  }

  const net = readNet(network);
  // 仅渲染副本过滤右转 links，隐藏常绿灯且不改原网络
  return {
    net: { ...net, links: net.links.filter((link) => link.dir !== 'r') },
    geometry: net,
    samplers: {
      original: createSampler(replays.original, net.origin),
      baseline: createSampler(replays.baseline, net.origin),
      optimized: createSampler(replays.optimized, net.origin),
    },
  };
}
