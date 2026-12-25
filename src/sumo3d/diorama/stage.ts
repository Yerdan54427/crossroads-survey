import * as THREE from 'three'
import type { Junction, Network, Pt } from '../network'
import type { Sample } from '../replay/sample'
import { actors } from '../../intersection/actors'
import { createLights } from '../replay/lamps'
import { terrain } from './terrain'
import { park } from './park'
import { addCars } from './cars'

export interface Stage {
  focus(id: string | null): void
  reset(): void
  zoom(factor: number): void
  vehicles(show: boolean): void
  replay(frame: Sample): void
  dispose(): void
}

interface Cam { tx: number; tz: number; az: number; el: number; h: number }
type Pin = { id: string; x: number; y: number }

const DEF_EL = 0.531, DEF_AZ = Math.PI / 4
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

export function createDiorama(canvas: HTMLCanvasElement, net: Network, notify: (pins: Pin[], current: string | null) => void, withReplay = false): Stage {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate = false
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400000)
  scene.add(new THREE.HemisphereLight(0xfffaff, 0xd8c6b6, 1.84))
  const sun = new THREE.DirectionalLight(0xfff7e6, 2.03)
  sun.castShadow = true
  scene.add(sun, sun.target)
  const group = new THREE.Group(), carGroup = new THREE.Group()
  carGroup.visible = false
  scene.add(group, carGroup)
  const terr = terrain(net, group)
  park(net, group, terr.clear, !withReplay)
  if (!withReplay) addCars(net, carGroup)
  const updateActors = withReplay ? actors(scene) : null
  const updateLights = withReplay ? createLights(scene, net) : null
  renderer.shadowMap.needsUpdate = true

  const [cx, cy] = terr.center
  sun.target.position.set(cx, 0, -cy)
  sun.position.set(cx - 220, 400, -cy + 180)
  const maxTex = renderer.capabilities.maxTextureSize || 0
  const shadowSize = maxTex > 0 ? Math.min(4096, maxTex) : 4096
  sun.shadow.mapSize.set(shadowSize, shadowSize)
  sun.shadow.normalBias = 0.045
  const sc = sun.shadow.camera, R = Math.max(terr.width, terr.height) * 0.62 + 60
  sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 1; sc.far = 2400
  sc.updateProjectionMatrix()

  // 路口与邻接只由路网推导：按 fromNode/toNode 双向链接并去重
  const jmap = new Map<string, Junction>(net.junctions.filter(j => !!j.id).map(j => [j.id, j]))
  const adj = new Map<string, Set<string>>()
  for (const l of net.lanes) {
    if (l.kind === 'dead_end' || l.kind === 'internal') continue
    const a = l.fromNode, b = l.toNode
    if (!a || !b || a === b) continue
    for (const [s, t] of [[a, b], [b, a]] as const) {
      const set = adj.get(s) ?? new Set<string>()
      set.add(t); adj.set(s, set)
    }
  }
  const centerOf = (id: string): Pt | null => jmap.get(id)?.center ?? null
  const pinIds = [...jmap.keys()].filter(id => {
    const j = jmap.get(id)!, t = (j.type || '').toLowerCase()
    if (!t || t === 'dead_end' || t === 'internal' || t.includes('dead')) return false
    if (t.startsWith('traffic_light')) return true
    const deg = adj.get(id)?.size ?? 0
    if (deg >= 3) return true
    return deg === 0 && (t.includes('priority') || t.includes('right_before_left') || t.includes('left_before_right'))
  })

  let cur: Cam = { tx: cx, tz: -cy, az: DEF_AZ, el: DEF_EL, h: 200 }
  let home = true, single: string | null = pinIds.length === 1 ? pinIds[0] : null
  let overview = false
  let current: string | null = null, raf = 0, W = 1, H = 1, disposed = false
  let compact = matchMedia('(max-width: 640px)').matches
  let pins: Pin[] = []
  const v3 = new THREE.Vector3(), rv = new THREE.Vector3(), fv = new THREE.Vector3()
  const place = (c: Cam, w: number, h: number) => {
    const a = w / h
    camera.left = -c.h * a / 2; camera.right = c.h * a / 2; camera.top = c.h / 2; camera.bottom = -c.h / 2
    camera.updateProjectionMatrix()
    const d = 100000
    camera.position.set(c.tx + Math.sin(c.az) * Math.cos(c.el) * d, Math.sin(c.el) * d, c.tz + Math.cos(c.az) * Math.cos(c.el) * d)
    camera.lookAt(c.tx, 0, c.tz)
    camera.updateMatrixWorld()
  }
  const stop = () => { cancelAnimationFrame(raf); raf = 0 }
  const draw = () => {
    if (disposed) return
    renderer.render(scene, camera)
    const w = canvas.clientWidth || W, h = canvas.clientHeight || H
    pins = pinIds.map(id => {
      const c = centerOf(id)!
      v3.set(c[0], 0, -c[1]).project(camera)
      return { id, x: Math.round((v3.x + 1) / 2 * w), y: Math.round((1 - v3.y) / 2 * h) }
    })
    notify(pins.map(p => ({ ...p })), current)
  }
  const sync = () => { place(cur, W, H); draw() }
  // 全部车道点与非 dead_end 路口 polygon 沿相机投影求包围盒，反算目标中心与垂直高度 h
  const fit = (az: number, el: number): Cam => {
    const sa = Math.sin(az), ca = Math.cos(az), se = Math.sin(el)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
    const acc = (x: number, y: number) => {
      const dx = x - cx, dz = -y + cy
      const u = dx * ca - dz * sa, v = -(dx * sa + dz * ca) * se
      if (u < u0) u0 = u; if (u > u1) u1 = u
      if (v < v0) v0 = v; if (v > v1) v1 = v
    }
    for (const l of net.lanes) for (const p of l.points) acc(p[0], p[1])
    for (const j of net.junctions) {
      if ((j.type || '').toLowerCase() === 'dead_end') continue
      for (const p of j.shape) acc(p[0], p[1])
    }
    if (!Number.isFinite(u0)) { u0 = u1 = v0 = v1 = 0 }
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2, s = 1 / Math.max(se, 0.05)
    return {
      tx: cx + uc * ca - vc * sa * s,
      tz: -cy - uc * sa - vc * ca * s,
      az, el,
      h: Math.max((u1 - u0 + 48) * H / W, v1 - v0 + 49, 45) * 1.07,
    }
  }
  const homeCam = (): Cam =>
    single ? { tx: centerOf(single)![0], tz: -centerOf(single)![1], az: DEF_AZ, el: DEF_EL, h: Math.max((compact ? 96 : 200) * H / W, 85) }
      : fit(DEF_AZ, DEF_EL)
  const move = (t: Cam) => {
    stop()
    const from = { ...cur }, t0 = performance.now()
    const step = () => {
      if (disposed) return
      const k = Math.min(1, (performance.now() - t0) / 420), e = k * k * (3 - 2 * k), f = (g: number, h: number) => g + (h - g) * e
      cur = { tx: f(from.tx, t.tx), tz: f(from.tz, t.tz), az: from.az + (t.az - from.az) * e, el: f(from.el, t.el), h: from.h * Math.pow(t.h / from.h, e) }
      sync()
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
  }
  const resize = () => {
    if (disposed) return
    const nw = Math.max(1, canvas.clientWidth || canvas.width || 1), nh = Math.max(1, canvas.clientHeight || canvas.height || 1)
    const changed = nw !== W || nh !== H
    W = nw; H = nh
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(W, H, false)
    if (changed) stop()
    compact = matchMedia('(max-width: 640px)').matches
    if (changed) {
      if (home) {
        cur = homeCam()
      } else if (overview) {
        const t = fit(cur.az, cur.el); t.az = cur.az; cur = t
      } else if (current) {
        const c = centerOf(current)
        if (c) cur = { tx: c[0], tz: -c[1], az: DEF_AZ, el: DEF_EL, h: Math.max((compact ? 86 : 125) * H / W, 63) }
      }
    }
    place(cur, W, H); draw()
  }
  const ro = new ResizeObserver(resize)
  ro.observe(canvas)
  const mq = matchMedia('(max-width: 640px)')
  const onMq = () => { compact = mq.matches; if (home) { cur = homeCam(); sync() } }
  mq.addEventListener?.('change', onMq)

  let drag: { x: number; y: number; sx: number; sy: number; pan: boolean; id: number; moved: boolean } | null = null
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 2) return
    stop()
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, pan: e.button === 2 || e.shiftKey || e.ctrlKey, id: e.pointerId, moved: false }
    try { canvas.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) >= 5) drag.moved = true
    drag.x = e.clientX; drag.y = e.clientY
    if (!drag.moved) return
    home = false; overview = false
    if (drag.pan) {
      fv.set(0, 0, -1).applyQuaternion(camera.quaternion); fv.y = 0; fv.normalize()
      rv.set(1, 0, 0).applyQuaternion(camera.quaternion); rv.y = 0; rv.normalize()
      const k = cur.h / H, s = k / Math.max(Math.sin(cur.el), 0.2)
      cur.tx += -rv.x * dx * k + fv.x * dy * s
      cur.tz += -rv.z * dx * k + fv.z * dy * s
    } else {
      cur.az -= dx * 0.008; cur.el = clamp(cur.el + dy * 0.006, 0.12, 1.45)
    }
    sync()
  }
  const onUp = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const d = drag, tapped = !d.moved && e.type === 'pointerup' && e.button === 0 && !d.pan
    drag = null
    try { canvas.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    if (!tapped) return
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
    let best: Pin | null = null, bd = 18
    for (const p of pins) { const dd = Math.hypot(p.x - x, p.y - y); if (dd <= bd) { bd = dd; best = p } }
    if (best) api.focus(best.id)
  }
  const onWheel = (e: WheelEvent) => {
    e.preventDefault(); stop(); home = false; overview = false
    cur.h = clamp(cur.h * Math.exp(clamp(e.deltaY, -400, 400) * 0.0012), 4, 1e6)
    sync()
  }
  const onCtx = (e: Event) => e.preventDefault()
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointercancel', onUp)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('contextmenu', onCtx)

  const api: Stage = Object.freeze({
    focus(id: string | null): void {
      if (id !== null && id !== undefined && id !== '') {
        const c = centerOf(id)
        if (!c) return
        home = false; overview = false; current = id
        move({ tx: c[0], tz: -c[1], az: DEF_AZ, el: DEF_EL, h: Math.max((compact ? 86 : 125) * H / W, 63) })
      } else {
        home = false; overview = true; current = null
        const t = fit(cur.az, cur.el); t.az = cur.az
        move(t)
      }
    },
    reset(): void { home = true; overview = false; current = null; stop(); cur = homeCam(); sync() },
    zoom(factor: number): void {
      if (!Number.isFinite(factor) || factor <= 0) return
      stop(); home = false; overview = false; cur.h = clamp(cur.h / factor, 4, 1e6); sync()
    },
    vehicles(show: boolean): void { carGroup.visible = !!show; renderer.shadowMap.needsUpdate = true; draw() },
    replay(frame: Sample): void {
      if (disposed) return
      updateActors?.(frame)
      updateLights?.(frame.states)
      renderer.shadowMap.needsUpdate = true
      draw()
    },
    dispose(): void {
      disposed = true
      stop(); ro.disconnect(); mq.removeEventListener?.('change', onMq)
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('contextmenu', onCtx)
      scene.traverse((o: THREE.Object3D) => {
        const m = o as THREE.Mesh
        if ((o as unknown as THREE.InstancedMesh).isInstancedMesh) (o as unknown as THREE.InstancedMesh).dispose()
        m.geometry?.dispose()
        const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.Material[]
        for (const mat of mats) {
          for (const k in mat) {
            const v = (mat as unknown as Record<string, unknown>)[k] as { isTexture?: boolean; dispose?: () => void } | null
            if (v && v.isTexture) v.dispose?.()
          }
          mat.dispose()
        }
      })
      sun.shadow.dispose()
      renderer.dispose(); renderer.forceContextLoss()
    },
  })
  resize()
  return api
}
