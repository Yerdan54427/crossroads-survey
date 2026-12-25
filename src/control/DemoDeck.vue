<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { Pause, Play, SkipBack, SkipForward } from 'lucide-vue-next'
import { timeline } from './catalog'

const props = defineProps<{ id: number; time: number; playing: boolean; ready: boolean }>()
const speed = defineModel<number>('speed', { required: true })
const emit = defineEmits<{ seek: [t: number]; toggle: [] }>()
const { start, finish: T, jumps: J } = timeline(props.id)
const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const seek = (t: number) => { if (props.ready) emit('seek', Math.max(start, Math.min(T, t))) }
const step = (d: number) => seek(props.time + d)
const toggle = () => { if (props.ready) emit('toggle') }
const onInput = (e: Event) => seek(Number((e.target as HTMLInputElement).value))
const onKey = (e: KeyboardEvent) => {
  if (!props.ready || document.querySelector('dialog[open]')) return
  const el = e.target instanceof Element ? e.target : null
  if (el?.closest('button,input,select,textarea,form,dialog,[role="dialog"],[aria-modal="true"]')) return
  if (e.code === 'Space') { e.preventDefault(); toggle() }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); step(-5) }
  else if (e.code === 'ArrowRight') { e.preventDefault(); step(5) }
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="deck">
    <div class="transport">
      <button type="button" :disabled="!ready" aria-label="后退5秒" @click="step(-5)"><SkipBack :size="16" /></button>
      <button type="button" :disabled="!ready" :aria-label="playing ? '暂停' : '播放'" @click="toggle"><component :is="playing ? Pause : Play" :size="16" /></button>
      <button type="button" :disabled="!ready" aria-label="前进5秒" @click="step(5)"><SkipForward :size="16" /></button>
      <span>{{ fmt(time) }} / {{ fmt(T) }}</span>
      <input type="range" :min="start" :max="T" step="0.1" :value="time" :disabled="!ready" aria-label="仿真时间" @input="onInput" />
      <select v-model="speed" :disabled="!ready" aria-label="倍速">
        <option v-for="n in [0.5, 1, 2, 4, 8, 16]" :key="n" :value="n">{{ n }}×</option>
      </select>
    </div>
    <div class="jumps">
      <button v-for="j in J" :key="j.t" type="button" :disabled="!ready" @click="seek(j.t)">{{ fmt(j.t) }} {{ j.l }}</button>
    </div>
  </div>
</template>

<style scoped src="./demoDeck.css"></style>
