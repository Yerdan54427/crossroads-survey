import * as T from 'three'
import type { Network, Pt } from '../network'
import { paint } from './paint'

const GRASS = '#adc964'
const PAD = 45
const PPM = 14
const MAX_TEX = 4096
const DEPTH = 1.8
const WALK = 9
const LAYERS = 8

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

function bounds(net: Network): Bounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const l of net.lanes) {
    for (const p of l.points) {
      if (!isFinite(p[0]) || !isFinite(p[1])) continue
      minX = Math.min(minX, p[0])
      maxX = Math.max(maxX, p[0])
      minY = Math.min(minY, p[1])
      maxY = Math.max(maxY, p[1])
    }
  }
  for (const j of net.junctions) {
    for (const p of j.shape) {
      if (!isFinite(p[0]) || !isFinite(p[1])) continue
      minX = Math.min(minX, p[0])
      maxX = Math.max(maxX, p[0])
      minY = Math.min(minY, p[1])
      maxY = Math.max(maxY, p[1])
    }
  }
  if (!isFinite(minX)) return { minX: -PAD, minY: -PAD, maxX: PAD, maxY: PAD }
  return { minX, minY, maxX, maxY }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  c.beginPath()
  c.moveTo(x + r, y)
  c.arcTo(x + w, y, x + w, y + h, r)
  c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r)
  c.arcTo(x, y, x + w, y, r)
  c.closePath()
}

function strokePath(c: CanvasRenderingContext2D, pts: Pt[], width: number, color: string): void {
  if (pts.length < 2) return
  c.strokeStyle = color
  c.lineWidth = width
  c.lineCap = 'round'
  c.lineJoin = 'round'
  c.beginPath()
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    if (i === 0) c.moveTo(p[0], p[1])
    else c.lineTo(p[0], p[1])
  }
  c.stroke()
}

function noiseAt(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return ((h >>> 0) % 2001) / 1000 - 1
}

export function terrain(net: Network, group: T.Group): {
  center: Pt
  width: number
  height: number
  clear: (x: number, y: number, r: number) => boolean
} {
  const bb = bounds(net)
  const wMinX = bb.minX - PAD
  const wMaxX = bb.maxX + PAD
  const wMinY = bb.minY - PAD
  const wMaxY = bb.maxY + PAD
  const mW = wMaxX - wMinX
  const mH = wMaxY - wMinY
  const center: Pt = [(wMinX + wMaxX) / 2, (wMinY + wMaxY) / 2]

  let pxW = Math.max(1, Math.round(mW * PPM))
  let pxH = Math.max(1, Math.round(mH * PPM))
  const k = MAX_TEX / Math.max(pxW, pxH)
  if (k < 1) {
    pxW = Math.max(1, Math.floor(pxW * k))
    pxH = Math.max(1, Math.floor(pxH * k))
  }
  const sx = pxW / mW
  const sy = pxH / mH

  const canvas = document.createElement('canvas')
  canvas.width = pxW
  canvas.height = pxH
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('terrain: 2d context unavailable')
  ctx.clearRect(0, 0, pxW, pxH)

  ctx.save()
  ctx.setTransform(sx, 0, 0, -sy, -wMinX * sx, wMaxY * sy)
  for (const l of net.lanes) {
    if (l.kind !== 'normal') continue
    const w = (l.width > 0 ? l.width : 3) + WALK * 2
    strokePath(ctx, l.points, w, GRASS)
  }
  for (const j of net.junctions) {
    if (j.type === 'dead_end' || j.shape.length < 3) continue
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of j.shape) {
      minX = Math.min(minX, p[0])
      maxX = Math.max(maxX, p[0])
      minY = Math.min(minY, p[1])
      maxY = Math.max(maxY, p[1])
    }
    if (!isFinite(minX)) continue
    const g = 31
    roundRect(ctx, minX - g, minY - g, maxX - minX + g * 2, maxY - minY + g * 2, 8)
    ctx.fillStyle = GRASS
    ctx.fill()
  }
  for (const l of net.lanes) {
    if (l.walk) strokePath(ctx, l.points, (l.width > 0 ? l.width : 2) + 2, GRASS)
  }
  paint(ctx, net)
  ctx.restore()

  const img = ctx.getImageData(0, 0, pxW, pxH).data
  const mask = new Uint8Array(pxW * pxH)
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    const r = img[j]
    const g = img[j + 1]
    const b = img[j + 2]
    const a = img[j + 3]
    mask[i] = r === 173 && g === 201 && b === 100 && a === 255 ? 1 : 0
    if (a === 0) continue
    if (r === 255 && g === 255 && b === 255) continue
    const x = i % pxW
    const y = (i - x) / pxW
    let amp = 0
    if (Math.abs(r - 173) <= 6 && Math.abs(g - 201) <= 6 && Math.abs(b - 100) <= 6 && g > r && g > b) amp = 6
    else if (Math.abs(r - g) <= 14 && Math.abs(g - b) <= 14 && g < 150) amp = 2
    else if (Math.abs(r - g) <= 18 && r > g && g > b && g - b >= 8 && b < 210) amp = 3
    if (amp > 0) {
      const d = noiseAt(x, y) * amp
      img[j] = Math.max(0, Math.min(255, Math.round(r + d)))
      img[j + 1] = Math.max(0, Math.min(255, Math.round(g + d)))
      img[j + 2] = Math.max(0, Math.min(255, Math.round(b + d)))
    }
  }
  ctx.putImageData(new ImageData(img, pxW, pxH), 0, 0)

  const geo = new T.PlaneGeometry(mW, mH)
  geo.rotateX(-Math.PI / 2)

  const tex = new T.CanvasTexture(canvas)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 8
  tex.wrapS = T.ClampToEdgeWrapping
  tex.wrapT = T.ClampToEdgeWrapping
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true

  const ground = new T.Mesh(geo, new T.MeshLambertMaterial({ map: tex, transparent: false, alphaTest: 0.5 }))
  ground.position.set(center[0], 0, -center[1])
  ground.receiveShadow = true
  ground.name = 'terrain-ground'
  group.add(ground)

  const sideMat = new T.MeshBasicMaterial({ map: tex, color: 0xffffff, transparent: false, alphaTest: 0.5 })
  sideMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      '#include <map_fragment>\n\tdiffuseColor.rgb = vec3(0.245, 0.151, 0.092);',
    )
  }
  for (let i = 0; i < LAYERS; i++) {
    const layer = new T.Mesh(geo, sideMat)
    layer.position.set(center[0], (-DEPTH * (i + 1)) / LAYERS, -center[1])
    layer.receiveShadow = true
    layer.castShadow = false
    layer.name = 'terrain-side-' + i
    group.add(layer)
  }

  const clear = (x: number, y: number, r: number): boolean => {
    const rad = r > 0 ? r : 0
    const ring = Math.max(1, Math.ceil(rad))
    const step = rad > 0 ? Math.min(1, rad / Math.max(1, Math.floor(rad))) : 0
    const checks: [number, number][] = [[x, y]]
    if (rad > 0) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * rad) / 1))
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2
        checks.push([x + Math.cos(a) * rad, y + Math.sin(a) * rad])
      }
      for (let d = step; d < rad - 1e-6; d += step) {
        const m = Math.max(8, Math.ceil((2 * Math.PI * d) / 1))
        for (let i = 0; i < m; i++) {
          const a = (i / m) * Math.PI * 2
          checks.push([x + Math.cos(a) * d, y + Math.sin(a) * d])
        }
      }
    } else {
      void ring
    }
    for (const [px, py] of checks) {
      if (px < wMinX || px > wMaxX || py < wMinY || py > wMaxY) return false
      const ix = Math.min(pxW - 1, Math.floor((px - wMinX) * sx))
      const iy = Math.min(pxH - 1, Math.floor((wMaxY - py) * sy))
      if (mask[iy * pxW + ix] !== 1) return false
    }
    return true
  }

  return { center, width: mW, height: mH, clear }
}
