import { expect, test } from 'vitest'
import { evaluateGuided, qualitySpan, reminderRule } from './guided-evaluation'
import type { Capture } from './guided-evaluation'
import type { MealEvent } from '../vision/meal-events'

const event = (time: number, epoch = 1): MealEvent => ({
  eventId: String(time), observationEpoch: epoch, contactAtMs: time,
  confirmedAtMs: time + 600, quality: 'continuous-single-target',
})

function capture(id: string, endMs: number): Capture {
  return {
    id, epoch: 1, startMs: 0, endMs, reference: [],
    referenceQuality: [qualitySpan(0, endMs, 1, 'valid')],
    model: { events: [], candidates: [], qualitySpans: [qualitySpan(0, endMs, 1, 'valid')] },
    acquisition: { actual: 'CPU', faceFrames: 300, handFrames: 150, errors: 0 },
  }
}

test('includes model dropouts and negative clips without credit for idle time, and excludes unlabelled time', () => {
  const meal = capture('meal', 10_000)
  meal.referenceQuality = [qualitySpan(0, 7000, 1, 'valid'), qualitySpan(7000, 8000, 1, 'unknown'), qualitySpan(8000, 10_000, 1, 'valid')]
  meal.reference = [1000, 3000, 5000].map((time) => ({ observationEpoch: 1, contactAtMs: time, withdrawnAtMs: time + 500 }))
  meal.model.events = [event(1100), event(3200), event(7500)]
  meal.model.qualitySpans = [qualitySpan(0, 4000, 1, 'valid'), qualitySpan(4000, 10_000, 1, 'unknown')]
  const negative = capture('drinking', 8000)
  negative.model.events = [event(5100)]

  const result = evaluateGuided([negative, meal], reminderRule.standardCooldownMs)
  expect(result.event).toMatchObject({ tp: 2, fp: 1, fn: 1, f1: 2 / 3, intervalMaeMs: 100, matchedIntervals: 1 })
  expect(result.coverage).toEqual({ measuredMs: 17_000, excludedMs: 1000, observableMs: 12_000, fraction: 12 / 17 })
  expect(result.segments.map(({ fp, fn }) => [fp, fn])).toEqual([[1, 0], [0, 1]])
  expect(result.reminders.recall).toBeNull()
  expect(result.ruleChecks.every(({ passed }) => passed)).toBe(true)
})

test('compares recorded candidates with a reference-only replay and counts candidates in negative clips', () => {
  const meal = capture('meal', 111_000)
  const contacts = [70, 78, 87, 95, 103].map((seconds) => seconds * 1000)
  meal.reference = contacts.map((time) => ({ observationEpoch: 1, contactAtMs: time, withdrawnAtMs: time + 500 }))
  const negative = capture('talking', 8000)
  const candidate = { atMs: 103_900, observationEpoch: 1, eventIds: [], intervalsMs: [], coverage: 1 }
  meal.model.candidates = [candidate]
  negative.model.candidates = [{ ...candidate, atMs: 5000 }]
  const result = evaluateGuided([meal, negative], reminderRule.lessFrequentCooldownMs)
  expect(result.reminders).toMatchObject({ expected: 1, found: 1, extra: 1, recall: 1, negativeCandidates: 1 })
  expect(result.event).toMatchObject({ tp: 0, fp: 0, fn: 5, precision: null, recall: 0, f1: 0, intervalMaeMs: null })
  expect(result.ruleChecks.every(({ passed }) => passed)).toBe(true)
})
