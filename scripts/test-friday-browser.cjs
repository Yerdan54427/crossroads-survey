// Run after npm run build with Playwright and PLAYWRIGHT_EXECUTABLE_PATH.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1462, height: 805 } })
    page.setDefaultTimeout(15000)
    const errors = [],
      remote = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) remote.push(r.url())
    })
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 200))
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const clock = page.getByLabel('跳转调查时间')
    const speed = page.getByLabel('回放倍速')
    const anomaly = button('异常片段')
    const back = button('回退 5 秒')
    const forward = button('快进 5 秒')
    const checkMarkers = async () => {
      const marker = await anomaly.boundingBox()
      const seam = await page.locator('.gap-marker').boundingBox()
      const clip = await page.locator('.clip-b').boundingBox()
      assert.ok(seam.x + seam.width <= clip.x, 'gap and L5B markers overlap')
      assert.ok(marker.x + marker.width < seam.x, 'anomaly and L5B markers overlap')
      assert.ok(marker.y + marker.height <= page.viewportSize().height)
    }
    const seek = async (t) => {
      await page.getByLabel('调查时间轴').fill(String(t))
      await settle()
    }
    const settle = () =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
    const checkScene = async (name) => {
      await page.locator('main[data-scene="' + name + '"][data-replay-ready=true]').waitFor()
      await settle()
      const dimensions = await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => {
              const active = Array.from(document.querySelectorAll('main canvas')).filter(
                (el) => el.clientWidth,
              )
              const c = active[0],
                gl = c?.getContext('webgl2')
              const sample = document.createElement('canvas')
              sample.width = 80
              sample.height = 60
              const ctx = sample.getContext('2d')
              if (c) ctx.drawImage(c, 0, 0, 80, 60)
              const rgba = ctx.getImageData(0, 0, 80, 60).data
              const painted = rgba.filter((v, i) => i % 4 === 3 && v > 32).length
              resolve({
                renderers: active.length,
                webgl: !!gl && !gl.isContextLost(),
                width: c?.width,
                height: c?.height,
                painted,
              })
            }),
          ),
      )
      assert.equal(dimensions.renderers, 1)
      assert.ok(
        dimensions.webgl &&
          dimensions.width >= page.viewportSize().width &&
          dimensions.height > 200 &&
          dimensions.painted > 80,
        name + ' ' + JSON.stringify(dimensions),
      )
    }
    await page.goto(pathToFileURL('十字路口交通调查.html').href + '#/?t=2058')
    await checkScene('classic')
    assert.equal(await page.locator('.controls button').count(), 4)
    assert.equal(await page.locator('.pin').count(), 4)
    assert.equal(await clock.inputValue(), '17:34:18')
    const live = page.locator('.widget.live')
    const dimensions = await live.boundingBox()
    assert.ok(dimensions.x < 80 && dimensions.y > 300)
    await speed.selectOption('5')
    await live.click()
    const stats = page.locator('.friday-stats')
    const checkArms = async (expected, gap) => {
      for (const [label, gate, release] of expected) {
        await page.locator('.pin').filter({ hasText: label }).click()
        assert.equal(parseInt(await stats.locator('.metrics strong').first().innerText()), gate)
        assert.equal(parseInt(await stats.locator(':scope > .pair b').first().innerText()), release)
        assert.equal((await stats.locator('.row').innerText()).includes('缺测'), gap)
        await button('返回全景').click()
      }
    }
    assert.match(await stats.innerText(), /63 辆 · 14 人/)
    await button('西进口排队').click()
    const west = await stats.innerText()
    assert.match(west, /515\s*辆/)
    assert.match(west, /87\.8 m/)
    assert.doesNotMatch(west, /原调查人工排队记录/)
    await button('查看队尾').click()
    await page.locator('.tail').filter({ hasText: '87.8 m' }).waitFor()
    await button('切换至 R2 三维场景').click()
    await checkScene('r2')
    assert.equal(await stats.innerText(), west)
    assert.equal(await speed.inputValue(), '5')
    assert.equal(await clock.inputValue(), '17:34:18')
    await button('返回全景').click()
    await button('切换至原版长引道').click()
    await checkScene('classic')
    for (const [t, label] of [
      [0, '东进口 · 绿灯 3 s'],
      [2.7, '东进口 · 黄灯 3 s'],
      [5.7, '全红 4 s'],
      [9.7, '南进口 · 绿灯 26 s'],
      [2956.2, '西进口 · 绿灯 1 s'],
      [2956.3, '视频缺测'],
      [3050.9, '视频缺测'],
      [3051, '南进口 · 绿灯 17 s'],
    ]) {
      await seek(t)
      assert.ok((await page.locator('.phase-info strong').innerText()).includes(label), label)
    }
    await page.locator('.gap-marker').click()
    await page.locator('.gap-notice').waitFor()
    assert.equal(await page.locator('.lamp, .pin.green, .pin.amber').count(), 0)
    await live.click()
    assert.match(await stats.innerText(), /2853\s*辆/)
    assert.match(await stats.innerText(), /2829\s*辆/)
    assert.equal(await stats.locator('.row').filter({hasText:'缺测'}).count(), 4)
    await seek(3050.9)
    assert.match(await stats.innerText(), /2853\s*辆/)
    await button('西进口排队').click()
    assert.match(await stats.innerText(), /782\s*辆/)
    assert.match(await stats.innerText(), /主路信号缺测/)
    await stats.getByText(/跳至 17:50:51/).click()
    assert.equal(await clock.inputValue(), '17:50:51')
    assert.match(await stats.innerText(), /含缺测/)
    await seek(3111)
    assert.doesNotMatch(await stats.innerText(), /含缺测/)
    await button('返回全景').click()
    await seek(3000)
    await checkArms([['东进口', 1058, 1012], ['南进口', 612, 641], ['西进口', 782, 775], ['北进口', 401, 401]], true)
    await page.getByTitle('17:50:51 · 切换到 L5B').click()
    assert.equal(await clock.inputValue(), '17:50:51')
    await page.locator('.friday-info').click()
    const info = page.getByRole('dialog')
    const details = page.getByLabel('人车实时信息')
    const explanation = await info.innerText()
    assert.ok(!explanation.includes('SUMO'))
    assert.match(explanation, /车身重叠、[^。]*速度忽快忽慢/)
    assert.match(explanation, /242 段行人轨迹/)
    assert.match(explanation, /58 段接回原车/)
    await info.getByText('看行人过街', { exact: false }).click()
    await button('暂停车流').click()
    assert.match(await clock.inputValue(), /^17:00:1[1-5]$/)
    assert.equal(await speed.inputValue(), '1')
    await seek(15.8)
    assert.equal(await details.getAttribute('data-id'), 'L5A-P000153')
    const walker = await details.innerText()
    assert.match(walker, /东侧横道/)
    assert.match(walker, /1\.5[0-9]/)
    assert.match(walker, /行进方位/)
    assert.match(walker, /加速度/)
    assert.match(walker, /北向 Y/)
    await seek(8)
    assert.match(await details.innerText(), /东侧横道/)
    await seek(35)
    assert.match(await details.innerText(), /过街后 · 视频记录/)
    await seek(15.8)
    await button('切换至 R2 三维场景').click()
    await checkScene('r2')
    assert.equal(await details.innerText(), walker)
    await button('取消跟随').click()
    await button('关闭人车详情').click()
    await button('切换至原版长引道').click()
    await page.locator('.friday-info').click()
    await info.getByText('看车辆左转', { exact: false }).click()
    await seek(47)
    await details.waitFor()
    assert.equal(await details.getAttribute('data-id'), 'L5A-V000264')
    const vehicle = await details.innerText()
    assert.match(vehicle, /前轮转角估计/)
    assert.match(vehicle, /左 [1-9]/)
    assert.match(vehicle, /速度变化/)
    await seek(49)
    assert.notEqual(await details.innerText(), vehicle)
    await seek(47)
    assert.equal(await details.innerText(), vehicle)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
    // Revisit the stationary truck from the time-axis dialog in both scenes.
    await page.locator('.friday-info').click()
    await info.getByText('看路口内停车', { exact: false }).click()
    await button('暂停车流').click()
    await seek(2191)
    assert.equal(await details.getAttribute('data-id'), 'L5A-V008262')
    const checkStop = async () => {
      assert.deepEqual(await details.locator('.metrics strong').allTextContents(), ['0.0', '0.00'])
      assert.match(await details.innerText(), /路口内停车（估计）/)
      assert.match(await details.innerText(), /路口内累计 36\.5 s/)
      const points = await details.locator('polyline').getAttribute('points')
      assert.ok(points.split(' ').every(p => Number(p.split(',')[1]) === 32))
    }
    await checkStop()
    await button('切换至 R2 三维场景').click()
    await checkScene('r2')
    await checkStop()
    await seek(2201)
    assert.match(await details.innerText(), /路口内累计 46\.5 s/)
    await seek(2191)
    await checkStop()
    await seek(2272)
    assert.ok(Number(await details.locator('.metrics strong').first().innerText()) > 1)
    assert.doesNotMatch(await details.innerText(), /路口内停车（估计）/)
    await button('关闭人车详情').click()
    await button('切换至原版长引道').click()
    await checkScene('classic')
    await seek(3600)
    await live.click()
    assert.match(await stats.innerText(), /路口内累计停车\s*359\.3 s/)
    assert.match(await stats.innerText(), /过线车辆可见平均停车时长\s*25\.5 s/)
    await button('返回全景').click()
    // The right-turn truck stays selectable across a change of camera ID.
    await seek(1899)
    await page.waitForTimeout(950)
    await page.mouse.click(877, 498)
    await details.waitFor()
    assert.equal(await details.getAttribute('data-id'), 'L5A-V007150')
    assert.match(await details.innerText(), /右转道 · 缓行/)
    await seek(1916)
    assert.equal(await details.getAttribute('data-id'), 'L5A-V007150')
    assert.match(await details.innerText(), /出口轨迹接续/)
    await seek(1926)
    await details.waitFor({ state: 'hidden' })
    // A real pointer on an actual rendered car, independent of the examples.
    await seek(4)
    await page.waitForTimeout(850)
    let hit
    for (const [x, y] of [
      [606, 428],
      [670, 522],
      [640, 435],
      [713, 489],
      [721, 496],
      [787, 443],
      [826, 392],
      [806, 411],
      [843, 370],
    ]) {
      await page.mouse.move(x, y)
      await settle()
      if (await details.isVisible()) {
        hit = [x, y]
        break
      }
    }
    assert.ok(hit, 'no hit at a rendered car')
    const hovered = await details.getAttribute('data-id')
    assert.match(hovered, /^L5A-V/)
    await page.mouse.click(...hit)
    await button('跟随视角').click()
    assert.equal(await details.getAttribute('data-id'), hovered)
    await button('取消跟随').click()
    await page.mouse.click(180, 200)
    await details.waitFor({ state: 'hidden' })
    await page.mouse.move(170, 200)
    await page.mouse.down()
    await page.mouse.move(590, 220, { steps: 10 })
    await page.mouse.up()
    await settle()
    assert.equal(await details.count(), 0)
    await button('恢复视角').click()
    await seek(3600)
    assert.equal(await clock.inputValue(), '18:00:00')
    await live.click()
    assert.match(await stats.innerText(), /3333\s*辆/)
    assert.match(await stats.innerText(), /3315\s*辆/)
    await button('返回全景').click()
    await checkArms([['东进口', 1237, 1186], ['南进口', 696, 752], ['西进口', 920, 904], ['北进口', 480, 473]], false)
    await button('周日').click()
    await checkScene('sunday')
    assert.equal(await clock.inputValue(), '18:00:00')
    assert.equal(await anomaly.count(), 0)
    await back.click()
    assert.equal(await clock.inputValue(), '17:59:55')
    await forward.click()
    await forward.click()
    assert.equal(await clock.inputValue(), '18:00:00')
    await button('周五').click()
    await checkScene('classic')
    await seek(2)
    await back.click()
    assert.equal(await clock.inputValue(), '17:00:00')
    await page.setViewportSize({ width: 1920, height: 1080 })
    await checkMarkers()
    await page.setViewportSize({ width: 1462, height: 805 })
    await speed.selectOption('10')
    await anomaly.click()
    await button('取消跟随').waitFor()
    assert.equal(await details.getAttribute('data-id'), 'L5A-V008049')
    assert.equal(await speed.inputValue(), '1')
    assert.match(await clock.inputValue(), /^17:35:(39|40)$/)
    await button('播放车流').waitFor()
    assert.equal(await clock.inputValue(), '17:35:42')
    assert.match(await details.innerText(), /前车净距 0.0 m/)
    await back.click()
    assert.equal(await clock.inputValue(), '17:35:37')
    assert.ok(await button('取消跟随').isVisible())
    await forward.click()
    assert.equal(await clock.inputValue(), '17:35:42')
    await button('播放车流').click()
    await forward.click()
    await button('暂停车流').click()
    assert.match(await clock.inputValue(), /^17:35:4[78]$/)
    await button('关闭人车详情').click()
    await page.getByTitle('从头播放').click()
    await page.waitForFunction(() => Number(document.querySelector('input[type=range]').value) >= 0.5)
    await button('暂停车流').click()
    await seek(2721)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.friday-info').click()
    await info.getByText('看行人过街', { exact: false }).click()
    await seek(15.8)
    assert.ok(await details.isVisible())
    assert.ok(
      await details.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
      ),
    )
    await button('关闭人车详情').click()
    await seek(2721)
    await checkScene('classic')
    await button('切换至 R2 三维场景').click()
    await checkScene('r2')
    await checkMarkers()
    await anomaly.click()
    await button('取消跟随').waitFor()
    assert.equal(await details.getAttribute('data-id'), 'L5A-V008049')
    await button('暂停车流').click()
    await seek(2141)
    assert.equal(await details.locator('.metrics strong').first().innerText(), '39.9')
    await button('播放车流').click()
    await forward.click()
    await button('暂停车流').click()
    assert.match(await clock.inputValue(), /^17:35:4[67]$/)
    await button('关闭人车详情').click()
    await seek(2721)
    await live.click()
    assert.match(await stats.innerText(), /49 辆 · 6 人/)
    await button('西进口排队').click()
    assert.match(await stats.innerText(), /65\.0 m/)
    await button('查看队尾').click()
    await page.keyboard.press('Escape')
    await button('切换至原版长引道').click()
    await checkScene('classic')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.getByRole('link', { name: '成果分析' }).click()
    await page.locator('.analysis').waitFor()
    await page.getByRole('link', { name: '首页', exact: true }).click()
    await checkScene('classic')
    assert.equal(await clock.inputValue(), '17:45:21')
    assert.deepEqual(errors, [])
    assert.deepEqual(remote, [])
    console.log(
      '本地 file:// 离线 WebGL 2 核验通过，原版 / R2 实际绘制、灯色、排队、悬停与锁定、人车跟随、拖动、跨日切换、移动端与分析页返回均正常。',
    )
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
