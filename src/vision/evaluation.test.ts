import { expect, test } from 'vitest'
import { evaluate, matchTimes, replay } from './evaluation'
import type { EvaluationSession } from './evaluation'
import type { MealEvent } from './meal-events'
import type { QualitySpan } from './silent-reminders'

const time = (ms: number) => ms
const events: MealEvent[] = [70, 78, 87, 95, 103].map((seconds, i) => ({
  eventId: `model-${i}`,
  observationEpoch: 1,
  contactAtMs: seconds * 1000,
  confirmedAtMs: seconds * 1000 + 100,
  quality: 'continuous-single-target',
}))
const full: QualitySpan[] = [{ observationEpoch: 1, startMs: 0, endMs: 110_000, quality: 'valid' }]

test('match windows are inclusive and duplicate predictions remain false positives', () => {
  expect(matchTimes([9000, 9300, 31_001], [10_000, 30_000], time, time, 1000)).toMatchObject({
    tp: 1, fp: 2, fn: 1,
  })
})

test('replays frozen timelines and counts an opportunity missed during unknown tracking', () => {
  const modelTimeline: QualitySpan[] = [
    { observationEpoch: 1, startMs: 0, endMs: 96_000, quality: 'valid' },
    { observationEpoch: 1, startMs: 96_000, endMs: 110_000, quality: 'unknown' },
  ]
  expect(replay(full, events, 120_000)).toHaveLength(1)
  expect(replay(modelTimeline, events, 120_000)).toHaveLength(0)
  const session: EvaluationSession = {
    id: 'synthetic-1', participant: 'test', consent: true, split: 'holdout', configuration: 'test',
    utensil: 'fork', device: 'test machine', ios: 'none', position: 'test', light: 'test',
    hardware: 'synthetic', cooldownMs: 120_000, referenceQuality: full, negatives: [],
    audioOnsetSamplesMs: [], model: { events: events.slice(0, 4), qualitySpans: modelTimeline },
    referenceEvents: events.map((entry) => ({ ...entry, withdrawnAtMs: entry.confirmedAtMs - 40 })),
  }
  const [result] = evaluate({ frozenVersion: 'synthetic', ruleVersion: 'reminder-rule-v1', sessions: [session] }).configurations
  expect(result).toMatchObject({
    status: 'INSUFFICIENT EVIDENCE',
    eventCounts: { tp: 4, fp: 0, fn: 1, precision: 1, recall: 0.8 },
    observableSubset: { tp: 4, fp: 0, fn: 0 },
    reminders: { opportunities: 1, found: 0, extra: 0 },
  })
})
