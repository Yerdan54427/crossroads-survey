import type { Network } from '../sumo3d/network';
import type { Replay } from '../sumo3d/replay/data';
import { createSampler } from '../sumo3d/replay/sample';
import { verifiedRecording, phaseAt, type Example, type Span } from './replay';
import { makeDots } from './v5Dots';

export async function restorePair(net: Network, ex: Example) {
  const d = await verifiedRecording(ex);
  const { bodies, convert } = makeDots(net, d.start, d.finish);

  const build = (trips: typeof d.base.trips, spans: Span[]) => {
    const frames: Replay['frames'] = convert(trips);
    const signals: Replay['signals'] = [];
    for (let t = d.start; t <= d.finish; t++) {
      const [, , arm, color] = phaseAt(spans, t);
      const bits = new Array<string>(19).fill('r');
      for (const link of net.links) {
        bits[link.index] =
          link.dir === 'r'
            ? 'g'
            : link.from.edge === `in${arm}` && color === 'g'
              ? 'G'
              : link.from.edge === `in${arm}` && color === 'y'
                ? 'y'
                : 'r';
      }
      signals.push([t, 'J', bits.join('')]);
    }
    return createSampler(
      { format: 'sumo3d.replay', version: 1, network: '', bodies, frames, signals, warnings: [] },
      [0, 0],
    );
  };

  const baseline = build(d.base.trips, ex.result.base.spans);
  const optimized = d.plan ? build(d.plan.trips, ex.result.plan!.spans) : baseline;
  return { baseline, optimized, original: baseline };
}
