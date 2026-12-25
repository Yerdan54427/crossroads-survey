import {phaseAt, type Decision} from './replay'

export function makeTimeline(r: Decision, demo: boolean) {
  if (demo) return {start: 0, finish: 989, focus: 860, jumps: [{t: 630, l: '指令开始'}, {t: 855, l: '首次调整'}, {t: 860, l: '西进口放行'}, {t: 930, l: '恢复观察'}]}
  const start = r.start
  let first: number | undefined
  for (let t = start; t < r.end; t++) {
    if (phaseAt(r.base.spans, t).slice(2).join() !== phaseAt(r.plan.spans, t).slice(2).join()) { first = t; break }
  }
  const jumps = new Map<number, string>()
  jumps.set(start, '指令开始')
  jumps.set(r.end, '恢复观察')
  if (first !== undefined) jumps.set(first, '首次调整')
  for (const f of [1 / 2, 1 / 3, 2 / 3]) {
    if (jumps.size >= 4) break
    const t = Math.round(start + (r.end - start) * f)
    if (!jumps.has(t)) jumps.set(t, '查看车流')
  }
  return {start, finish: r.finish, focus: first ?? start, jumps: [...jumps].sort((a, b) => a[0] - b[0]).map(([t, l]) => ({t, l}))}
}
