<script setup lang="ts">
import { computed } from 'vue'
import { ZoomIn, ZoomOut, RotateCcw } from 'lucide-vue-next'
import DemoReport from './DemoReport.vue'
import DemoDeck from './DemoDeck.vue'
import CaseDetails from './CaseDetails.vue'
import { useDemo03, type Scenario } from './useDemo03'

const props = defineProps<{ id: number }>()
const { canvas, scenario, time, cars, state, playing, speed, ready, error, select, seek, toggle, reset, zoom } = useDemo03(props.id)

const choices = computed(() => {
  const list: { k: Scenario; l: string }[] = [
    { k: 'baseline', l: '优化前' },
    { k: 'optimized', l: '优化后' },
  ]
  if (props.id === 0) list.push({ k: 'original', l: '原始车流' })
  return list
})

const P = [
  { i: 1, n: '东' },
  { i: 6, n: '南' },
  { i: 10, n: '西' },
  { i: 16, n: '北' },
] as const

const at = (i: number) => state.value[i] ?? ''

const sig = computed(() => {
  for (const c of ['G', 'y'] as const) {
    const p = P.find(p => at(p.i) === c)
    if (p) return { cls: c === 'G' ? 'green' : 'yellow', label: `${p.n}进口${c === 'G' ? '绿灯' : '黄灯'}` }
  }
  return { cls: 'red', label: '全红' }
})
</script>

<template>
  <main class="demo03" :data-scenario="scenario" :data-time="time" :data-cars="cars" :data-state="state" :data-case="props.id">
    <section class="viewer">
      <div class="choices">
        <button
          v-for="c in choices"
          :key="c.k"
          type="button"
          :aria-pressed="scenario === c.k"
          :disabled="!ready"
          @click="select(c.k)"
        >{{ c.l }}</button>
      </div>
      <div class="scene">
        <canvas ref="canvas" aria-label="第五轮 SUMO 三维车流"></canvas>
        <div v-if="ready && !error" class="status">
          <span class="dot" :class="sig.cls"></span>
          <span>{{ sig.label }}</span>
          <span>在网 {{ cars }} 辆</span>
        </div>
        <div v-if="ready && !error" class="tools">
          <button type="button" aria-label="放大" @click="zoom(1.2)"><ZoomIn /></button>
          <button type="button" aria-label="缩小" @click="zoom(1 / 1.2)"><ZoomOut /></button>
          <button type="button" aria-label="复位" @click="reset()"><RotateCcw /></button>
        </div>
        <p v-if="error || !ready" class="notice">{{ error || '加载中…' }}</p>
      </div>
      <DemoDeck
        :id="props.id"
        :time="time"
        :playing="playing"
        :ready="ready"
        v-model:speed="speed"
        @seek="seek"
        @toggle="toggle"
      />
    </section>
    <DemoReport :id="props.id" :scenario="scenario" />
  </main>
  <CaseDetails :id="props.id" :scenario="scenario" :time="time" @seek="seek" />
</template>

<style scoped src="./demo03.css"></style>
