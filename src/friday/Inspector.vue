<script setup lang="ts">
import { computed } from 'vue'
import { CarFront, Footprints, LocateFixed, X } from 'lucide-vue-next'
import { clock, names } from '../survey/types'
import { bodies, turns, quality, junctionSeconds, type Visible } from './replay'
import { wheelbase, steerDegrees } from '../intersection/wheels'

const props = defineProps<{
  item: Visible
  time: number
  locked: boolean
  following: boolean
  opposite: boolean
}>()
defineEmits<{ close: []; follow: [] }>()
const a = computed(() => props.item.agent)
const p = computed(() => props.item.pose)
const walk = computed(() => a.value.body === 'walk')
const speed = computed(() => p.value.speed * (walk.value ? 1 : 3.6))
const title = computed(() => {
  const agent = a.value
  if (agent.body !== 'walk') {
    const source = !agent.filled ? '' : agent.src === 'C' ? '（统计分配）' : '（轨迹补判）'
    return names[agent.arm] + ' · ' + turns[agent.turn] + source
  }
  const leg = agent.legs.find((v) => v.start <= props.time && v.end >= props.time)
  if (!leg) {
    if (props.time < agent.legs[0].start) return '过街前 · 视频记录'
    if (props.time > agent.legs[agent.legs.length - 1].end) return '过街后 · 视频记录'
    return '交通岛 · 衔接路段'
  }
  const dir = names[leg.arm][0] + '侧'
  if (leg.kind === 'slip')
    return dir + '右转道 · ' + (leg.direction.endsWith('corner') ? '往交通岛' : '往人行道')
  const [from, to] = leg.direction.slice(2).split('') as (keyof typeof names)[]
  return dir + '横道 · ' + names[from][0] + '向' + names[to][0]
})
const state = computed(() => {
  const agent = a.value
  if (agent.body === 'walk') return p.value.speed > 0.18 ? '步行中' : '停留'
  if (agent.release !== null && props.time >= agent.release) {
    if (p.value.stopped)
      return agent.junctionEnd !== null && props.time < agent.junctionEnd ? '路口内停车（估计）' : '驶出后停车（估计）'
    return p.value.still ? '已过线 · 静止' : '已过线'
  }
  if (p.value.quality & quality.partialTrack) return '仅见局部轨迹'
  if (p.value.lane === 0) return agent.release === null ? '过线位置补估' : '已过线'
  const lane =
    agent.turn === 'right' && agent.lastLane === p.value.lane ? '右转道' : '第 ' + p.value.lane + ' 车道'
  if (p.value.stopped) {
    const inferred = agent.stopEstimated || (agent.gate !== null && props.time < agent.gate)
    return lane + (inferred ? ' · 停车估计' : ' · 停车')
  }
  if (p.value.still) return lane + ' · 静止'
  return lane + (p.value.speed < 0.5 ? ' · 缓行' : '')
})
const inside = computed(() => a.value.body === 'walk' ? 0 : junctionSeconds(a.value, props.time))
const steer = computed(() => {
  const agent = a.value
  if (agent.body === 'walk' || p.value.speed < 0.35) return '—'
  const degrees = steerDegrees(p.value.curvature, wheelbase(agent.body))
  return Math.abs(degrees) < 0.15 ? '0°' : (degrees > 0 ? '左 ' : '右 ') + Math.abs(degrees).toFixed(1) + '°'
})
const note = computed(() => {
  const flags = p.value.quality
  if (flags & quality.linkedOutlet) return flags & quality.interpolated ? '出口接续 · 插值' : '出口轨迹接续'
  if (flags & quality.estimatedCrosswalk) return '过街位置补估'
  if (flags & quality.interpolated) return '缺失帧插值'
  if (flags & quality.footway) return '过街前后轨迹'
  if (flags & quality.estimatedCrossing) return '过线时刻补估'
  if (flags & quality.partialTrack) return '过线记录缺失'
  if (flags & quality.adjustedBody) return '车身位置校正'
  return ''
})
const chart = computed(() => {
  const tr = props.item.track,
    k = props.item.pose.key
  const t = props.time - a.value.start
  const start = Math.max(0, t - 12)
  const span = Math.max(0.5, t - start)
  let first = k
  while (first > 0 && tr.time[first - 1] >= start) first--
  let peak = Math.max(walk.value ? 2 : 6, p.value.speed)
  for (let i = first; i <= k; i++) peak = Math.max(peak, tr.speed[i])
  const x = (time: number) => Math.max(0, Math.min(238, (238 * (time - start)) / span))
  const y = (v: number) => 32 - (v / peak) * 28
  const points = []
  for (let i = first; i <= k; i++) points.push(x(tr.time[i]).toFixed(1) + ',' + y(tr.speed[i]).toFixed(1))
  const last = x(t),
    value = y(p.value.speed)
  points.push(last + ',' + value)
  return { line: points.join(' '), last, value, seconds: Math.ceil(t - start) }
})
</script>

<template>
  <section class="inspect" :class="{ locked, opposite }" :data-id="a.id" aria-label="人车实时信息">
    <header>
      <span class="glyph"><Footprints v-if="walk" :size="18" /><CarFront v-else :size="19" /></span>
      <div>
        <b>{{ a.body === 'walk' ? '行人' : bodies[a.body] }}</b>
        <span class="serial">{{ a.id }}</span>
        <div class="route">{{ title }}</div>
      </div>
      <button v-if="locked" class="icon-btn close" aria-label="关闭人车详情" @click="$emit('close')">
        <X :size="18" />
      </button>
    </header>
    <div class="metrics">
      <div>
        速度 <small>{{ walk ? 'm/s' : 'km/h' }}</small> <strong>{{ speed.toFixed(walk ? 2 : 1) }}</strong>
      </div>
      <div>
        加速度 <small>m/s²</small> <strong>{{ p.accel === null ? '—' : p.accel.toFixed(2) }}</strong>
      </div>
    </div>
    <div class="readings">
      <div>
        <span>行进方位</span><b>{{ p.heading === null ? '—' : p.heading.toFixed(1) + '°' }}</b>
      </div>
      <div v-if="walk">
        <span>过街状态</span><b>{{ state }}</b>
      </div>
      <div v-else>
        <span>前轮转角估计</span><b>{{ steer }}</b>
      </div>
      <div>
        <span>东向 X</span><b>{{ p.east.toFixed(2) }} m</b>
      </div>
      <div>
        <span>北向 Y</span><b>{{ p.north.toFixed(2) }} m</b>
      </div>
    </div>
    <template v-if="locked">
      <div class="line" v-if="a.body !== 'walk'">
        <span>{{ state }}</span>
        <b v-if="inside > 0">路口内累计 {{ inside.toFixed(1) }} s</b>
        <b v-else-if="item.gap !== null">前车净距 {{ item.gap.toFixed(1) }} m</b>
        <b v-else-if="p.distance >= 0"
          >距{{ a.turn === 'right' ? '让行线' : '停止线' }} {{ p.distance.toFixed(1) }} m</b
        >
      </div>
      <div class="plot">
        <div class="line">
          <span>速度变化 · 近 {{ chart.seconds }} s</span><time>{{ clock(time) }}</time>
        </div>
        <svg viewBox="0 0 240 34" preserveAspectRatio="none" role="img" aria-label="速度变化曲线">
          <path d="M0 32H240M0 17H240M0 2H240" stroke="#e5edef" stroke-width="1" fill="none" />
          <polyline
            :points="chart.line"
            fill="none"
            stroke="#1687d4"
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
          />
          <circle :cx="chart.last" :cy="chart.value" r="2.3" fill="#1687d4" />
        </svg>
      </div>
      <div class="line bottom">
        <span :class="{ estimated: note }">{{ note || '视频轨迹估计' }}</span>
        <button class="follow" :aria-pressed="following" @click="$emit('follow')">
          <LocateFixed :size="15" />{{ following ? '取消跟随' : '跟随视角' }}
        </button>
      </div>
    </template>
    <div class="line hint" v-else>
      <span :class="{ estimated: note }">{{ note || '视频轨迹估计' }}</span><span>点击锁定</span>
    </div>
  </section>
</template>

<style scoped>
.inspect {
  position: absolute;
  z-index: 7;
  right: 2.25%;
  top: 2.5%;
  width: 286px;
  color: #272a2f;
  padding: 15px 16px;
  font-size: 13px;
  border: 1px solid #ede8df;
  border-radius: 16px;
  font-variant-numeric: tabular-nums;
  box-shadow:
    0 6px 22px -7px #61462230,
    0 1px 5px #382b1110;
  background: #fffefbf7;
  pointer-events: none;
  overflow: auto;
  max-height: calc(100% - 98px);
}
.inspect.opposite {
  left: 2.25%;
  right: auto;
}
.inspect.locked {
  pointer-events: auto;
  overscroll-behavior: contain;
}
header,
.line,
.follow,
.glyph {
  display: flex;
  align-items: center;
}
header {
  gap: 10px;
  font-size: 15px;
}
.glyph {
  background: #e8f5ff;
  color: #117aca;
  width: 33px;
  height: 33px;
  justify-content: center;
  border-radius: 10px;
  flex-shrink: 0;
}
.serial,
.line,
.route,
.readings span,
small {
  font-size: 12px;
  color: #626b76;
}
.serial {
  margin-left: 8px;
}
.route {
  margin-top: 3px;
}
.close {
  margin-left: auto;
  flex-shrink: 0;
  width: 28px;
  height: 30px;
}
.metrics,
.readings {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.metrics {
  padding: 10px 12px;
  margin: 13px 0;
  background: #edf7fe;
  border-radius: 11px;
  color: #22658c;
}
.metrics > div + div {
  padding-left: 15px;
  border-left: 1px solid #d5e8f3;
}
.metrics strong {
  display: block;
  font-size: 22px;
  line-height: 1.23;
  color: #086fb7;
  margin-top: 2px;
}
small {
  color: #407597;
  font-size: 11px;
}
.readings {
  gap: 9px 15px;
}
.readings b {
  display: block;
  margin-top: 2px;
  font-size: 14px;
}
.line {
  justify-content: space-between;
  gap: 6px;
  margin-top: 11px;
}
.line b {
  color: #323d48;
  font-weight: 550;
}
.plot {
  border-top: 1px solid #eee8dd;
  margin-top: 11px;
}
svg[role='img'] {
  display: block;
  margin: 5px 0 2px;
  height: 34px;
  width: 100%;
  overflow: visible;
}
.bottom,
.hint {
  color: #217555;
}
.hint > span + span {
  color: #1374b4;
}
.follow {
  background: #e7f4ff;
  color: #086fb7;
  font-weight: 600;
  border-radius: 8px;
  padding: 8px 10px;
  gap: 5px;
}
.follow[aria-pressed='true'] {
  background: #1389da;
  color: white;
}
.estimated {
  color: #91631c;
}
@media (max-width: 740px) {
  .inspect,
  .inspect.opposite {
    left: 3%;
    right: 3%;
    width: auto;
    max-height: 39%;
    padding: 11px 14px;
    top: 6px;
    font-size: 12px;
  }
  header {
    font-size: 14px;
  }
  .route {
    display: inline;
    margin-left: 6px;
  }
  .metrics {
    margin: 8px 0;
    padding: 7px 10px;
  }
  .metrics strong {
    display: inline-block;
    font-size: 17px;
    margin: 0 0 0 7px;
  }
  .readings {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    column-gap: 5px;
  }
  .readings b {
    font-size: 12px;
  }
  .readings span,
  .line,
  .route {
    font-size: 11px;
  }
  .line {
    margin-top: 7px;
  }
  .plot {
    display: none;
  }
}
@media (max-width: 395px) {
  .route {
    display: block;
    margin: 1px 0 0;
  }
  .metrics > div + div {
    padding-left: 7px;
  }
  .metrics strong {
    font-size: 15px;
    margin-left: 4px;
  }
}
</style>
