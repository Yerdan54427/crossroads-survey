<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Download, Upload, Pause, Play, SkipBack, SkipForward, Plus, Minus, RotateCcw } from 'lucide-vue-next'
import IntersectionView from '../intersection/IntersectionView.vue'
import type { Light } from '../intersection/frame'
import { bearings } from '../survey/types'
import { saveFile } from '../download'
import { cn } from './replay'
import { readRecording } from './friday'
import ScenarioPanel from './ScenarioPanel.vue'
import sampleUrl from './friday-60.json.gz?url&inline'

const props = defineProps<{ local: boolean; active: boolean }>()
const scenario = ref<InstanceType<typeof ScenarioPanel>>()
const working = ref(false)
const view = ref<InstanceType<typeof IntersectionView>>()
const input = ref<HTMLInputElement>(), labels = ref<HTMLElement>()
const data = shallowRef<Awaited<ReturnType<typeof readRecording>>>()
const time = ref(0), speed = ref(1), playing = ref(false), following = ref(false)
const selected = ref<number | null>(null), message = ref(''), missing = ref(false), busy = ref(false)
const origin = ref('周五原配时')
const frame = computed(() => data.value?.at(time.value, selected.value))
const item = computed(() => frame.value?.visible.find(v => v.index === selected.value))
const raw = computed(() => data.value?.replay.frames[Math.floor((time.value - data.value.start) * 2)])
const signal: Record<Light,string> = { red: '红', amber: '黄', green: '绿' }
const body = { walk:'行人', car:'小客车', truck:'货车', bus:'公交车', van:'面包车' }
const n = (v: number) => String(v).padStart(2, '0')
function clock(t: number) {
  const s = Math.floor(t * 2) / 2
  return n(17+Math.floor(s/3600))+':'+n(Math.floor(s/60)%60)+':'+n(Math.floor(s%60))+(s%1 ? '.5' : '.0')
}
function permissions(dir: typeof bearings[number], island: boolean) {
  const lights = frame.value!.lights![dir]
  return island ? [lights.walkInFromRefuge, lights.walkOutFromRefuge] : [lights.walkIn, lights.walkOut]
}
let renderer: ReturnType<InstanceType<typeof IntersectionView>['initialize']> | undefined
let observer: ResizeObserver | undefined
let raf = 0, last = 0, until = 0, disposed = false
function draw(now: number) {
  raf = 0
  const dt = Math.min((now-last)/1000, 0.2)
  last = now
  if (playing.value && data.value) {
    time.value = Math.min(data.value.end, time.value + dt * speed.value)
    if (time.value >= data.value.end) playing.value = false
  }
  if (!item.value) following.value = false
  if (frame.value) renderer?.render(frame.value, dt, { index:selected.value, follow:following.value })
  if (playing.value || now < until) raf = requestAnimationFrame(draw)
}
function refresh(ms = 0) {
  until = Math.max(until, performance.now()+ms)
  if (!raf && !disposed) raf = requestAnimationFrame(draw)
}
function seek(t: number) {
  if (!data.value) return
  playing.value = false
  time.value = Math.min(data.value.end,Math.max(data.value.start,t))
  renderer?.clearBlur()
  refresh(300)
}
function toggle() {
  if (!data.value) return
  if (time.value === data.value.end) seek(data.value.start)
  playing.value = !playing.value
  last = performance.now()
  refresh()
}
function key(e: KeyboardEvent) {
  if (!props.active) return
  if (/INPUT|SELECT|BUTTON|A|TEXTAREA/.test((e.target as HTMLElement)?.tagName) || document.querySelector('dialog[open]')) return
  if (!['Space','ArrowLeft','ArrowRight'].includes(e.code)) return
  e.preventDefault()
  if (e.code === 'Space') toggle()
  else seek(time.value + (e.code === 'ArrowLeft' ? -5 : 5))
}
function reset() {
  selected.value = null
  following.value = false
  renderer?.select(null)
  renderer?.reset()
  renderer?.zoom(1.85)
  refresh(850)
}
function focus(d: typeof bearings[number]) {
  following.value = false
  renderer?.select(d)
  refresh(850)
}
let drag: { x:number; y:number; last:number } | null = null
function down(e: PointerEvent) {
  if (e.button !== 0) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag = { x:e.clientX, y:e.clientY, last:e.clientX }
}
function move(e: PointerEvent) {
  if (!drag || !e.buttons) return
  renderer?.turn((drag.last - e.clientX)*0.008)
  drag.last = e.clientX
  refresh(600)
}
function up(e: PointerEvent) {
  if (drag && frame.value && Math.hypot(e.clientX-drag.x, e.clientY-drag.y)<5) {
    selected.value = renderer?.hit(frame.value,e.clientX,e.clientY,e.pointerType==='touch') ?? null
    following.value = false
    refresh(500)
  }
  drag = null
}
function zoom(factor: number) { renderer?.zoom(factor); refresh(650) }

watch(() => props.active, active => {
  if (!active) playing.value = false
  else refresh(500)
})
function display(next: Awaited<ReturnType<typeof readRecording>>, title: string, sync: boolean) {
  const offset = sync && data.value ? time.value - data.value.start : 0
  playing.value = false
  selected.value = null
  following.value = false
  data.value = next
  origin.value = title
  message.value = ''
  if (!sync) reset()
  seek(next.start + offset)
}
async function load(file?: File) {
  busy.value = true
  playing.value = false
  message.value = ''
  try {
    const next = await readRecording(file ?? await (await fetch(sampleUrl)).blob())
    if (disposed) return
    scenario.value?.clear()
    display(next, file ? file.name : '周五原配时', false)
  } catch (error) {
    const reason = error instanceof SyntaxError ? '不是有效的回放 JSON' :
      error instanceof TypeError ? '请检查文件内容及压缩格式' : (error as Error).message
    message.value = '载入失败，'+reason+(data.value ? '。已保留上一次回放。' : '。')
  } finally {
    busy.value = false
    if (input.value) input.value.value = ''
  }
}
function download() {
  const variant = origin.value.startsWith('新车流 · ') ? 'changed-' : ''
  if (data.value) saveFile('friday-l5-'+variant+data.value.start+'s.replay.json',
    new Blob([JSON.stringify(data.value.replay)],{type:'application/json'}))
}
onMounted(() => {
  window.addEventListener('keydown',key)
  try {
    renderer = view.value!.initialize(Array.from(labels.value!.children) as HTMLElement[])
    observer = new ResizeObserver(() => { renderer?.resize(); refresh(350) })
    observer.observe(view.value!.surface!)
  } catch { missing.value = true }
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown',key)
  observer?.disconnect()
  cancelAnimationFrame(raf)
})
</script>

<template>
  <div>
    <ScenarioPanel v-if="local" ref="scenario" :loading="busy" @working="working=$event" @clip="display"/>
  <div class="workspace friday-control">
    <section class="card scene" aria-label="周五短回放">
      <header class="scene-head">
        <h2>周五 L5 <span class="source">SUMO 仿真</span></h2>
        <div class="live" v-if="data"><b v-if="local">{{ clock(time) }}　</b>片段共 <b>{{ data.vehicles }}</b> 辆车、<b>{{ data.people }}</b> 名行人</div>
      </header>
      <div class="surface">
        <IntersectionView ref="view" view="classic" class="road" description="周五 SUMO 人车与信号回放"
          @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="drag=null"
          @wheel.prevent="zoom(Math.exp(Math.max(-0.5,Math.min(0.5,-$event.deltaY*.002))))"/>
        <div ref="labels" v-show="!missing && !following" class="signs">
          <button v-for="d in bearings" :key="d" @click="focus(d)">{{ cn[d] }}进口</button>
        </div>
        <div class="tools" v-if="!missing">
          <button aria-label="放大" @click="zoom(1.2)"><Plus/></button>
          <button aria-label="缩小" @click="zoom(0.83)"><Minus/></button>
          <button aria-label="重置视角" @click="reset"><RotateCcw/></button>
        </div>
        <p class="notice" v-if="missing">浏览器无法启动 WebGL 2，仍可查看各时刻的信号。</p>
        <small v-else>拖动旋转，滚轮缩放，点击人或车查看详情</small>
      </div>
      <div class="deck" v-if="data">
        <div class="transport">
          <button aria-label="后退 5 秒" @click="seek(time-5)"><SkipBack/></button>
          <button class="play" :aria-label="playing?'暂停':'播放'" @click="toggle"><Pause v-if="playing"/><Play v-else/></button>
          <button aria-label="前进 5 秒" @click="seek(time+5)"><SkipForward/></button>
          <strong>{{ clock(time) }}</strong><span>/ {{ clock(data.end) }}</span>
          <select v-model.number="speed" aria-label="倍速"><option v-for="v in [.5,1,2,4,8]" :key="v" :value="v">{{ v }}×</option></select>
        </div>
        <input type="range" aria-label="周五回放进度" :min="data.start" :max="data.end" :value="time" step="0.5"
          @input="seek(Number(($event.target as HTMLInputElement).value))">
      </div>
    </section>
    <aside>
      <section class="card panel">
        <h2>回放文件</h2>
        <p class="filename">{{ origin }}</p>
        <div class="export">
          <button :disabled="busy || working" @click="input?.click()"><Upload/>导入回放</button>
          <button :disabled="!data || busy" @click="download"><Download/>下载回放</button>
          <input ref="input" type="file" hidden accept=".json,.gz" aria-label="选择周五回放文件"
            @change="load(($event.target as HTMLInputElement).files?.[0])">
        </div>
        <p class="tip">支持周五 L5 的 JSON 或 JSON.GZ 短回放，最长 60 秒。文件只在本机读取。</p>
        <p class="tip" v-if="!local">生成新车流，请在项目目录双击「启动周五车流推演.cmd」。</p>
        <button class="restore" v-if="origin!=='周五原配时' || message" :disabled="busy || working" @click="load()">恢复原配时样例</button>
        <p v-if="message" role="alert">{{ message }}</p>
      </section>
      <section v-if="frame?.lights" class="card panel">
        <h2>当前信号</h2>
        <table aria-label="分向信号">
          <thead><tr><th>方向</th><th>左转</th><th>直行</th><th>路缘出发</th><th>岛侧出发</th></tr></thead>
          <tbody><tr v-for="dir in bearings" :key="dir" :data-arm="dir">
            <th>{{ cn[dir] }}</th>
            <td v-for="k in (['left','straight'] as const)" :key="k" :class="frame.lights[dir][k]">{{ signal[frame.lights[dir][k]] }}</td>
            <td v-for="island in [false,true]" :key="Number(island)">
              <span v-for="(open,i) in permissions(dir,island)" :key="i" :class="{green:open}">{{ open ? '通行' : '等候' }}</span>
            </td>
          </tr></tbody>
        </table>
        <p class="tip">行人灯每格从左到右分别对应进口侧、出口侧半幅。右转车辆走独立通道，礼让行人。</p>
        <details><summary>实放灯态（41 位）</summary><code>{{ raw?.tlsState }}</code></details>
      </section>
      <section v-if="item" class="card panel">
        <h2>{{ body[item.agent.body] }}</h2>
        <p>{{ item.agent.id }}　{{ item.lane ?? '步行区' }}</p>
        <p>速度 {{ item.pose.speed.toFixed(2) }} m/s　加速度 {{ item.acceleration==null?'—':item.acceleration.toFixed(2)+' m/s²' }}</p>
        <button class="restore" @click="following=!following;refresh(850)">{{ following?'取消跟随':'跟随对象' }}</button>
      </section>
    </aside>
  </div>
  </div>
</template>

<style scoped src="../styles/control.css"></style>
<style scoped>
.surface{position:relative;flex:1;min-height:370px;overflow:hidden;background:radial-gradient(#fffdf4,#fbf1dc)}
.road{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
.road:active{cursor:grabbing}
.signs button,.tools,small,.notice{position:absolute;background:#ffffffec;box-shadow:0 2px 9px #15365520;border-radius:10px}
.signs button{top:0;left:0;padding:6px 10px;color:var(--text);font-size:13px}
.tools{right:12px;top:40%;display:grid}
.tools button{height:36px;width:36px;color:var(--grey)}
small{left:10px;bottom:9px;padding:5px 10px;color:var(--grey)}
.notice{inset:45% 5% auto;padding:16px;text-align:center}
.deck input{width:100%;margin:14px 0 0;accent-color:var(--accent);cursor:pointer}
.transport select{margin-left:auto}
.panel{padding:var(--pad);overflow-wrap:anywhere}
.panel h2{margin-bottom:12px}
.panel p,.panel details{margin-top:10px;font-size:.92em;line-height:1.6}
.panel .filename{font-size:1em;font-weight:600;margin-bottom:12px}
.panel .tip,.panel details{color:var(--grey)}
.restore,summary{color:var(--accent);cursor:pointer}
.restore{margin-top:10px;font-weight:600}
[role=alert]{color:#a53e23}
.panel table{width:100%;font-size:.9em;margin:0;border-collapse:collapse}
.panel th,.panel td{text-align:center;padding:10px 2px;white-space:nowrap;border-bottom:1px solid var(--rule)}
.panel td span+span::before{content:'/';margin:0 .2em;color:#a4afb7}
.red{color:#bb4234}
.green{color:#047456;font-weight:650}
.amber{color:#976305}
@media(max-width:720px){.surface{min-height:345px}.panel table{font-size:12px}.panel{padding:14px}.transport strong{font-size:1em}}
</style>
