<script setup lang="ts">
import { decisions } from './catalog'
import { describe } from './replay'

const props = defineProps<{ id: number }>()
const r = decisions[props.id]

const reasons: Record<string, string> = {
  no_improvement: '目标等待未减少',
  network_cost: '全口代价过高',
  other_wait: '其他进口久等',
  weighted_cost: '加权等待未减少',
  ok: '满足约束',
}

function scheme(v: { name: string }) {
  let name = v.name
  if (props.id === 0 && name.startsWith('shift_')) {
    name = name.replace(/\d+/, (d) => String(Number(d) + 330))
  }
  return describe(name)
}

function basis(v: { reason?: string }, i: number) {
  if (i === r.choice) return '已采用'
  if (i === 0) return '原方案'
  return reasons[v.reason ?? ''] ?? v.reason ?? ''
}
</script>

<template>
  <div class="scroll">
    <table>
      <caption>候选方案 · 等待单位为车秒</caption>
      <thead>
        <tr><th>方案</th><th>目标等待</th><th>全口等待</th><th>选择依据</th></tr>
      </thead>
      <tbody>
        <tr v-for="(v, i) in r.variants" :key="v.name" :class="{ chosen: i === r.choice }">
          <td>{{ scheme(v) }}</td>
          <td>{{ v.target_wait }}</td>
          <td>{{ v.metrics.wait }}</td>
          <td>{{ basis(v, i) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped src="./caseDetails.css" />
