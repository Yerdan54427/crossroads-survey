<script setup lang="ts">
import { computed } from 'vue'
import { decisions } from './catalog'
import { clock, type Decision } from './replay'
import meta from './demo03/meta.json'

const props = defineProps<{
  id: number
  scenario: 'original' | 'baseline' | 'optimized'
}>()

const r: Decision = decisions[props.id]
const raw = meta.scenarios.original
const isRaw = computed(() => props.id === 0)
const offset = computed(() => (isRaw.value ? 330 : 0))
const activeBase = computed(() => props.scenario === 'baseline')
const activePlan = computed(() => props.scenario === 'optimized')
const activeRaw = computed(() => props.scenario === 'original' && isRaw.value)

const delta = computed(() => {
  const s = r.saved
  const d = r.plan.metrics.passed - r.base.metrics.passed
  const wait = s > 0 ? `减少${s}车秒` : s < 0 ? `增加${-s}车秒` : '持平'
  const flow = d > 0 ? `增加${d}辆` : d < 0 ? `减少${-d}辆` : '持平'
  const target = r.target_saved
  const targetText = target > 0 ? `减少${target}车秒` : target < 0 ? `增加${-target}车秒` : '持平'
  const goal = r.goal.arms?.length ? `${r.goal.target}等待${targetText}，` : ''
  return `${goal}全口等待${wait}，通过量${flow}`
})

const note = computed(() => {
  const text = props.id === 0
    ? 'SUMO 原始轨迹，时间含预热。'
    : '根据逐秒进度和信号相位还原，时间从预热后算。'
  return `${text}分秒计时，右转礼让。小型车外观为示意。`
})
</script>

<template>
  <aside class="insights">
    <section class="report">
      <h2>配时效果</h2>
      <table>
        <caption>指令时段 {{ clock(r.start + offset) }}–{{ clock(r.end + offset) }}</caption>
        <thead>
          <tr>
            <th>指标</th>
            <th :class="{ active: activeBase }">优化前</th>
            <th :class="{ active: activePlan }">优化后</th>
            <th v-if="isRaw" :class="{ active: activeRaw }">原始</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="r.goal.arms?.length">
            <th>{{ r.goal.target + '等待（车秒）' }}</th>
            <td :class="{ active: activeBase }">{{ r.base.target_wait }}</td>
            <td :class="{ active: activePlan }">{{ r.plan.target_wait }}</td>
            <td v-if="isRaw" :class="{ active: activeRaw }">{{ raw.westWait }}</td>
          </tr>
          <tr v-if="isRaw">
            <th>西进口绿灯（秒）</th>
            <td :class="{ active: activeBase }">{{ r.base.green[0] }}</td>
            <td :class="{ active: activePlan }">{{ r.plan.green[0] }}</td>
            <td :class="{ active: activeRaw }">{{ raw.green }}</td>
          </tr>
          <tr>
            <th>全口等待（车秒）</th>
            <td :class="{ active: activeBase }">{{ r.base.metrics.wait }}</td>
            <td :class="{ active: activePlan }">{{ r.plan.metrics.wait }}</td>
            <td v-if="isRaw" :class="{ active: activeRaw }">{{ raw.wait }}</td>
          </tr>
          <tr>
            <th>通过量（辆）</th>
            <td :class="{ active: activeBase }">{{ r.base.metrics.passed }}</td>
            <td :class="{ active: activePlan }">{{ r.plan.metrics.passed }}</td>
            <td v-if="isRaw" :class="{ active: activeRaw }">{{ raw.passed }}</td>
          </tr>
        </tbody>
      </table>
      <p class="delta">{{ delta }}</p>
      <p class="note">{{ note }}</p>
    </section>
  </aside>
</template>

<style scoped src="./demoReport.css"></style>
