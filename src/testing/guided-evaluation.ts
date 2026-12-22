import { matchTimes, replay } from '../vision/evaluation'
import type { ReferenceEvent } from '../vision/evaluation'
import { percentile } from '../vision/frame-loop'
import { reminderRule } from '../vision/silent-reminders'
import type { Candidate, QualitySpan } from '../vision/silent-reminders'
import type { MealEvent } from '../vision/meal-events'

export const mealStep = { id: 'meal', title: '连续用餐', durationMs: 90_000 }
export const negativeSteps = [
  { id: 'talking', title: '说话', prompt: '自然说几句话，可以像平时一样打手势。' },
  { id: 'drinking', title: '喝水', prompt: '用杯子喝一口水，再放下杯子。' },
  { id: 'wiping', title: '擦嘴', prompt: '用纸巾擦嘴，再放下纸巾。' },
  { id: 'face-touch', title: '摸脸', prompt: '摸一下嘴边或下巴，再把手放下。' },
  { id: 'missed-mouth', title: '夹菜未入口', prompt: '把食物送近嘴边，保持未接触，再移开。' },
  { id: 'occlusion', title: '遮挡', prompt: '用手短暂遮住下半张脸，再移开。' },
  { id: 'bystander', title: '旁人入镜', prompt: '请一位同意测试的人从背景走过，测试者保持在画面中。' },
]
export const negativeDurationMs = 8_000
export const minimumMealEvents = 5

export interface Capture {
  id: string
  epoch: number
  startMs: number
  endMs: number
  reference: ReferenceEvent[]
  referenceQuality: QualitySpan[]
  model: { events: MealEvent[]; candidates: Candidate[]; qualitySpans: QualitySpan[] }
  acquisition: { actual: 'CPU' | 'GPU'; faceFrames: number; handFrames: number; errors: number }
}

export function qualitySpan(startMs: number, endMs: number, observationEpoch: number, quality: QualitySpan['quality']): QualitySpan {
  return { startMs, endMs, observationEpoch, quality }
}

export function inSpan(at: number, span: { startMs: number; endMs: number }) {
  return at >= span.startMs && at < span.endMs
}

const divide = (number: number, total: number) => total > 0 ? number / total : null
const duration = ({ startMs, endMs }: { startMs: number; endMs: number }) => endMs - startMs

function checkReminderRules(cooldownMs: number) {
  const short = [70, 78, 87, 95, 103]
  const nextMeal = [0, 8, 16, 24, 32].map((time) => 103 + cooldownMs / 1000 + time)
  const scenarios = [
    { label: '连续短间隔触发', times: short, expected: 1 },
    { label: '热身期间保持静默', times: [12, 19, 26, 33, 40], expected: 0 },
    { label: '四次事件保持静默', times: short.slice(0, 4), expected: 0 },
    { label: '最新间隔恰好 10 秒保持静默', times: [70, 78, 87, 95, 105], expected: 0 },
    { label: '遮挡后不沿用之前的窗口', times: short, interrupt: true, expected: 0 },
    { label: '冷却期间不重复触发', times: [...short, 120, 128, 136, 144, 152], expected: 1 },
    { label: '冷却结束后重新识别', times: [...short, ...nextMeal], expected: 2 },
  ]
  return scenarios.map(({ label, times, expected, interrupt }) => {
    const end = (times.at(-1)! + 1) * 1000
    const spans = interrupt ? [qualitySpan(0, 97_000, 1, 'valid'), qualitySpan(97_000, 100_000, 1, 'unknown'),
      qualitySpan(100_000, end, 1, 'valid')] : [qualitySpan(0, end, 1, 'valid')]
    const events = times.map((time, index): MealEvent => ({
      eventId: String(index), observationEpoch: 1, contactAtMs: time * 1000,
      confirmedAtMs: time * 1000 + 100, quality: 'continuous-single-target',
    }))
    const count = replay(spans, events, cooldownMs).length
    return { label, expected, count, passed: count === expected }
  })
}

export function evaluateGuided(captures: Capture[], cooldownMs: number) {
  let tp = 0
  let fp = 0
  let fn = 0
  let measuredMs = 0
  let observableMs = 0
  let excludedMs = 0
  let expectedCandidates = 0
  let foundCandidates = 0
  let extraCandidates = 0
  let candidatesWithoutTracking = 0
  let negativeMs = 0
  let negativeCandidates = 0
  const contactErrors: number[] = []
  const confirmationDelays: number[] = []
  const intervalErrors: number[] = []

  const segments = captures.map((capture) => {
    const { reference, referenceQuality, model, epoch, startMs, endMs } = capture
    const meal = capture.id === mealStep.id
    const unlabelled = referenceQuality.filter(({ quality }) => quality === 'unknown')
    const excluded = unlabelled.reduce((total, span) => total + duration(span), 0)
    excludedMs += excluded
    measuredMs += endMs - startMs - excluded
    const visible = model.qualitySpans.filter(({ quality }) => quality === 'valid')
    for (const span of visible) {
      const unavailable = unlabelled.reduce((total, gap) =>
        total + Math.max(0, Math.min(gap.endMs, span.endMs) - Math.max(gap.startMs, span.startMs)), 0)
      observableMs += duration(span) - unavailable
    }
    const scorable = (at: number) => inSpan(at, capture) && !unlabelled.some((span) => inSpan(at, span))
    const actual = model.events.filter((event) => event.observationEpoch === epoch && scorable(event.contactAtMs))
    const expected = reference.filter((event) => event.observationEpoch === epoch && scorable(event.contactAtMs))
    const contactAt = (event: ReferenceEvent | MealEvent) => event.contactAtMs
    const result = matchTimes(actual, expected, contactAt, contactAt, 1000)
    tp += result.tp
    fp += result.fp
    fn += result.fn

    const actualIndices = new Map(actual.map((event, index) => [event, index]))
    const expectedIndices = new Map(expected.map((event, index) => [event, index]))
    for (const [index, [prediction, truth]] of result.matches.entries()) {
      contactErrors.push(Math.abs(prediction.contactAtMs - truth.contactAtMs))
      confirmationDelays.push(prediction.confirmedAtMs - truth.withdrawnAtMs)
      const previous = result.matches[index - 1]
      if (previous && actualIndices.get(prediction)! - actualIndices.get(previous[0])! === 1 &&
        expectedIndices.get(truth)! - expectedIndices.get(previous[1])! === 1 &&
        !unlabelled.some((span) => span.startMs < truth.contactAtMs && span.endMs > previous[1].contactAtMs)) {
        intervalErrors.push(Math.abs(
          (prediction.contactAtMs - previous[0].contactAtMs) - (truth.contactAtMs - previous[1].contactAtMs),
        ))
      }
    }

    const candidates = model.candidates.filter((candidate) => candidate.observationEpoch === epoch && scorable(candidate.atMs))
    const opportunities = meal ? replay(referenceQuality, expected.map((event, index) => ({
      ...event, confirmedAtMs: event.withdrawnAtMs, eventId: String(index), quality: 'continuous-single-target',
    })), cooldownMs) : []
    const reminders = matchTimes(candidates, opportunities, ({ atMs }) => atMs, ({ atMs }) => atMs, 5000)
    expectedCandidates += opportunities.length
    foundCandidates += reminders.tp
    extraCandidates += reminders.fp
    candidatesWithoutTracking += model.candidates.filter((candidate) => candidate.observationEpoch === epoch &&
      !visible.some((span) => inSpan(candidate.atMs, span) || candidate.atMs === span.endMs)).length
    if (!meal) {
      negativeMs += endMs - startMs
      negativeCandidates += candidates.length
    }

    const matchedModel = new Set(result.matches.map(([prediction]) => prediction))
    const matchedReference = new Set(result.matches.map(([, truth]) => truth))
    const timeline = [
      ...result.matches.map(([prediction, truth]) => ({ atMs: truth.contactAtMs - startMs, kind: 'matched' as const,
        offsetMs: prediction.contactAtMs - truth.contactAtMs })),
      ...actual.filter((entry) => !matchedModel.has(entry)).map((entry) => ({ atMs: entry.contactAtMs - startMs, kind: 'extra' as const, offsetMs: null })),
      ...expected.filter((entry) => !matchedReference.has(entry)).map((entry) => ({ atMs: entry.contactAtMs - startMs, kind: 'missed' as const, offsetMs: null })),
    ].sort((a, b) => a.atMs - b.atMs)
    const windows = []
    if (meal) {
      const width = 30_000
      for (let fromMs = 0; fromMs < endMs - startMs; fromMs += width) {
        const toMs = Math.min(fromMs + width, endMs - startMs)
        const counts = { matched: 0, extra: 0, missed: 0 }
        for (const item of timeline) {
          if (item.atMs >= fromMs && item.atMs < toMs) counts[item.kind]++
        }
        windows.push({ fromMs, toMs, ...counts })
      }
    }

    return { id: capture.id, durationMs: endMs - startMs, tp: result.tp, fp: result.fp, fn: result.fn,
      expectedCandidates: opportunities.length, foundCandidates: reminders.tp, extraCandidates: reminders.fp, timeline, windows }
  })

  return {
    status: 'exploratory' as const,
    event: { tp, fp, fn, precision: divide(tp, tp + fp), recall: divide(tp, tp + fn),
      f1: divide(2 * tp, 2 * tp + fp + fn), contactP95Ms: percentile(contactErrors, 0.95),
      confirmationP95Ms: percentile(confirmationDelays, 0.95),
      earlyConfirmations: confirmationDelays.filter((delay) => delay < 0).length,
      intervalMaeMs: divide(intervalErrors.reduce((total, error) => total + error, 0), intervalErrors.length),
      matchedIntervals: intervalErrors.length },
    coverage: { measuredMs, excludedMs, observableMs, fraction: divide(observableMs, measuredMs) },
    reminders: { expected: expectedCandidates, found: foundCandidates, extra: extraCandidates,
      recall: divide(foundCandidates, expectedCandidates), negativeMs, negativeCandidates, candidatesWithoutTracking },
    ruleChecks: checkReminderRules(cooldownMs),
    segments,
  }
}

export { reminderRule }
