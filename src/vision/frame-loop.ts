import type { Landmarkers } from './landmarkers'
import type { ModelFrames } from './observations'
import { maxFrameAgeMs } from './observations'

export const modes = {
  power: { face: 3, hand: 2 },
  balanced: { face: 5, hand: 3 },
  precision: { face: 10, hand: 5 },
}
export type Mode = keyof typeof modes

const maxTimingSamples = 2048

export function makeMetrics() {
  return {
    faceFrames: 0, handFrames: 0, faceHits: 0, handHits: 0,
    sourceFrames: 0, skippedFrames: 0, missedFrames: null as number | null,
    staleFrames: 0, errors: 0, consecutiveErrors: 0, maxConsecutiveErrors: 0,
    samplingFactor: 1, faces: null as number | null, hands: null as number | null,
    faceMs: [] as number[], handMs: [] as number[],
  }
}
export type Metrics = ReturnType<typeof makeMetrics>

export function percentile(samples: number[], p: number) {
  if (!samples.length) return null
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.ceil(p * sorted.length) - 1]
}

function record(samples: number[], duration: number) {
  if (samples.length === maxTimingSamples) samples.shift()
  samples.push(duration)
}

export function runFrameLoop({
  video, models, mode, metrics, onSample, onFailure,
}: {
  video: HTMLVideoElement
  models: Landmarkers
  mode: Mode
  metrics: Metrics
  onSample: (frames: ModelFrames, now: number, sampled: boolean) => void
  onFailure: (error: unknown) => void
}) {
  let stopped = false
  let handle = 0
  let previousPresentation = 0
  let previousMediaTime = -1
  let clockOffset: number | undefined
  let previousSource = -Infinity
  let previousFace = -Infinity
  let previousHand = -Infinity
  let stableSamples = 0
  let frames: ModelFrames = {}
  const usesVideoCallback = typeof video.requestVideoFrameCallback === 'function'

  function sample(sourceAt: number, presentedFrames?: number) {
    if (stopped || sourceAt <= previousSource) return
    previousSource = sourceAt
    metrics.sourceFrames++
    if (presentedFrames !== undefined) {
      metrics.missedFrames = (metrics.missedFrames ?? 0) +
        (previousPresentation ? Math.max(0, presentedFrames - previousPresentation - 1) : 0)
      previousPresentation = presentedFrames
    }

    const start = performance.now()
    if (start - sourceAt > maxFrameAgeMs) {
      metrics.staleFrames++
      onSample({}, start, false)
      return
    }
    const sampleFace = sourceAt - previousFace >= 1000 / modes[mode].face * metrics.samplingFactor
    const sampleHand = sourceAt - previousHand >= 1000 / modes[mode].hand * metrics.samplingFactor
    if (!sampleFace && !sampleHand) {
      metrics.skippedFrames++
      onSample(frames, start, false)
      return
    }

    try {
      if (sampleFace) {
        previousFace = sourceAt
        const before = performance.now()
        const data = models.face.detectForVideo(video, sourceAt)
        record(metrics.faceMs, performance.now() - before)
        frames.face = { at: sourceAt, data }
        metrics.faceFrames++
        metrics.faces = data.faceLandmarks.length
        if (metrics.faces === 1) metrics.faceHits++
      }
      if (sampleHand) {
        previousHand = sourceAt
        const before = performance.now()
        const data = models.hand.detectForVideo(video, sourceAt)
        record(metrics.handMs, performance.now() - before)
        frames.hands = { at: sourceAt, data }
        metrics.handFrames++
        metrics.hands = data.landmarks.length
        if (metrics.hands > 0) metrics.handHits++
      }
      metrics.consecutiveErrors = 0
    } catch (error) {
      metrics.errors++
      metrics.consecutiveErrors++
      metrics.maxConsecutiveErrors = Math.max(metrics.maxConsecutiveErrors, metrics.consecutiveErrors)
      metrics.faces = metrics.hands = null
      frames = {}
      onSample(frames, performance.now(), true)
      if (metrics.consecutiveErrors >= 3) onFailure(error)
      return
    }

    const now = performance.now()
    if (now - start > 55) {
      metrics.samplingFactor = Math.min(2, metrics.samplingFactor + 0.25)
      stableSamples = 0
    } else if (++stableSamples >= 20) {
      metrics.samplingFactor = Math.max(1, metrics.samplingFactor - 0.25)
      stableSamples = 0
    }
    onSample(frames, now, true)
  }

  function schedule() {
    if (stopped) return
    if (usesVideoCallback) {
      handle = video.requestVideoFrameCallback((_now, frame) => {
        sample(frame.presentationTime, frame.presentedFrames)
        schedule()
      })
    } else {
      handle = requestAnimationFrame((now) => {
        if (video.readyState >= 2 && video.currentTime > previousMediaTime) {
          previousMediaTime = video.currentTime
          clockOffset ??= now - video.currentTime * 1000
          sample(clockOffset + video.currentTime * 1000)
        }
        schedule()
      })
    }
  }

  schedule()
  return () => {
    stopped = true
    if (usesVideoCallback) video.cancelVideoFrameCallback(handle)
    else cancelAnimationFrame(handle)
    frames = {}
  }
}
