import { clock, directions, mean, type Direction } from '../survey/types.ts'
import { bodies, turns, stopSummary, type Friday, type Motor } from './replay.ts'

export type QueueMinutes = Record<Direction, (number | null)[]>
type Entry = Motor & { gate: number }

// Use the course's delay bands on the unrounded mean. This is a proxy
// based on the measured section, not a field rating of the intersection.
function level(delay: number) {
  return 'ABCDEF'[[10, 20, 35, 55, 80].filter(limit => delay >= limit).length]
}

export function cameraAnalysis(data: Friday & { queueMinutes: QueueMinutes }) {
  const cars = data.agents.filter((a): a is Motor => a.body !== 'walk')
  const entries = cars.filter((a): a is Entry => a.gate !== null)
  const rows = entries.map(a => {
    const travel = a.release === null ? null : a.release - a.gate
    return {
      dir: a.arm,
      speed: travel && a.sectionMetres !== null ? 3.6 * a.sectionMetres / travel : null,
    }
  })
  function summarize(dir?: Direction) {
    const group = entries.filter(a => !dir || a.arm === dir)
    const stops = stopSummary(dir ? cars.filter(a => a.arm === dir) : cars)
    const paired = group.filter(a => a.release !== null)
    const seconds = paired.reduce((sum, a) => sum + a.release! - a.gate, 0)
    const distance = paired.reduce((sum, a) => sum + a.sectionMetres!, 0)
    const delay = mean(paired.map(a => a.delayProxy!))
    const known = group.filter(a => !a.filled).length
    return {
      volume: group.length,
      known,
      coverage: (known * 100 / group.length).toFixed(2) + '%',
      n: paired.length,
      speed: 3.6 * distance / seconds,
      delay,
      los: level(delay),
      released: stops.count,
      stopped: stops.average,
      classes: Object.keys(bodies).map(key => group.filter(a => a.body === key).length),
      turns: Object.keys(turns).map(key => group.filter(a => a.turn === key).length),
    }
  }
  const minutes = Array.from({ length: 60 }, (_, i) => {
    const start = i * 60, end = start + 60
    const missing = Math.max(0, Math.min(data.gap.end, end) - Math.max(data.gap.start, start))
    const group = entries.filter(a => a.gate >= start && a.gate < end)
    return {
      label: clock(start).slice(0, 5),
      seconds: 60 - missing,
      n: group.length,
      dirs: directions.map(dir => group.filter(a => a.arm === dir).length),
    }
  })
  // Only compare full windows. Never project the 16 s and 9 s fragments to a minute.
  let peak = 0, peakStart = 0
  for (let i = 0; i <= minutes.length - 15; i++) {
    const window = minutes.slice(i, i + 15)
    if (window.some(m => m.seconds < 60)) continue
    const count = window.reduce((sum, m) => sum + m.n, 0)
    if (count > peak) {
      peak = count
      peakStart = i * 60
    }
  }
  const lengths = new Map(directions.map(dir => [dir, data.queueMinutes[dir]]))
  return {
    camera: true as const,
    rows, minutes, lengths, peak,
    peakLabel: clock(peakStart).slice(0, 5) + '–' + clock(peakStart + 900).slice(0, 5),
    classNames: Object.values(bodies),
    byDir: directions.map(dir => ({ dir, ...summarize(dir) })),
    totals: summarize(),
    longest: Math.max(...Array.from(lengths.values()).flat().filter((m): m is number => m !== null)),
  }
}
