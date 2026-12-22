import { makeMetrics, percentile, runFrameLoop } from './frame-loop'
import type { Metrics, Mode } from './frame-loop'
import { createLandmarkers } from './landmarkers'
import type { Delegate, Landmarkers } from './landmarkers'
import { maxFrameAgeMs, maxObservationGapMs } from './observations'
import type { ModelFrames } from './observations'
import { BehaviorDiagnostics } from './behavior'

export type Status = 'idle' | 'starting' | 'running' | 'paused' | 'stopped' | 'error'
export interface Settings {
  delegate: Delegate
  mode: Mode
  fewerReminders?: boolean
}

interface CameraSettings {
  width: number | null
  height: number | null
  fps: number | null
  facing: string | null
}

interface Segment {
  epoch: number
  requested: Settings
  actual: Delegate | null
  fallback: string | null
  reason: string | null
  wakeLock: string | null
  camera: CameraSettings | null
  started: number | null
  ended: number | null
  metrics: Metrics
}

function summarize(segment: Segment) {
  const { faceMs, handMs, ...metrics } = segment.metrics
  const duration = segment.started === null ? null : (segment.ended ?? performance.now()) - segment.started
  const fps = (frames: number) => duration && duration > 0 ? frames * 1000 / duration : null
  return {
    epoch: segment.epoch,
    requested: segment.requested,
    actual: segment.actual,
    fallback: segment.fallback,
    reason: segment.reason,
    wakeLock: segment.wakeLock,
    camera: segment.camera,
    durationMs: duration,
    timelineStartMs: segment.started,
    timelineEndMs: segment.ended,
    ...metrics,
    faceFps: fps(metrics.faceFrames),
    handFps: fps(metrics.handFrames),
    faceP50Ms: percentile(faceMs, 0.5),
    faceP95Ms: percentile(faceMs, 0.95),
    handP50Ms: percentile(handMs, 0.5),
    handP95Ms: percentile(handMs, 0.95),
  }
}

export interface Snapshot {
  status: Status
  message: string
  segment: ReturnType<typeof summarize> | null
  behavior?: ReturnType<BehaviorDiagnostics['summary']>
}

export const initialSnapshot: Snapshot = { status: 'idle', message: '就绪', segment: null }

function failureMessage(error: unknown) {
  if (error instanceof DOMException && error.name === 'NotAllowedError') return '相机权限被拒绝。请在浏览器中允许相机访问后重试。'
  if (error instanceof DOMException && error.name === 'NotFoundError') return '未找到可用相机。'
  if (error instanceof DOMException && error.name === 'NotReadableError') return '相机暂时不可用，可能正在被其它应用使用。'
  return error instanceof Error ? error.message : String(error)
}

function draw(canvas: HTMLCanvasElement, video: HTMLVideoElement, frames: ModelFrames, now: number) {
  if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth
  if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const drawDots = (groups: { x: number; y: number }[][], color: string, radius: number) => {
    ctx.fillStyle = color
    for (const points of groups) {
      ctx.beginPath()
      for (const { x, y } of points) {
        ctx.moveTo(x * canvas.width + radius, y * canvas.height)
        ctx.arc(x * canvas.width, y * canvas.height, radius, 0, 2 * Math.PI)
      }
      ctx.fill()
    }
  }
  if (frames.face && now - frames.face.at <= maxFrameAgeMs) {
    drawDots(frames.face.data.faceLandmarks, '#34d399', 1.15)
  }
  if (frames.hands && now - frames.hands.at <= maxFrameAgeMs) {
    drawDots(frames.hands.data.landmarks, '#fbbf24', 2.5)
  }
}

export class VisionSession {
  private status: Status = 'idle'
  private message = '就绪'
  private settings: Settings = { delegate: 'GPU', mode: 'balanced' }
  private segments: Segment[] = []
  private controller?: AbortController
  private models?: Landmarkers
  private stream?: MediaStream
  private wakeLock?: WakeLockSentinel
  private stopLoop?: () => void
  private watchdog?: number
  private usedGpuRecovery = false
  private behavior = new BehaviorDiagnostics()
  private lastPublish = -Infinity
  private lastFrame = -Infinity
  private disposed = false
  private readonly pageListeners = new AbortController()

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly update: (snapshot: Snapshot) => void,
  ) {
    const options = { signal: this.pageListeners.signal }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause('页面已离开前台。返回后可恢复。')
    }, options)
    window.addEventListener('pagehide', () => this.stop(), options)
  }

  private get segment() {
    return this.segments.at(-1)
  }

  private publish(status: Status, message: string) {
    this.status = status
    this.message = message
    this.lastPublish = performance.now()
    if (!this.disposed) this.update({
      status, message, segment: this.segment ? summarize(this.segment) : null,
      behavior: this.segment ? this.behavior.summary() : undefined,
    })
  }

  private closeSegment(reason: string) {
    const segment = this.segment
    if (segment && segment.ended === null) {
      segment.ended = performance.now()
      segment.reason = reason
      this.behavior.interrupt(segment.epoch, segment.ended)
    }
    this.controller?.abort()
    this.controller = undefined
    this.stopLoop?.()
    this.stopLoop = undefined
    window.clearInterval(this.watchdog)
    this.watchdog = undefined
    const lock = this.wakeLock
    this.wakeLock = undefined
    void lock?.release().catch(() => undefined)
    if (lock && segment) segment.wakeLock = '已释放'
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = undefined
    this.video.pause()
    this.video.srcObject = null
    const models = this.models
    this.models = undefined
    try {
      models?.close()
    } catch (error) {
      if (segment) segment.reason = `${reason}（模型清理：${failureMessage(error)}）`
    }
    draw(this.canvas, this.video, {}, performance.now())
    this.lastFrame = -Infinity
  }

  start(settings: Settings) {
    if (this.disposed || this.controller) return
    this.segments = []
    this.settings = settings
    this.behavior = new BehaviorDiagnostics(settings.fewerReminders)
    this.usedGpuRecovery = false
    void this.openSegment(settings.delegate)
  }

  resume() {
    if (!this.disposed && this.status === 'paused' && !document.hidden) {
      void this.openSegment(this.usedGpuRecovery ? 'CPU' : this.settings.delegate)
    }
  }

  pause(reason = '已暂停。恢复后会重新校准。') {
    if (!this.controller) return
    this.closeSegment(reason)
    this.publish('paused', reason)
  }

  stop() {
    if (this.status === 'idle' || this.status === 'stopped') return
    this.closeSegment('会话已结束')
    this.publish('stopped', '会话已结束。')
  }

  dispose() {
    this.disposed = true
    this.pageListeners.abort()
    this.closeSegment('诊断页已关闭')
  }

  private recoverGpu(reason: string) {
    if (!this.controller) return
    if (this.segment?.actual !== 'GPU' || this.usedGpuRecovery) {
      this.pause(reason)
      return
    }
    this.usedGpuRecovery = true
    this.closeSegment(reason)
    void this.openSegment('CPU', reason)
  }

  private async openSegment(delegate: Delegate, fallback: string | null = null) {
    const controller = new AbortController()
    const { signal } = controller
    this.controller = controller
    const segment: Segment = {
      epoch: this.segments.length + 1, requested: this.settings, actual: null, fallback, reason: null,
      camera: null, wakeLock: null, started: null, ended: null, metrics: makeMetrics(),
    }
    this.segments.push(segment)
    this.publish('starting', '正在打开相机并加载本地模型…')
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('请在 HTTPS 网络地址或本机 localhost 打开诊断页。')
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
      })
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      this.stream = stream
      const track = stream.getVideoTracks()[0]
      if (!track || track.readyState === 'ended') throw new Error('相机未返回有效的视频轨道。')
      track.addEventListener('ended', () => this.pause('视频轨道已结束。'), { signal })
      track.addEventListener('mute', () => this.pause('相机暂时无法提供画面。'), { signal })
      this.video.srcObject = stream
      await this.video.play()
      signal.throwIfAborted()
      const camera = track.getSettings()
      segment.camera = {
        width: (camera.width ?? this.video.videoWidth) || null,
        height: (camera.height ?? this.video.videoHeight) || null,
        fps: camera.frameRate ?? null,
        facing: camera.facingMode ?? null,
      }
      const onContextLost = () => this.recoverGpu('图形上下文中断')
      let models: Landmarkers
      try {
        models = await createLandmarkers(delegate, signal, onContextLost)
      } catch (error) {
        if (signal.aborted || delegate === 'CPU') throw error
        segment.fallback = `GPU 初始化失败，已尝试 CPU（${failureMessage(error)}）`
        delegate = 'CPU'
        models = await createLandmarkers(delegate, signal, onContextLost)
      }
      if (signal.aborted) {
        models.close()
        return
      }
      this.models = models
      segment.actual = delegate
      segment.started = performance.now()
      this.lastFrame = segment.started
      this.stopLoop = runFrameLoop({
        video: this.video, models, mode: this.settings.mode, metrics: segment.metrics,
        onSample: (frames, now, sampled) => {
          this.lastFrame = now
          if (sampled || !frames.face || !frames.hands) draw(this.canvas, this.video, frames, now)
          this.behavior.observe(frames, now, segment.epoch, this.video.videoWidth / this.video.videoHeight)
          if (now - this.lastPublish >= 500) this.publish('running', '本地推理运行中')
        },
        onFailure: (error) => this.recoverGpu(`连续推理失败（${failureMessage(error)}）`),
      })
      this.watchdog = window.setInterval(() => {
        if (performance.now() - this.lastFrame > maxObservationGapMs) {
          const now = performance.now()
          draw(this.canvas, this.video, {}, now)
          this.behavior.interrupt(segment.epoch, now)
          this.publish('running', '相机暂无新帧')
        }
        if (performance.now() - this.lastFrame > 5000) this.pause('相机画面中断。')
      }, 500)
      this.publish('running', '本地推理运行中')
      void this.requestWakeLock(segment, signal)
    } catch (error) {
      if (signal.aborted) return
      const message = failureMessage(error)
      this.closeSegment(message)
      this.publish('error', message)
    }
  }

  private async requestWakeLock(segment: Segment, signal: AbortSignal) {
    if (!navigator.wakeLock) {
      segment.wakeLock = '浏览器未提供 Wake Lock'
      return
    }
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (signal.aborted) {
        await lock.release()
        return
      }
      if (lock.released) {
        this.pause('屏幕常亮已解除。')
        return
      }
      this.wakeLock = lock
      segment.wakeLock = '已请求并持有'
      lock.addEventListener('release', () => {
        segment.wakeLock = '已释放'
        this.pause('屏幕常亮已解除。')
      }, { once: true, signal })
    } catch (error) {
      if (!signal.aborted) segment.wakeLock = `不可用（${failureMessage(error)}）`
    }
  }

  collectionPoint(resetBehavior = false) {
    const segment = this.segment
    const at = performance.now()
    if (!segment || !segment.actual || this.status !== 'running' || at - this.lastFrame > maxObservationGapMs) return null
    if (resetBehavior) this.behavior = new BehaviorDiagnostics(this.settings.fewerReminders)
    return {
      at, epoch: segment.epoch, actual: segment.actual,
      faceFrames: segment.metrics.faceFrames, handFrames: segment.metrics.handFrames,
      errors: segment.metrics.errors,
    }
  }

  report(includeBehaviorDetails = false) {
    return {
      format: 'mindfulmeal-vision-diagnostics-v1',
      browser: navigator.userAgent,
      status: this.status,
      message: this.message,
      segments: this.segments.map(summarize),
      behavior: this.behavior.report(includeBehaviorDetails),
    }
  }
}
