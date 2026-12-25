import type { Scene } from 'three'
import { createRoadStage } from '../scene/stage'
import { signalArms } from '../scene/traffic'
import { bearings } from '../survey/types'
import { actors } from './actors'
import type { Highlight, IntersectionFrame, Queue } from './frame'
import { createHighlight, pick } from './inspect'
import { createR2View } from './r2'
import { intersectionRoads } from './roads'

type Options = {
  labels?: HTMLElement[]
  tail?: HTMLElement
  queueLabel?: string
} & ({ view: 'classic'; canvas: HTMLCanvasElement } | { view: 'r2'; host: HTMLElement; description?: string })

function content(scene: Scene) {
  const drawActors = actors(scene)
  const marker = createHighlight(scene)
  const arms = signalArms(scene, false, intersectionRoads)
  return (frame: IntersectionFrame, highlight?: Highlight) => {
    drawActors(frame)
    const item = highlight?.index == null ? undefined : frame.visible.find((v) => v.index === highlight.index)
    marker(item, frame)
    arms.forEach(({ arm, heads, pedestrian }, i) => {
      arm.visible = frame.lights !== null
      if (!frame.lights) return
      const state = frame.lights[bearings[i]]
      heads[0](state.left)
      heads[1](state.straight)
      // A person leaving the refuge faces the lamp on the curb, and vice versa.
      pedestrian!.inbound(state.walkInFromRefuge ?? state.walkIn, false, state.walkIn)
      pedestrian!.outbound(state.walkOutFromRefuge ?? state.walkOut, false, state.walkOut)
    })
    return highlight?.follow && item ? item.pose : null
  }
}

function view(options: Options) {
  const labels = options.labels ?? bearings.map(() => document.createElement('span'))
  if (labels.length !== bearings.length) throw Error('路口需要北、东、南、西四个进口标签')
  const tail = options.tail ?? document.createElement('span')
  const queueLabel = options.queueLabel ?? '模拟队尾'
  if (options.view === 'r2') {
    const stage = createR2View(options.host, labels, tail, options.description ?? '三维路口鸟瞰', queueLabel)
    return {
      ...stage,
      host: options.host,
      update: content(stage.scene),
      draw: (frame: IntersectionFrame, dt: number) => stage.draw(dt, frame),
      clearBlur() {},
    }
  }
  let update!: ReturnType<typeof content>
  const stage = createRoadStage<IntersectionFrame, Queue>(
    options.canvas,
    labels,
    tail,
    (scene) => {
      update = content(scene)
      return (_, __, frame) => frame.queues
    },
    { longView: true, roads: intersectionRoads, queueLabel },
  )
  return {
    ...stage,
    host: options.canvas,
    update,
    draw: (frame: IntersectionFrame, dt: number) => stage.draw(frame.time, dt, frame),
    cropped: () => false,
  }
}

// One instance per canvas. The caller owns playback, data loading, UI and
// requestAnimationFrame. Rendering the same time again never moves an actor.
export function createIntersectionRenderer(options: Options) {
  const { draw, update, cropped, host, ...stage } = view(options)
  return {
    ...stage,
    render(frame: IntersectionFrame, dt: number, highlight?: Highlight) {
      stage.track(update(frame, highlight))
      draw(frame, dt)
    },
    hit(frame: Pick<IntersectionFrame, 'visible'>, x: number, y: number, touch = false) {
      const index = pick(stage.camera, host, frame, x, y, touch)
      if (index === null || !cropped()) return index
      const p = frame.visible.find((v) => v.index === index)?.pose
      return p && Math.max(Math.abs(p.x), Math.abs(p.y)) <= 116 ? index : null
    },
  }
}
