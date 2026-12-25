<script setup lang="ts">
import { ref } from 'vue'
import { Maximize, Minimize, CircleHelp } from 'lucide-vue-next'

import { pendingPage, pageFailed } from './router'
import { isSunday, selectSunday, loadingSunday, sundayError } from './survey/day'
import Dialog from './components/Dialog.vue'
import DownloadData from './components/DownloadData.vue'
const sumoUrl = import.meta.env.MODE === 'offline' ? './public/sumo-3d.html' : './sumo-3d.html'
const help = ref(false)
const full = ref(false)
document.addEventListener('fullscreenchange', () => (full.value = !!document.fullscreenElement))
async function toggleFull() {
  if (document.fullscreenElement) await document.exitFullscreen()
  else await document.documentElement.requestFullscreen()
}
</script>
<template>
  <div class="shell" :class="{ 'home-shell': $route.path === '/', 'dated-shell': $route.path === '/' || $route.path === '/analysis', 'control-shell': $route.path === '/control' }">
    <header v-if="$route.matched.length" class="topbar card">
      <RouterLink class="brand" to="/">
        <i class="sprite traffic"></i>
        <div>
          <h1>十字路口交通调查</h1>
          <small v-if="$route.path === '/control'">公常路 × 光侨路 · SUMO 仿真</small>
          <small v-else>公常路 × 光侨路 · {{ isSunday ? '周日' : '周五' }} 17:00–18:00</small>
        </div>
      </RouterLink>
      <div v-if="$route.path === '/' || $route.path === '/analysis'" class="day-switch" role="group" aria-label="调查日期">
        <button :aria-pressed="!isSunday" :disabled="loadingSunday" :title="$route.path === '/' ? '周五 · L5 视频轨迹复现' : '12 月 11 日 · 周五'" @click="isSunday = false">周五</button>
        <button :aria-pressed="isSunday" title="12 月 6 日 · 周日" @click="selectSunday" :disabled="loadingSunday">{{ loadingSunday ? '加载中' : sundayError ? '重试周日' : '周日' }}</button>
      </div>
      <nav aria-label="主导航">
        <RouterLink to="/">首页</RouterLink>
        <RouterLink to="/control">智能配时</RouterLink>
        <RouterLink to="/analysis">成果分析</RouterLink>
        <a :href="sumoUrl" target="_blank" rel="noopener" title="在新标签页打开 SUMO 3D">SUMO 3D</a>
        <DownloadData />
      </nav>
      <div class="utilities">
        <button class="icon-btn" title="使用说明" aria-label="使用说明" @click="help = true">
          <CircleHelp />
        </button>
        <button class="icon-btn fullscreen" title="切换全屏" aria-label="切换全屏" @click="toggleFull">
          <Minimize v-if="full" /><Maximize v-else />
        </button>
      </div>
    </header>
    <p v-if="pageFailed" class="load-message" role="alert">页面加载失败，请刷新后重试。</p>
    <p v-else-if="pendingPage" class="load-message" role="status">正在加载{{ pendingPage }}…</p>
    <RouterView v-slot="{ Component }">
      <KeepAlive include="Home"><component :is="Component" /></KeepAlive>
    </RouterView>
    <Dialog v-if="help && $route.path === '/control'" title="智能配时怎么用" @close="help = false">
      <p>本页汇集 13 条历史指令，相关 SUMO 场景已预计算，可离线回放。部分示例保留原配时，用于对比优化前后在同一需求下的效果。西进口增流示例中额外的原始车流是增流前的数据，原始坐标和灯态包含预热阶段。其余 12 条按逐秒进度、路网和相位还原，时间显示为预热后的分秒。</p>
      <p>暂停切换会保留当前时间与视角，点击时间可跳转，滚轮缩放，拖动旋转。</p>
      <p>页面下方可查看决策和排队，并导出结果。</p>
    </Dialog>
    <Dialog v-else-if="help && $route.path === '/' && !isSunday" title="周五视频复现怎么用" @close="help = false">
      <p>拖动旋转路口，滚轮缩放。点击进口查看该方向的排队和停车时长，点“查看队尾”跟随队尾，按 Esc 返回全景。</p>
      <p>悬停查看车辆或行人的速度、加速度和位置。点击锁定，选择“跟随视角”放大跟随。按 Esc 或点空白处解除锁定。</p>
      <p>拖动时间轴或输入相机时间跳转。时间轴的橙色缺测段约 95 秒，点击 L5B 可跳至 17:50:51。切换周日会保留当前时刻和倍速。</p>
      <p>右下角方框按钮切换长引道全景与 R2 三维场景。点击底部“相机时间”查看视频识别、转向补全和信号拟合说明，也可以从那里跳到行人过街片段。首页使用周五 L5 重新识别的数据，「下载数据」提供对应的精简版和完整版，周五成果分析与首页使用同一相机时间轴。</p>
    </Dialog>
    <Dialog v-else-if="help && $route.path === '/analysis' && !isSunday" title="周五成果分析" @close="help = false">
      <p>顶部六项指标汇总全路口。选择进口可以筛选下方图表。橙色区间没有视频，图表保留两端有记录的部分，不补车。</p>
      <p>流量、车型和转向只看上游断面。区间速度和估算延误只用同一车辆在相机时段内先后通过上游断面和停止线或让行线的行程。</p>
      <p>排队按首页视频轨迹逐秒估计。停车时长包含过线前调查区间停车和过线后路口内的可见停车。区间延误只计算到停止线或让行线。</p>
    </Dialog>
    <Dialog v-else-if="help" title="使用说明" @close="help = false">
      <p>
        滚动鼠标滚轮缩放，按住左键横向拖动来旋转路口。点击进口名称查看该方向的排队长度和车辆延误，按 Esc
        返回全景。
      </p>
      <p>
        首页和成果分析共用周五、周日选择。首页切换日期时保留当前时间、倍速和视角。拖动时间轴或输入时间跳转，周五的 L5B 标记和周日的
        L1、L2、L3 色条可直接定位片段。
      </p>
      <p>
        周日蓝色区间按视频记录拟合，橙色空档按相邻信号周期推算。累计驶入会分列两部分，视频车速、视频延误、车型和转向统计只用视频驶入记录。排队、密度和停车延误根据模拟轨迹计算。
      </p>
      <p>
        信号灯按 12 月 6
        日配时分别校时，依次放行西、东、南、北。屏幕车队、行人和缺失轨迹为模拟。南侧两段行人配时已按复核方向互换。
      </p>
      <p>
        「下载数据」提供周五路口三维复现数据。周日原表可在首页「周日拟合说明」中查看。
      </p>
    </Dialog>
  </div>
</template>
<style scoped>
.load-message {
  position: fixed;
  z-index: 1000;
  top: 15%;
  left: 50%;
  transform: translateX(-50%);
  padding: 0.65rem 1rem;
  border-radius: 0.8rem;
  background: #fffefa;
  box-shadow: 0 2px 12px #264e6a26;
  pointer-events: none;
}
.control-shell.shell { width: min(96vw, 1690px); padding-block: clamp(12px, 2.1vh, 24px); }
@media (min-width: 741px) and (max-width: 970px) {
  .topbar nav a { font-size: 13px; padding-inline: 0.5em; }
  .dated-shell .brand small { letter-spacing: 0; font-size: 10px; }
  .dated-shell .brand h1 { font-size: 17px; }
  .dated-shell .traffic { display: none; }
}
@media (max-width: 450px) {
  .topbar nav a { font-size: 12px; padding-inline: 3px; }
}
.day-switch {
  display: flex;
  padding: 3px;
  border-radius: 0.75rem;
  background: #eaf2f6;
  color: #506476;
  flex-shrink: 0;
}
.day-switch button {
  font-size: 0.95rem;
  font-weight: 600;
  border-radius: 0.57rem;
  padding: 0.5em 1.08em;
}
.day-switch [aria-pressed='true'] {
  background: white;
  box-shadow: 0 1px 4px #264e6a26;
  color: #086dae;
}
@media (max-width: 850px) {
  .day-switch button {
    padding: 0.5em 0.75em;
  }
}
@media (max-width: 740px) {
  .dated-shell .topbar {
    display: grid;
    grid-template-columns: 1fr auto auto;
    gap: 8px;
  }
  .dated-shell .day-switch {
    grid-column: 2 / 4;
  }
  .dated-shell nav {
    grid-column: 1 / 3;
    grid-row: 2;
  }
  .dated-shell .utilities {
    grid-column: 3;
    grid-row: 2;
    padding-left: 0;
  }
}
@media (max-width: 440px) {
  .day-switch {
    margin-left: auto;
  }
  .day-switch button {
    padding: 0.54em 0.64em;
  }
  .dated-shell .brand small {
    letter-spacing: 0;
  }
}
@media (max-width: 380px) {
  .dated-shell .traffic {
    display: none;
  }
  .dated-shell .topbar {
    gap: 6px;
  }
}
@media (max-width: 360px) {
  .dated-shell .topbar nav {
    gap: 2px;
  }
  .dated-shell .topbar nav :is(a, .download-data) {
    font-size: 11px;
    padding-inline: 1px;
  }
}
</style>
