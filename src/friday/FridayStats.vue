<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, LocateFixed, X } from 'lucide-vue-next'
import { clock, names, type Direction } from '../survey/types'
import { friday } from './source'
import { bodies, turns, inGap, stopSummary, type Frame, type Motor } from './replay'

const props = defineProps<{
  time: number
  selected: Direction | null
  frame: Frame
  countdown: string
}>()
defineEmits<{ close: []; resume: []; follow: []; info: []; select: [dir: Direction] }>()
const missing = computed(() => inGap(friday, props.time))
// At the last/first refresh of a clip, truncated stop intervals can
// leave all four queues empty even with vehicles still on screen.
const queueUnavailable = computed(() => {
  if (missing.value) return true
  const nearEdge = Math.min(
    Math.abs(props.time - friday.gap.start),
    Math.abs(props.time - friday.gap.end),
    3600 - props.time,
  ) < 0.5
  return nearEdge && props.frame.queues.every(q => q.n === 0)
})
const partialMinute = computed(() => props.time < 60 ||
  (props.time >= friday.gap.start && props.time < friday.gap.end + 60))
const cars = friday.agents.filter((a): a is Motor => a.body !== 'walk')
const incoming = computed(() => cars.filter((a) => !props.selected || a.arm === props.selected))
const seen = computed(() => incoming.value.filter((a) => a.gate !== null && a.gate <= props.time))
const recent = computed(() => seen.value.filter((a) => a.gate !== null && a.gate > props.time - 60).length)
const stops = computed(() => stopSummary(incoming.value, props.time))
const queues = computed(() => props.frame.queues.filter((q) => !props.selected || props.selected === q.dir))
const scale = computed(() => Math.max(50, ...queues.value.map((q) => Math.ceil(q.m / 50) * 50)))
const distribution = computed(() =>
  Object.entries(bodies).map(([body, name]) => ({
    name,
    n: seen.value.filter((a) => a.body === body).length,
  })),
)
const byTurn = computed(() =>
  Object.entries(turns).map(([turn, name]) => ({
    name,
    n: seen.value.filter((a) => a.turn === turn).length,
  })),
)
const lanes = {
  E: '7 条主进口道 · 1 条独立右转道',
  W: '5 条主进口道 · 1 条独立右转道',
  N: '4 条主进口道 · 1 条独立右转道',
  S: '5 条主进口道 · 1 条独立右转道',
}
</script>

<template>
  <div class="friday-stats">
    <div class="heading">
      <h2>{{ selected ? names[selected] : '全路口' }} · {{ clock(time) }}</h2>
      <button class="icon-btn" aria-label="返回全景" @click="$emit('close')"><X /></button>
    </div>
    <div v-if="selected" class="subline">{{ lanes[selected] }}<br />{{ missing ? '主路信号缺测' : '主路拟合信号 · ' + countdown }}</div>
    <div v-if="missing" class="gap-summary">
      <b>相机缺测约 95 秒</b> · 17:49:16.273–17:50:51
      <p>累计值保留至缺测前。当前车流、排队和信号未知。</p>
      <button class="link" @click="$emit('resume')">跳至 17:50:51 继续查看 →</button>
    </div>
    <p v-else-if="time >= friday.gap.end" class="gap-summary">累计值仅含有视频的时段，已排除约 95 秒缺测。</p>
    <h3>相机时间 · 上游断面</h3>
    <div class="metrics">
      <div>
        累计过线<strong>{{ seen.length }} <small>辆</small></strong>
      </div>
      <div>
        近 60 秒<strong v-if="partialMinute" class="partial">{{ time < 60 ? '不足 60 秒' : '含缺测' }}</strong>
        <strong v-else>{{ recent }} <small>辆</small></strong>
      </div>
    </div>
    <div class="heading">
      <h3>视频排队估计</h3>
      <button v-if="selected && !queueUnavailable" class="link" :disabled="!queues[0]?.n" @click="$emit('follow')">
        <LocateFixed :size="15" />查看队尾
      </button>
    </div>
    <button
      v-for="q in queues"
      :key="q.dir"
      class="row"
      :aria-label="names[q.dir] + '排队'"
      @click="$emit('select', q.dir)"
    >
      <span>{{ names[q.dir] }}</span>
      <template v-if="queueUnavailable"><span>{{ missing ? '缺测' : '片段边界' }}</span><b>—</b></template>
      <template v-else>
        <span>{{ q.n }} 辆</span><b>{{ q.m.toFixed(1) }} m</b>
        <i><em :style="{ width: (q.m / scale) * 100 + '%' }" /></i>
      </template>
    </button>
    <div v-if="!queueUnavailable" class="axis">
      <span>0 m</span><span>{{ scale / 2 }} m</span><span>{{ scale }} m</span>
    </div>
    <p v-if="!queueUnavailable">按视频可见的停车车辆估算至最远车尾。缺少停车记录时，要求速度连续至少 1 秒低于 0.5 m/s，并核对位移。</p>
    <p v-else-if="!missing">片段边界的连续停车记录不足，暂不显示排队估计。</p>
    <div class="pair">
      累计过停止线或让行线 <b>{{ stops.count }} 辆</b>
    </div>
    <div class="pair">
      过线车辆可见平均停车时长 <b>{{ stops.count ? stops.average.toFixed(1) + ' s' : '—' }}</b>
    </div>
    <div class="pair">
      路口内累计停车 <b>{{ stops.inside.toFixed(1) }} s</b>
    </div>
    <div v-if="!selected" class="pair">
      当前可见轨迹 <b v-if="missing">缺测</b><b v-else>{{ frame.cars }} 辆 · {{ frame.people }} 人</b>
    </div>
    <p>平均时长包含过线前的调查区间停车和过线后至驶出路口的可见停车。路口内累计值为各车截至当前的停车秒数之和，不计入进口排队。</p>
    <h3>车型与转向 · 含补全</h3>
    <div class="distributions">
      <div v-for="item in [...distribution, ...byTurn]" :key="item.name" class="pair">
        {{ item.name }}<b>{{ item.n }}</b>
      </div>
    </div>
    <p>
      累计过线中，{{ seen.filter((v) => v.filled && v.src === 'B').length }} 辆由轨迹或车道补判转向，{{
        seen.filter((v) => v.src === 'C').length
      }}
      辆按统计分配。
    </p>
    <p>「成果分析」使用同一相机时间轴，区间延误与停车时长分别统计。</p>
    <button class="explain" @click="$emit('info')">周五视频轨迹说明 <ArrowRight :size="16" /></button>
  </div>
</template>

<style scoped>
.friday-stats {
  font-variant-numeric: tabular-nums;
  color: #272a2f;
}
h2 {
  font-size: 1.27em;
}
h3 {
  margin: 1em 0 0.5em;
  font-size: 1.01em;
}
.subline,
p,
.axis {
  font-size: 0.88em;
  line-height: 1.55;
  color: #60656e;
}
p {
  margin: 0.6em 0;
}
.heading .link,
.explain {
  display: flex;
  align-items: center;
  gap: 0.32em;
  color: #0879c6;
  font-weight: 600;
}
.heading .link:disabled {
  opacity: 0.45;
  cursor: default;
}
.metrics,
.distributions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4em 1em;
}
.metrics > div {
  border-radius: 12px;
  background: #edf8ff;
  color: #3675a3;
  padding: 0.76em 1em;
}
.metrics > div + div {
  background: #fff6dd;
  color: #976821;
}
strong {
  display: block;
  font-size: 1.8em;
}
small {
  font-size: 0.55em;
}
.row {
  display: grid;
  width: 100%;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 0.25em;
  text-align: right;
  margin: 0.75em 0;
}
.row span:first-child {
  text-align: left;
}
.row:hover {
  color: #0879c6;
}
.row i {
  display: block;
  grid-column: 1/-1;
  background: #edf0f1;
  height: 5px;
  border-radius: 6px;
}
.row em {
  display: block;
  background: #69b37b;
  height: 100%;
  border-radius: 6px;
}
.axis,
.pair {
  display: flex;
  justify-content: space-between;
}
.pair {
  margin-top: 0.3em;
  font-size: 0.95em;
}
.distributions .pair {
  border-bottom: 1px solid #edf1f0;
  padding-bottom: 0.35em;
}
.explain {
  padding: 0.75em 1em;
  background: #edf8ff;
  width: 100%;
  justify-content: center;
  border-radius: 10px;
  margin-top: 1em;
}
.gap-summary {
  background: #fff3dc;
  color: #87450d;
  padding: .75em;
  border-radius: 10px;
  font-size: .9em;
  margin-top: .7em;
}
.gap-summary p { font-size: 1em; color: inherit; }
.partial { font-size: 1.12em; line-height: 2; }
</style>
