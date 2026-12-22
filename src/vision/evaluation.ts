import type { MealEvent } from './meal-events'
import { SilentReminders, reminderRule } from './silent-reminders.ts'
import type { Candidate, QualitySpan } from './silent-reminders'

export interface ReferenceEvent {
  observationEpoch: number
  contactAtMs: number
  withdrawnAtMs: number
}

interface LabeledSpan {
  observationEpoch: number
  startMs: number
  endMs: number
  kind: string
}

export interface EvaluationSession {
  id: string
  participant: string
  consent: true
  split: 'tuning' | 'holdout'
  configuration: string
  utensil: 'chopsticks' | 'spoon' | 'fork' | 'hand'
  device: string
  ios: string
  position: string
  light: string
  hardware: 'ios-safari' | 'desktop' | 'synthetic'
  cooldownMs: number
  referenceEvents: ReferenceEvent[]
  referenceQuality: QualitySpan[]
  negatives: LabeledSpan[]
  audioOnsetSamplesMs: number[]
  model: { events: MealEvent[]; qualitySpans: QualitySpan[] }
}

export interface Dataset {
  frozenVersion: string
  ruleVersion: string
  sessions: EvaluationSession[]
}

function inSpan(time: number, epoch: number, span: { startMs: number; endMs: number; observationEpoch: number }) {
  return time >= span.startMs && time < span.endMs && epoch === span.observationEpoch
}

export function matchTimes<T, R>(
  actual: T[], expected: R[], actualTime: (entry: T) => number, expectedTime: (entry: R) => number,
  allowance: number,
) {
  const predictions = [...actual].sort((a, b) => actualTime(a) - actualTime(b))
  const references = [...expected].sort((a, b) => expectedTime(a) - expectedTime(b))
  const matches: [T, R][] = []
  let i = 0
  let j = 0
  while (i < predictions.length && j < references.length) {
    const delta = actualTime(predictions[i]) - expectedTime(references[j])
    if (delta < -allowance) i++
    else if (delta > allowance) j++
    else matches.push([predictions[i++], references[j++]])
  }
  return { matches, tp: matches.length, fp: predictions.length - matches.length, fn: references.length - matches.length }
}

export function replay(spans: QualitySpan[], events: MealEvent[], cooldownMs: number) {
  const engine = new SilentReminders(cooldownMs)
  const candidates: Candidate[] = []
  const timeline = [...spans].sort((a, b) => a.startMs - b.startMs)
  const sortedEvents = [...events].sort((a, b) => a.confirmedAtMs - b.confirmedAtMs)
  let index = 0

  for (let i = 0; i < timeline.length; i++) {
    const span = timeline[i]
    const next = timeline[i + 1]
    const contiguous = next?.startMs === span.endMs && next.observationEpoch === span.observationEpoch
    engine.observe(span.startMs, span.observationEpoch, span.quality)
    while (sortedEvents[index]?.confirmedAtMs < span.startMs) index++
    let at = span.startMs
    while (at < span.endMs) {
      while (sortedEvents[index]?.confirmedAtMs === at) {
        const event = sortedEvents[index++]
        const candidate = engine.accept(event, at)
        if (candidate) candidates.push(candidate)
      }
      const eventAt = sortedEvents[index]?.confirmedAtMs ?? Infinity
      at = Math.min(at + 250, eventAt, span.endMs)
      if (at < span.endMs) engine.observe(at, span.observationEpoch, span.quality)
    }
    if (!contiguous) engine.observe(span.endMs, span.observationEpoch, 'unknown')
  }
  return candidates
}

const negativeKinds = [
  'talking', 'drinking', 'wiping', 'face-touch', 'missed-mouth', 'occlusion', 'bystander',
]

function observedMs(spans: QualitySpan[], quality?: QualitySpan['quality']) {
  return spans.filter((span) => quality === undefined || span.quality === quality)
    .reduce((total, span) => total + span.endMs - span.startMs, 0)
}

function lengthOfUnion(spans: LabeledSpan[]) {
  let total = 0
  let end = -Infinity
  for (const span of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    total += Math.max(0, span.endMs - Math.max(span.startMs, end))
    end = Math.max(end, span.endMs)
  }
  return total
}

function p95(samples: number[]) {
  if (!samples.length) return null
  return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]
}

function wilson95(hits: number, count: number) {
  if (!count) return null
  const p = hits / count
  const z = 1.96
  const center = p + z * z / (2 * count)
  const radius = z * Math.sqrt((p * (1 - p) + z * z / (4 * count)) / count)
  const scale = 1 + z * z / count
  return [Math.max(0, (center - radius) / scale), Math.min(1, (center + radius) / scale)]
}

function validateTimeline(spans: QualitySpan[], id: string) {
  let end = -Infinity
  let epoch = 0
  for (const span of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    if (!Number.isFinite(span.startMs) || !Number.isFinite(span.endMs) || span.endMs <= span.startMs ||
      span.startMs < end || !Number.isInteger(span.observationEpoch) || span.observationEpoch < 1 ||
      span.observationEpoch < epoch || !['valid', 'gap', 'unknown'].includes(span.quality)) {
      throw new Error(`Invalid time or overlapping quality intervals in ${id}`)
    }
    end = span.endMs
    epoch = span.observationEpoch
  }
}

export function evaluate(dataset: Dataset) {
  if (!dataset.frozenVersion || dataset.ruleVersion !== reminderRule.version || !Array.isArray(dataset.sessions)) {
    throw new Error('Supply the frozen configuration identifier and matching reminder rule version')
  }
  const sessionIds = new Set<string>()
  for (const session of dataset.sessions) {
    if (session.consent !== true || !session.id || !session.participant || sessionIds.has(session.id) ||
      !session.configuration || !session.device || !session.ios || !session.position || !session.light ||
      !['tuning', 'holdout'].includes(session.split) || !['chopsticks', 'spoon', 'fork', 'hand'].includes(session.utensil) ||
      !['ios-safari', 'desktop', 'synthetic'].includes(session.hardware) ||
      ![reminderRule.standardCooldownMs, reminderRule.lessFrequentCooldownMs].includes(session.cooldownMs)) {
      throw new Error(`Missing metadata, consent, or unique ID for session ${session.id}`)
    }
    sessionIds.add(session.id)
    validateTimeline(session.referenceQuality, session.id)
    validateTimeline(session.model.qualitySpans, session.id)
    if (session.referenceEvents.some((event) => !Number.isFinite(event.contactAtMs) ||
      !Number.isFinite(event.withdrawnAtMs) || event.withdrawnAtMs < event.contactAtMs) ||
      session.model.events.some((event) => !Number.isFinite(event.contactAtMs) ||
        !Number.isFinite(event.confirmedAtMs) || event.confirmedAtMs < event.contactAtMs) ||
      session.negatives.some((span) => !Number.isFinite(span.startMs) || !Number.isFinite(span.endMs) ||
        span.endMs <= span.startMs || !negativeKinds.includes(span.kind)) ||
      session.audioOnsetSamplesMs.some((ms) => !Number.isFinite(ms) || ms < 0)) {
      throw new Error(`Invalid event, negative span or audio timing in ${session.id}`)
    }
  }

  const tuning = new Set(dataset.sessions.filter((s) => s.split === 'tuning').map((s) => s.participant))
  const holdout = dataset.sessions.filter((session) => session.split === 'holdout')
  const configurations = new Map<string, EvaluationSession[]>()
  for (const session of holdout) {
    const key = JSON.stringify([session.utensil, session.configuration, session.cooldownMs])
    const group = configurations.get(key)
    if (group) group.push(session)
    else configurations.set(key, [session])
  }

  return {
    frozenVersion: dataset.frozenVersion,
    ruleVersion: dataset.ruleVersion,
    status: holdout.length ? 'EVALUATED' : 'NOT RUN',
    configurations: [...configurations.values()].map((sessions) => {
      let tp = 0, fp = 0, fn = 0
      let observableTp = 0, observableFp = 0, observableFn = 0
      let extra = 0, opportunities = 0, found = 0, negativeMs = 0, negativeCandidates = 0
      let effectiveMs = 0, observationMs = 0, excludedMs = 0, excludedSegments = 0, invalidCandidates = 0
      const confirmedDelay: number[] = []
      const negativeLabels = new Set<string>()
      const divide = (numerator: number, denominator: number) => denominator ? numerator / denominator : null

      for (const session of sessions) {
        const unavailable = session.referenceQuality.filter(({ quality }) => quality === 'unknown')
        excludedMs += observedMs(unavailable)
        excludedSegments += unavailable.length
        observationMs += observedMs(session.model.qualitySpans)
        effectiveMs += observedMs(session.model.qualitySpans, 'valid')
        negativeMs += lengthOfUnion(session.negatives)
        for (const { kind } of session.negatives) negativeLabels.add(kind)
        const manualEvents = session.referenceEvents
          .filter((event) => !unavailable.some((span) => inSpan(event.contactAtMs, event.observationEpoch, span)))
        const modelEvents = session.model.events
          .filter((event) => !unavailable.some((span) => inSpan(event.contactAtMs, event.observationEpoch, span)))
        const epochs = new Set([...manualEvents, ...modelEvents].map((event) => event.observationEpoch))
        const visible = session.model.qualitySpans.filter(({ quality }) => quality === 'valid')
        const observed = (event: { observationEpoch: number; contactAtMs: number }) =>
          visible.some((span) => inSpan(event.contactAtMs, event.observationEpoch, span))
        const contact = (event: ReferenceEvent | MealEvent) => event.contactAtMs

        for (const epoch of epochs) {
          const actual = modelEvents.filter((event) => event.observationEpoch === epoch)
          const expected = manualEvents.filter((event) => event.observationEpoch === epoch)
          const matches = matchTimes<MealEvent, ReferenceEvent>(actual, expected, contact, contact, 1000)
          tp += matches.tp
          fp += matches.fp
          fn += matches.fn
          for (const [model, manual] of matches.matches) {
            confirmedDelay.push(model.confirmedAtMs - manual.withdrawnAtMs)
          }
          const subset = matchTimes(actual.filter(observed), expected.filter(observed), contact, contact, 1000)
          observableTp += subset.tp
          observableFp += subset.fp
          observableFn += subset.fn
        }

        const reference = replay(session.referenceQuality, manualEvents.map((event, i) => ({
          ...event, confirmedAtMs: event.withdrawnAtMs, eventId: `reference-${i}`, quality: 'continuous-single-target',
        })), session.cooldownMs)
        const actual = replay(session.model.qualitySpans, modelEvents, session.cooldownMs)
        for (const epoch of new Set([...reference, ...actual].map((entry) => entry.observationEpoch))) {
          const match = matchTimes(actual.filter((entry) => entry.observationEpoch === epoch),
            reference.filter((entry) => entry.observationEpoch === epoch), (entry) => entry.atMs, (entry) => entry.atMs, 5000)
          found += match.tp
          extra += match.fp
          opportunities += match.tp + match.fn
        }
        negativeCandidates += actual.filter((entry) =>
          session.negatives.some((span) => inSpan(entry.atMs, entry.observationEpoch, span))).length
        invalidCandidates += actual.filter((entry) => !visible.some((span) =>
          inSpan(entry.atMs, entry.observationEpoch, span))).length
      }

      const precision = divide(tp, tp + fp)
      const recall = divide(tp, tp + fn)
      const extraPerHour = divide(extra * 3_600_000, effectiveMs)
      const opportunityRecall = divide(found, opportunities)
      const participants = [...new Set(sessions.map((session) => session.participant))]
      const audio = sessions.flatMap((session) => session.audioOnsetSamplesMs)
      const missingEvidence = [
        ...(!tuning.size || !participants.some((participant) => !tuning.has(participant)) ? ['holdout-participant'] : []),
        ...(new Set([...tuning, ...participants]).size < 3 ? ['participants'] : []),
        ...(sessions.some(({ hardware }) => hardware !== 'ios-safari') ? ['target-device'] : []),
        ...(tp + fn < 100 ? ['reference-events'] : []),
        ...(negativeMs < 3_600_000 ? ['negative-duration'] : []),
        ...negativeKinds.filter((kind) => !negativeLabels.has(kind)),
        ...(opportunities < 20 ? ['reference-opportunities'] : []),
        ...(!audio.length ? ['audio-onset'] : []),
      ]
      const confirmationP95Ms = p95(confirmedDelay)
      const audioOnsetP95Ms = p95(audio)
      const passed = precision !== null && precision >= 0.9 && recall !== null && recall >= 0.85 &&
        extraPerHour !== null && extraPerHour <= 1 && opportunityRecall !== null && opportunityRecall >= 0.8 &&
        negativeCandidates === 0 && invalidCandidates === 0 && confirmationP95Ms !== null && confirmationP95Ms <= 1000 &&
        confirmedDelay.every((delay) => delay >= 0) && audioOnsetP95Ms !== null && audioOnsetP95Ms <= 1000

      return {
        configuration: sessions[0].configuration,
        utensil: sessions[0].utensil,
        cooldownMs: sessions[0].cooldownMs,
        status: missingEvidence.length ? 'INSUFFICIENT EVIDENCE' : passed ? 'PASS' : 'FAIL',
        missingEvidence,
        devices: [...new Set(sessions.map(({ device, ios }) => `${device} / ${ios}`))],
        positions: [...new Set(sessions.map(({ position }) => position))],
        lighting: [...new Set(sessions.map(({ light }) => light))],
        participantCount: participants.length,
        sessionCount: sessions.length,
        eventCounts: { tp, fp, fn, precision, recall,
          precisionCI95: wilson95(tp, tp + fp), recallCI95: wilson95(tp, tp + fn) },
        observableSubset: { tp: observableTp, fp: observableFp, fn: observableFn,
          precision: divide(observableTp, observableTp + observableFp), recall: divide(observableTp, observableTp + observableFn) },
        observation: { observationMs, effectiveMs, coverage: divide(effectiveMs, observationMs), excludedMs, excludedSegments },
        timing: { confirmationP95Ms, audioOnsetP95Ms, audioSamples: audio.length },
        reminders: { opportunities, found, extra, extraPerHour, opportunityRecall, negativeMs, negativeCandidates, invalidCandidates },
      }
    }),
  }
}
