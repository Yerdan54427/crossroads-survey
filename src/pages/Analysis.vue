<script setup lang="ts">
import { computed, ref } from 'vue'
import { directions, names, fmt, num } from '../survey'
import { isSunday } from '../survey/homeReplay'
import { analysis } from '../survey/analysis'
import SurveyChart from '../components/SurveyChart.vue'
const tab = ref(0)
const dir = ref('')
const metrics = computed(() => {
  const { totals, longest, peak } = analysis.value
  return [
    ['car', isSunday.value ? '视频驶入量' : '上游驶入量', num(totals.volume), '辆'],
    ['gauge', '区间平均速度', fmt(totals.speed), 'km/h'],
    ['timer', isSunday.value ? '视频平均延误' : '平均估算延误', fmt(totals.delay), '秒/车'],
    ['queue', isSunday.value ? '模拟最长排队' : '视频最长排队', fmt(longest), '米'],
    peak === null ? ['camera', '行程样本数', num(totals.n), '辆'] : ['camera', '高峰 15 分钟', String(peak), '辆'],
    ['traffic', isSunday.value ? '转向覆盖率' : '原始转向覆盖率', totals.coverage, ''],
  ]
})
const cats = ['交通量', '车型', '转向', '车速', '排队长度', '延误与服务水平']
const charts = computed(() => [
  '每分钟交通量',
  '各进口驶入量',
  '车型组成',
  '各进口车型数量',
  isSunday.value ? '交叉口流向 · 已识别车辆' : '交叉口流向 · 含补全',
  isSunday.value ? '转向占比 · 含未知' : '转向占比 · 含掉头',
  isSunday.value ? '车速分布 · km/h' : '区间车速分布 · km/h',
  '各进口区间平均速度',
  isSunday.value ? '每分钟最大队列 · 模拟' : '每分钟最大队列 · 视频估计',
  isSunday.value ? '各进口最长队列 · 模拟' : '各进口最长队列 · 视频估计',
  isSunday.value ? '平均延误 · 视频驶入样本' : '平均估算延误与停车时长',
  isSunday.value ? '服务水平 · 全片原表' : '服务水平 · 按估算延误分级',
])
const notes = computed(() => {
  const data = analysis.value
  if (data.camera) return [
    '17:49 和 17:50 分别只覆盖 16.27 秒和 9 秒，按实际记录计数。高峰时段为 ' + data.peakLabel + '，仅比较视频完整的连续 15 分钟，每分钟滑动一次。',
    '以通过上游断面的车辆为准。车型与首页一致，分为小客车、面包车、货车和大客车。',
    '全路口有 2,839 辆保留原始转向，289 辆由轨迹或车道补判，205 辆按统计比例分配。图中包含补全和掉头，原始覆盖率只计补全前的记录。',
    '只统计两处均过线的车辆。东、西进口区间约 50 米，南进口 15 米，北进口 14 米。区间平均速度按总里程除以总用时计算，含停车时间。',
    '沿用首页的视频排队估计，每秒取样，按分钟保留停止线至最远车尾的最大距离。橙色区间缺测，不计为零。',
    '延误按配对车辆的行程时间减估计自由流时间计算，最低为零。停车时长与首页一致，按已过线车辆平均，包含过线前调查区间停车和过线后路口内的可见停车。A 至 F 以 10、20、35、55、80 秒/车为分界，分级仅供参考。',
  ]
  return [
    '仅统计视频驶入，未计入 650 辆空档推算。折线断开处无视频记录，带 * 的分钟仅覆盖部分时段。',
    null,
    '占比以全部驶入车辆为分母。流向图仅统计直行、左转和右转。',
    '以 50 米区间行程时间计算。最后一组包含 30 km/h 及以上车辆。',
    '周日无人工排队记录。按首页动画轨迹逐秒取样，包含空档推算车辆。',
    '平均延误按 879 条视频驶入行程计算。服务水平沿用原表 880 条行程的分级，含 1 条驶出记录。',
  ]
})
</script>
<template>
  <main class="analysis">
    <section class="metrics">
      <div v-for="[icon, title, value, unit] in metrics" :key="title" class="card stat">
        <span :class="['sprite', icon]" aria-hidden="true"></span>
        <span>{{ title }}<strong>{{ value }} <small>{{ unit }}</small></strong></span>
      </div>
    </section>
    <section class="card dashboards">
      <div class="heading wrap">
        <h2>{{ isSunday ? '周日晚高峰 · 运行分析' : '周五晚高峰 · 相机时间' }}</h2>
        <select v-model="dir" aria-label="图表进口">
          <option value="">全部进口</option>
          <option v-for="d in directions" :key="d" :value="d">{{ names[d] }}</option>
        </select>
      </div>
      <div v-if="analysis.camera" class="coverage">
        <span>17:00–18:00 · 有效视频 58 分 25 秒</span>
        <span class="gap">17:49:16.273–17:50:51 缺测约 95 秒</span>
        <span>全路口过停止线或让行线 {{ num(analysis.totals.released) }} 辆，配对 {{ num(analysis.totals.n) }} 辆</span>
      </div>
      <div class="tabs">
        <button v-for="(cat, i) in cats" :key="cat" :class="{ chosen: tab === i }" @click="tab = i">
          {{ cat }}
        </button>
      </div>
      <div class="charts" :key="String(isSunday)">
        <div v-for="k in [tab * 2, tab * 2 + 1]" :key="k">
          <h3>{{ charts[k] }}</h3>
          <SurveyChart :kind="k" :dir="dir" />
        </div>
      </div>
      <p v-if="notes[tab]" class="note">{{ notes[tab] }}</p>
    </section>
  </main>
</template>
<style scoped>
.coverage {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .5em 1.1em;
  margin-top: .7em;
  font-size: .87em;
  line-height: 1.5;
  color: #53616c;
}
.gap {
  padding: .24em .6em;
  border-radius: .4em;
  color: #8b490e;
  background: #fff0d6;
}
.metrics,
.charts {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1vw;
}
.stat {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.85em;
  white-space: nowrap;
  gap: 0.45em;
  padding: 1rem 0.4rem;
  text-align: left;
  color: #535f67;
}
.stat .sprite {
  width: clamp(26px, 3vw, 58px);
}
.stat strong {
  display: block;
  color: #252e36;
  font-size: 1.55em;
  margin-top: 0.18em;
}
.stat small {
  font-size: 0.56em;
  font-weight: 500;
}
.charts {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2rem;
}
.charts > div {
  min-width: 0;
}
.dashboards {
  margin-top: var(--gap);
}
@media (max-width: 1220px) {
  .metrics {
    grid-template-columns: repeat(3, 1fr);
  }
}
@media (max-width: 800px) {
  .charts {
    grid-template-columns: 1fr;
  }
  .metrics {
    grid-template-columns: repeat(2, 1fr);
    gap: 9px;
  }
  .stat strong {
    font-size: 1.36em;
  }
}
</style>
