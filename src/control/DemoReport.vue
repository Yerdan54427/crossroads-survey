<script setup lang="ts">
import CaseMetrics from './CaseMetrics.vue'
import { decisions } from './catalog'
import { describe } from './replay'
import meta from './demo03/meta.json'

const props = defineProps<{
  id: number
  scenario: 'original' | 'baseline' | 'optimized'
}>()

const r = decisions[props.id]
const summary = props.id === 0
  ? '从东进口调出 5 秒，西进口提前至 14:20 放行。'
  : !r.changed
    ? '保留原配时，两组灯态一致。'
    : r.goal.seconds > 0
      ? `${r.goal.target}${r.goal.label} ${r.goal.seconds} 秒`
      : describe(r.plan.name)
</script>

<template>
  <aside class="insights">
    <section class="brief">
      <header>
        <h2>指令回放</h2>
        <p class="source">SUMO 回放</p>
      </header>
      <p class="instruction">{{ r.text }}</p>
      <p class="delta">
        Agent 决策 · Qwen 7B<br />
        共 {{ r.variants.length }} 个方案，{{ summary }}
      </p>
      <p v-if="props.id === 0" class="note">
        西进口计划发车由 {{ meta.before }} 辆增至 {{ meta.after }} 辆。优化前后均按增流后的需求仿真。
      </p>
    </section>
    <CaseMetrics :id="props.id" :scenario="props.scenario" />
  </aside>
</template>

<style scoped src="./demoReport.css"></style>
