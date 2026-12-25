<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { LoaderCircle, Play, ScanSearch } from 'lucide-vue-next'
import { readRecording } from './friday'

type Plan = {
  label: string; start: number; end: number; percent: number; realized: number
  before: number; after: number; delta: number
}
type Metrics = Record<'planned'|'entered'|'pending'|'targetWait'|'totalWait'|'peak'|'collisions'|'teleports', number>
type Side = 'base'|'changed'
type Comparison = { plan: Plan } & Record<Side, { clips: string[]; metrics: Metrics }>
type Clip = Awaited<ReturnType<typeof readRecording>>
const props = defineProps<{ loading: boolean }>()
const emit = defineEmits<{
  clip: [data: Clip, title: string, sync: boolean]
  working: [value: boolean]
}>()
const text = ref('17:30 到 17:40，西进口车流增加 10%')
const preview = shallowRef<Plan>()
const result = shallowRef<Comparison>()
const state = ref<'preview'|'run'|'clip'|''>('')
const error = ref(''), side = ref<Side>('changed'), minute = ref(0)
const blocked = computed(() => !!state.value || props.loading)
const abort = new AbortController()
onBeforeUnmount(() => abort.abort())
const names = { base: '原车流', changed: '新车流' }
const fmt = (t: number) => t === 3600 ? '18:00' : '17:' + String(t / 60).padStart(2, '0')
const span = (p: Plan) => fmt(p.start) + '–' + fmt(p.end)
const signed = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString('zh-CN')
const metrics = computed(() => {
  const r = result.value
  if (!r) return []
  const arm = r.plan.label
  const rows: [keyof Metrics, string][] = [
    ['planned', arm + '计划发车 / 辆'], ['entered', arm + '实际入网 / 辆'],
    ['pending', arm + '未入网 / 辆'], ['targetWait', arm + '等待 / 车秒'],
    ['totalWait', '全路口等待 / 车秒'], ['peak', '全路口峰值排队 / 辆'],
  ]
  if (r.base.metrics.collisions + r.changed.metrics.collisions + r.base.metrics.teleports + r.changed.metrics.teleports)
    rows.push(['collisions', '含预热碰撞 / 次'], ['teleports', '含预热传送 / 次'])
  return rows.map(([id, label]) => ({ id, label, a:r.base.metrics[id], b:r.changed.metrics[id] }))
})
function invalidate() {
  preview.value = undefined
  error.value = ''
}
function work(next: typeof state.value) {
  state.value = next
  emit('working', !!next)
}
async function show(r: Comparison, k: Side, i: number) {
  const bytes = Uint8Array.from(atob(r[k].clips[i]), c => c.charCodeAt(0))
  const next = await readRecording(new Blob([bytes]))
  if (abort.signal.aborted) return
  const sync = r === result.value
  result.value = r
  side.value = k
  minute.value = i
  emit('clip', next, names[k] + ' · ' + fmt(next.start) + '–' + fmt(next.start+60), sync)
}
async function choose(k: Side, i: number) {
  if (blocked.value || !result.value) return
  work('clip')
  try {
    await show(result.value, k, i)
  } catch (e) {
    error.value = '切换片段失败，已保留原回放。' + (e as Error).message
  } finally { work('') }
}
async function submit(action: 'preview'|'run') {
  if (blocked.value || (action === 'run' && !preview.value)) return
  error.value = ''
  work(action)
  try {
    const response = await fetch('/api/scenario/'+action, {
      method:'POST', headers:{ 'Content-Type':'application/json', 'X-Sumo-Local':'v1' },
      signal:abort.signal, body:JSON.stringify({ text:text.value.trim() }),
    })
    const body = await response.json()
    if (!response.ok) throw Error(body.error || '请检查本机服务。')
    if (action === 'preview') preview.value = body
    else {
      await show(body, 'changed', 0)
      preview.value = undefined
    }
  } catch (e) {
    if (!abort.signal.aborted)
      error.value = e instanceof TypeError || e instanceof SyntaxError
        ? '无法连接本机 SUMO，请重新打开「启动周五车流推演.cmd」。' : (e as Error).message
  } finally { work('') }
}
function clear() {
  result.value = undefined
  invalidate()
}
defineExpose({ clear })
</script>

<template>
  <section class="card scenarios" :class="{ paired: result }" aria-label="文字调整车流">
    <form @submit.prevent="submit('preview')">
      <div class="heading">
        <h2><label for="flow-request">调整车流</label></h2><span>本机 SUMO · 固定原配时</span>
      </div>
      <div class="entry">
        <input id="flow-request" v-model="text" maxlength="160" :disabled="blocked" autocomplete="off"
          placeholder="例如，北进口流量减少 15%" @input="invalidate">
        <button type="submit" :disabled="blocked || !text.trim()"><ScanSearch/>预览变化</button>
        <button type="button" class="run" :disabled="blocked || !preview" @click="submit('run')">
          <LoaderCircle v-if="state==='run'" class="spin"/><Play v-else/>{{ state==='run' ? '推演中' : '生成并对比' }}
        </button>
      </div>
      <p class="hint">周五 17:00–18:00，每次调整一个进口的机动车流量。西进口指从西侧驶入。省略时间时默认 17:30–17:40。</p>
      <div aria-live="polite">
        <div class="preview" v-if="preview">
          <b>{{ preview.label }} · {{ span(preview) }}</b>
          <span>计划发车 <strong>{{ preview.before }} → {{ preview.after }}</strong> 辆（{{ signed(preview.delta) }} 辆，{{ signed(preview.realized) }}%）</span>
          <span v-if="preview.realized!==preview.percent">已按整车取整</span>
        </div>
        <p v-if="state==='run'">正从 17:00 开始运行两组仿真。其他进口和行人的出发计划保持不变。</p>
        <p v-if="error" role="alert">{{ error }}</p>
      </div>
      <div v-if="result" class="clip">
        <div class="heading">
          <b>当前对比 · {{ span(result.plan) }} · {{ result.plan.label }} {{ signed(result.plan.realized) }}%</b>
        </div>
        <div class="switches">
          <div class="sides" aria-label="切换车流">
            <button type="button" v-for="(label,k) in names" :key="k" :aria-pressed="side===k"
              :disabled="blocked" @click="choose(k,minute)">{{ label }}</button>
          </div>
          <select aria-label="回放分钟" :value="minute" :disabled="blocked"
            @change="choose(side,Number(($event.target as HTMLSelectElement).value))">
            <option v-for="(_,i) in result.base.clips" :key="i" :value="i">
              {{ fmt(result.plan.start + i*60) }}–{{ fmt(result.plan.start + (i+1)*60) }}
            </option>
          </select>
        </div>
        <p class="hint">按分钟回放，切换车流保留当前时刻和视角。再次生成时仍以周五原车流为基准。</p>
      </div>
    </form>
    <div v-if="result" class="comparison">
      <table aria-label="完整时段对比">
        <thead><tr><th>{{ span(result.plan) }} 全时段</th><th>原车流</th><th>新车流</th><th>变化</th></tr></thead>
        <tbody>
          <tr v-for="row in metrics" :key="row.id" :data-metric="row.id">
            <th>{{ row.label }}</th><td>{{ row.a.toLocaleString('zh-CN') }}</td>
            <td>{{ row.b.toLocaleString('zh-CN') }}</td><td>{{ signed(row.b-row.a) }}</td>
          </tr>
        </tbody>
      </table>
      <p class="hint">入网只统计本时段计划发车的车辆。等待和排队统计各进口车速低于 0.1 m/s 的车辆，含时段开始前已入网的车。</p>
    </div>
  </section>
</template>

<style scoped>
.scenarios{display:grid;gap:var(--space);padding:var(--pad);margin-bottom:var(--space)}
.paired{grid-template-columns:minmax(0,1.1fr) minmax(395px,1fr)}
.heading,.entry,.switches,.sides,.preview,button{display:flex;align-items:center}
.heading,.entry,.switches,.preview{gap:.75em;flex-wrap:wrap}
.heading>span{color:#09725f;font-size:.9em;font-weight:600}
form,.comparison{min-width:0}
.entry{margin:.8em 0;display:grid;grid-template-columns:minmax(0,1fr) auto auto}
input,select,button{font:inherit;border:1px solid #cddde7;border-radius:9px;padding:.65em .83em;color:var(--text);min-width:0;background:white}
button{font-weight:650;gap:6px;justify-content:center;color:var(--accent)}
button:not(:disabled):hover{box-shadow:0 0 0 2px #0972ba30}
button:disabled{opacity:.55;cursor:default}
button svg{height:1.12em;width:1.12em}
button.run{background:var(--accent);color:white;border-color:transparent}
p{line-height:1.55;margin-top:.5em;overflow-wrap:anywhere}
.hint{font-size:.9em;color:var(--grey)}
.preview{background:#eef7fc;border-radius:9px;padding:.75em;margin-top:.75em;color:#0a5689}
.clip{border-top:1px solid var(--rule);padding-top:.85em;margin-top:.85em}
.switches{margin-top:.7em}
.sides{border-radius:10px;padding:3px;background:#eff4f7}
.sides button{border:none;color:var(--grey);background:transparent;padding:.52em .9em}
.sides [aria-pressed=true]{background:white;color:var(--accent);box-shadow:0 1px 4px #15365524}
table{width:100%;border-collapse:collapse;font-size:.92em;margin:0}
th,td{text-align:right;padding:.45em .3em;white-space:nowrap;border-bottom:1px solid var(--rule)}
th:first-child{text-align:left;padding-left:0}
tbody th{font-weight:500}
thead th{color:var(--grey)}
tr[data-metric=totalWait]{background:#edf6fc;font-weight:650}
[role=alert]{color:#a53e23}
.spin{animation:rotate 1s linear infinite}
@keyframes rotate{to{transform:rotate(360deg)}}
@media(max-width:1120px){.paired .entry{grid-template-columns:1fr 1fr}.paired .entry input{grid-column:1/-1}}
@media(max-width:890px){.paired{grid-template-columns:minmax(0,1fr)}}
@media(max-width:720px){.entry{grid-template-columns:1fr 1fr}.entry input{grid-column:1/-1}
  .scenarios{font-size:13px;grid-template-columns:minmax(0,1fr)}table{font-size:12px}th,td{padding:.55em .16em}th:first-child{white-space:normal}
  .sides button{padding:.57em .7em}.switches{gap:6px}select{padding:.62em .35em}}
</style>
