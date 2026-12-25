<script setup lang="ts">
import Dialog from '../components/Dialog.vue'
import { CarFront, Footprints } from 'lucide-vue-next'
import { friday } from './source'
const r = friday.report
const entries = friday.agents.filter(a => a.body !== 'walk' && a.gate !== null)
const inferred = entries.filter(a => a.body !== 'walk' && a.filled && a.src === 'B').length
const allocated = entries.filter(a => a.body !== 'walk' && a.src === 'C').length
defineEmits<{ close: []; example: [id: string, t: number] }>()
</script>

<template>
  <Dialog title="周五视频轨迹复现" @close="$emit('close')">
    <p>悬停查看人车数据，点击锁定后可跟随。拖动时间轴或调整倍速，数据和车轮会跟着画面一起变化。</p>
    <div class="examples">
      <button class="primary" @click="$emit('example', 'L5A-V000264', 44)">
        <CarFront :size="17" />看车辆左转 · 17:00:44
      </button>
      <button class="primary" @click="$emit('example', 'L5A-P000153', 11)">
        <Footprints :size="17" />看行人过街 · 17:00:11
      </button>
      <button class="primary" @click="$emit('example', 'L5A-V008262', 2191)">
        <CarFront :size="17" />看路口内停车 · 17:36:31
      </button>
    </div>
    <p>
      <b>复现局限</b>　遮挡、识别换号和坐标误差可能造成画面中的车身重叠、人车速度忽快忽慢。
      画面重叠不能证明现场发生碰撞。无法可靠接续时，轨迹在最后一次观测处结束。
    </p>
    <p>
      <b>相机时间</b>　按原片创建时间推算，L5A 从片内第 54 秒开始回放，L5B 于 17:50:51 开始。
      17:49:16.273–17:50:51 缺少视频，约 95 秒。缺测期间不补车、不推算信号，累计统计只覆盖有视频的 58 分 25 秒。相机时间未经现场校时。
    </p>
    <p>
      <b>视频记录</b>　上游驶入 {{ r.entries.toLocaleString() }} 辆，路口过线
      {{ r.releases.toLocaleString() }} 辆，两处配对 {{ r.linked.toLocaleString() }} 辆。上游有 {{ inferred }}
      条转向由轨迹或车道补判，{{ allocated }} 条按比例分配。
    </p>
    <p>
      <b>轨迹接续</b>　按车型、颜色、时间、位置和方向自动匹配 {{ r.linkCandidates }} 段出口记录， 其中
      {{ r.links }} 段接回原车。另有 {{ r.exitMatches }} 条过线时刻由位置补估。两者均未增加过线计数。
      {{ r.people }} 个行人标识涉及 {{ r.main }} 段主路过街和 {{ r.slip }} 段右转道过街。
      {{ r.longerWalks }} 段行人轨迹找回了过街前或过街后的记录。
    </p>
    <p>
      <b>停车与礼让</b>　过线前优先采用识别表中的停车记录。过线后依据持续低速和位移估计路口内停车，计入停车时长，排队只看进口侧。右转独立通行、礼让行人，没有单独的右转信号灯。
    </p>
    <p>
      <b>读数与画面</b>　位置是相对标定原点的东、北坐标，校核误差约 {{ r.checkError }} 米。
      方位从正北顺时针算。行驶时显示视频估计速度，加速度按约一秒内的速度变化估算。车辆静止时两项均显示为零。
      前轮转角、车身尺寸和颜色仅供示意。信号由视频和调查方案拟合。
    </p>
  </Dialog>
</template>
<style scoped>
p {
  line-height: 1.62;
  font-size: 0.93em;
}
.examples {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 1em 0;
}
button {
  font-size: 0.89em;
  gap: 0.4em;
}
</style>
