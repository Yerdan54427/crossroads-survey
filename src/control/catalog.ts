import raw from './examples.json?raw';
import decision from './demo03/decision.json';
import { type Decision, type Example } from './replay';
import { loadDemo03 } from './loadDemo03';
import { restorePair } from './v5Tracks';
import { makeTimeline } from './caseTime';

export const examples: Example[] = JSON.parse(raw);
export const decisions: Decision[] = [
  decision as unknown as Decision,
  ...examples.map((item) => item.result),
];

let pendingDemo03: ReturnType<typeof loadDemo03> | undefined;

function demo03() {
  return (pendingDemo03 ??= loadDemo03().catch((error) => {
    pendingDemo03 = undefined;
    throw error;
  }));
}

export async function loadCase(id: number) {
  const result = await demo03();
  return id === 0
    ? result
    : { ...result, samplers: await restorePair(result.geometry, examples[id - 1]) };
}

export function timeline(id: number) {
  return makeTimeline(decisions[id], id === 0);
}
