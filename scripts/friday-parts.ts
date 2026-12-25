import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { span } from './replay-parts.ts'
import type { QueueMinutes } from '../src/friday/analysis.ts'
import { directions, round } from '../src/survey/types.ts'
import { createPlayer, inGap, type Friday } from '../src/friday/replay.ts'

// Precompute before streaming splits the tracks. Analysis can open directly
// without downloading the entire hour or decoding every car in the browser.
function minuteQueues(data: Friday) {
  const player = createPlayer(data)
  const queues = Object.fromEntries(directions.map(d => [d, Array(60).fill(null)])) as QueueMinutes
  for (let t = 0; t < 3600; t++) {
    if (inGap(data, t)) continue
    const i = Math.floor(t / 60)
    for (const q of player(data, t).queues) {
      const values = queues[q.dir]
      values[i] = Math.max(values[i] ?? 0, round(q.m))
    }
  }
  return queues
}

export function loadFridayReplay(files?: Map<string, string>) {
  const data: Friday = JSON.parse(gunzipSync(readFileSync('survey/friday/video.json.gz')).toString())
  if (
    data.version !== 'L5-camera-3' ||
    data.step !== 1 ||
    data.stride !== 12 ||
    data.agents.length !== data.tracks.length
  )
    throw Error('周五回放数据不完整')
  for (const [file, expected] of Object.entries(data.inputs)) {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    if (digest !== expected) throw Error(file + ' 已变化，请运行 npm run tracks:friday')
  }
  const queueMinutes = minuteQueues(data)
  if (!files) return { ...data, queueMinutes }
  const urls: string[] = []
  for (let from = 0; from < 3600; from += span) {
    // Complete tracks keep heading and interpolation identical on both sides of a seek.
    const chunk: Record<number, string> = {}
    data.agents.forEach((agent, i) => {
      if (agent.start * data.step <= from + span && agent.end * data.step > from) chunk[i] = data.tracks[i]
    })
    const json = JSON.stringify(chunk)
    const hash = createHash('sha256').update(json).digest('hex').slice(0, 16)
    const url = 'assets/replay-friday-' + hash + '.json'
    files.set(url, json)
    urls.push(url)
  }
  return { ...data, queueMinutes, tracks: [], stream: { span, urls } }
}
