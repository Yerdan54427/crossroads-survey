<template>
  <div class="timing-shell">
    <div class="timing-bar">
      <template v-if="showControl">
        <button v-if="canLocal" type="button" class="local" @click="showControl = false">返回历史</button>
      </template>
      <template v-else>
        <History class="brand-icon" :size="18" :aria-hidden="true" />
        <span class="brand-label">历史指令</span>
        <select v-model.number="id" class="picker" aria-label="历史指令">
          <option v-for="(item, i) in decisions" :key="i" :value="i">{{ num(i + 1) }} {{ item.text }}</option>
        </select>
        <button v-if="canLocal" type="button" class="local" @click="showControl = true">
          <span class="long">本机执行</span>
          <span class="short">本机</span>
        </button>
        <span class="count">{{ num(id + 1) }}/{{ decisions.length }}</span>
        <button type="button" class="nav" aria-label="上一条指令" title="上一条指令" @click="step(-1)">
          <ChevronUp :size="16" :aria-hidden="true" />
        </button>
        <button type="button" class="nav" aria-label="下一条指令" title="下一条指令" @click="step(1)">
          <ChevronDown :size="16" :aria-hidden="true" />
        </button>
      </template>
    </div>
    <Control v-if="showControl" />
    <Demo03 v-else :key="id" :id="id" />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { History, ChevronUp, ChevronDown } from 'lucide-vue-next'
import { decisions } from '../control/catalog'
import Demo03 from '../control/Demo03.vue'
import Control from './Control.vue'

const id = ref(0)
const showControl = ref(false)
const canLocal =
  !import.meta.env.DEV &&
  window.location.protocol === 'http:' &&
  window.location.hostname === '127.0.0.1'

const num = (n: number) => String(n).padStart(2, '0')
const step = (d: number) => {
  id.value = (id.value + d + decisions.length) % decisions.length
}
</script>

<style scoped>
.timing-shell {
  width: 100%;
  margin: 10px 0 12px;
  min-width: 0;
}

.timing-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  height: 52px;
  margin-bottom: 12px;
  padding: 0 10px;
  background: #fff;
  border: 1px solid #e6e0d8;
  border-radius: 12px;
  box-shadow: 0 1px 3px rgba(60, 45, 30, 0.08);
  color: #334155;
  font-size: 14px;
  min-width: 0;
}

.brand-icon {
  flex: none;
  color: #2563eb;
}

.brand-label {
  flex: none;
  font-weight: 700;
  color: #1e293b;
  white-space: nowrap;
}

.picker {
  flex: 1 1 0;
  min-width: 0;
  height: 34px;
  padding: 0 8px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  color: #1e3a8a;
  font: inherit;
  cursor: pointer;
}

.picker:hover {
  border-color: #93c5fd;
}

.picker:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.count {
  flex: none;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.nav {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  background: #fff;
  border: 1px solid #e6e0d8;
  border-radius: 8px;
  color: #475569;
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s, border-color 0.15s;
}

.nav:hover {
  color: #2563eb;
  background: #eff6ff;
  border-color: #93c5fd;
}

.nav:focus-visible,
.local:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.local {
  flex: none;
  height: 30px;
  padding: 0 10px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
  color: #1d4ed8;
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}

.local:hover {
  background: #dbeafe;
}

.short {
  display: none;
}

@media (max-width: 560px) {
  .timing-bar {
    gap: 6px;
    padding: 0 8px;
  }

  .brand-label,
  .count,
  .long {
    display: none;
  }

  .short {
    display: inline;
  }

  .local {
    padding: 0 8px;
    font-size: 12px;
  }
}
</style>
