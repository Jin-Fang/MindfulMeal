import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function fakeCamera(page: Page) {
  await page.addInitScript(() => {
    const state = Object.assign(window, {
      requests: [] as MediaStreamConstraints[],
      tracks: [] as MediaStreamTrack[],
      cameraDenied: false,
      audioContexts: 0,
    })
    const BrowserAudioContext = window.AudioContext
    window.AudioContext = class extends BrowserAudioContext {
      constructor(options?: AudioContextOptions) {
        super(options)
        state.audioContexts++
      }
    }
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        async request() {
          return Object.assign(new EventTarget(), { released: false, release: async () => undefined })
        },
      },
    })
    navigator.mediaDevices.getUserMedia = async (constraints = {}) => {
      state.requests.push(constraints)
      if (state.cameraDenied) throw new DOMException('Denied by test', 'NotAllowedError')
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 480
      const ctx = canvas.getContext('2d')!
      const stream = canvas.captureStream(15)
      const track = stream.getVideoTracks()[0]
      state.tracks.push(track)
      const draw = () => {
        if (track.readyState === 'ended') return
        ctx.fillStyle = 'rgb(80 100 80)'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.fillStyle = 'white'
        ctx.fillRect(Math.round(performance.now()) % 640, 0, 3, 3)
        setTimeout(draw, 50)
      }
      draw()
      return stream
    }
  })
}

test('camera access follows the start action and denial is recoverable', async ({ page }) => {
  await fakeCamera(page)
  await page.goto('/')
  expect(await page.evaluate(() => Reflect.get(window, 'requests'))).toEqual([])
  await page.evaluate(() => Reflect.set(window, 'cameraDenied', true))
  await page.getByRole('button', { name: '开始诊断' }).click()
  await expect(page.getByRole('status')).toContainText('相机权限被拒绝')
  await expect(page.getByRole('button', { name: '开始诊断' })).toBeEnabled()
  expect(await page.evaluate(() => Reflect.get(window, 'requests')[0])).toMatchObject({
    audio: false, video: { facingMode: { ideal: 'user' } },
  })
})

test('real CPU models run, pause releases the camera and resume starts a new observation', async ({ page }) => {
  test.setTimeout(90_000)
  await fakeCamera(page)
  const external: string[] = []
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith('http://127.0.0.1:4173/')) {
      external.push(request.url())
    }
  })
  await page.goto('/')
  await page.getByLabel('推理设备').selectOption('CPU')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await expect(page.getByRole('status')).toHaveText('本地推理运行中', { timeout: 30_000 })
  await expect(page.getByTestId('landmark-counts')).toHaveText('0 / 0')
  await page.getByRole('button', { name: '暂停' }).click()
  await expect(page.getByRole('status')).toContainText('已暂停')
  expect(await page.evaluate(() => Reflect.get(window, 'tracks')[0].readyState)).toBe('ended')
  await page.getByRole('button', { name: '恢复' }).click()
  await expect(page.getByRole('status')).toHaveText('本地推理运行中', { timeout: 30_000 })
  await expect(page.getByTestId('landmark-counts')).toHaveText('0 / 0')
  await page.getByRole('button', { name: '结束' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  expect(await page.evaluate(() => Reflect.get(window, 'tracks').map((track: MediaStreamTrack) => track.readyState))).toEqual(['ended', 'ended'])

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出诊断 JSON' }).click()
  const report = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(report.segments.map(({ epoch }: { epoch: number }) => epoch)).toEqual([1, 2])
  for (const segment of report.segments) {
    expect(segment).toMatchObject({ actual: 'CPU', errors: 0, faces: 0, hands: 0 })
    expect(segment.faceFrames).toBeGreaterThan(0)
    expect(segment.handFrames).toBeGreaterThan(0)
    expect(segment.faceP95Ms).toBeGreaterThan(0)
    expect(segment.handP95Ms).toBeGreaterThan(0)
  }
  expect(JSON.stringify(report)).not.toMatch(/deviceId|groupId|faceLandmarks|data:image/)
  expect(report.behavior).toMatchObject({ candidateCount: 0, eventCount: 0 })
  expect(report.behavior).not.toHaveProperty('events')
  expect(await page.evaluate(() => Reflect.get(window, 'audioContexts'))).toBe(0)
  expect(external).toEqual([])
})

test('GPU startup failure visibly falls back to CPU', async ({ page }) => {
  test.setTimeout(60_000)
  await fakeCamera(page)
  await page.route('**/face-landmarker-float16-v1.task', (route) => route.abort(), { times: 1 })
  await page.goto('/')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await expect(page.getByRole('status')).toHaveText('本地推理运行中', { timeout: 40_000 })
  await expect(page.getByText('GPU 初始化失败', { exact: false })).toBeVisible()
  await expect(page.getByTestId('landmark-counts')).toHaveText('0 / 0')
  await page.getByRole('button', { name: '结束' }).click()
})

test('the opt-in audio probe runs independently of behavior detection', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '测试音频输出' }).click()
  await expect(page.getByText('测试完成。', { exact: false })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('就绪')
})
