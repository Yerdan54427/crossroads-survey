import { onMounted, onUnmounted, ref } from 'vue'
import { loadCase, timeline } from './catalog'
import type { Scenario } from './loadDemo03'
import { createDiorama } from '../sumo3d/diorama/stage'

export type { Scenario }

export function useDemo03(id: number) {
  const { start, finish, focus } = timeline(id)
  const canvas = ref<HTMLCanvasElement | null>(null), scenario = ref<Scenario>('optimized')
  const time = ref(focus), cars = ref(0), state = ref('')
  const playing = ref(false), speed = ref(1), ready = ref(false), error = ref('')

  let stage: ReturnType<typeof createDiorama> | null = null
  let data: Awaited<ReturnType<typeof loadCase>> | null = null
  let raf = 0, last = 0, disposed = false

  const draw = () => {
    if (!stage || !data) return
    const frame = data.samplers[scenario.value].sample(time.value)
    stage.replay(frame); cars.value = frame.visible.length; state.value = frame.states.get('J') ?? ''
  }

  const stop = () => { playing.value = false; if (raf) cancelAnimationFrame(raf); raf = 0 }

  const tick = (now: number) => {
    if (!playing.value) return
    time.value = Math.min(finish, time.value + Math.max(0, (now - last) / 1000) * speed.value)
    last = now; draw()
    if (time.value >= finish) return stop()
    raf = requestAnimationFrame(tick)
  }

  const toggle = () => {
    if (playing.value) return stop()
    if (disposed || !stage) return
    if (time.value >= finish) time.value = start
    playing.value = true; last = performance.now()
    raf = requestAnimationFrame(tick)
  }

  const select = (key: Scenario) => { scenario.value = key; draw() }
  const seek = (t: number) => { stop(); time.value = Math.min(finish, Math.max(start, t)); draw() }
  const reset = () => stage?.reset()
  const zoom = (factor: number) => stage?.zoom(factor)

  onMounted(async () => {
    try {
      const loaded = await loadCase(id)
      if (disposed) return
      if (!canvas.value) throw new Error()
      data = loaded; stage = createDiorama(canvas.value, loaded.net, () => {}, true)
      ready.value = true; draw()
    } catch { if (!disposed) error.value = '加载失败' }
  })

  onUnmounted(() => {
    disposed = true; stop(); stage?.dispose(); stage = null; data = null
  })

  return { canvas, scenario, time, cars, state, playing, speed, ready, error, select, seek, toggle, reset, zoom }
}
