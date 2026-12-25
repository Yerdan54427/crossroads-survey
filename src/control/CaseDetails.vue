<script setup lang="ts">
import { computed } from 'vue'
import { decisions } from './catalog'
import { clock, dirs, cn, exportFile } from './replay'
import CaseVariants from './CaseVariants.vue'

const props = defineProps<{ id: number; time: number; scenario: string }>()
const emit = defineEmits<{ seek: [t: number] }>()

const r = computed(() => decisions[props.id])
const offset = computed(() => (props.id === 0 ? 330 : 0))
const at = computed(() => props.time - offset.value)

const latest = (rows: number[][]) =>
  rows.filter((s) => s[0] <= at.value).sort((a, b) => b[0] - a[0])[0]

const baseRow = computed(() => latest(r.value.base.samples))
const planRow = computed(() => latest(r.value.plan.samples))
const sampleT = computed(() => baseRow.value?.[0] ?? planRow.value?.[0])
const queue = (row: number[] | undefined, i: number) => row?.[i + 1] ?? '—'
</script>

<template>
  <section class="details">
    <header>
      <h2>同车流配时对照</h2>
      <button @click="exportFile(r, 'csv')">配时 CSV</button>
      <button @click="exportFile(r, 'json')">结果 JSON</button>
    </header>

    <div class="tables">
      <div class="scroll">
        <table>
          <caption>各进口 · 优化前 → 优化后</caption>
          <thead>
            <tr>
              <th>进口</th>
              <th>指令期等待(车秒)</th>
              <th>绿灯(秒)</th>
              <th>
                排队(辆)<template v-if="sampleT != null"> · {{ clock(sampleT + offset) }}</template>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(d, i) in dirs" :key="d">
              <td>{{ cn[d] }}</td>
              <td>{{ r.base.metrics.arms[i] }} → {{ r.plan.metrics.arms[i] }}</td>
              <td>{{ r.base.green[i] }} → {{ r.plan.green[i] }}</td>
              <td>{{ queue(baseRow, i) }} → {{ queue(planRow, i) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <CaseVariants :id="props.id" />
    </div>

    <div class="edits">
      <button
        v-for="([t, d, , action], i) in r.plan.edits"
        :key="i"
        @click="emit('seek', t + offset)"
      >
        {{ clock(t + offset) }} {{ cn[d] }} {{ action === 'switch' ? '切相' : '延长' }}
      </button>
    </div>
  </section>
</template>

<style scoped src="./caseDetails.css"></style>
