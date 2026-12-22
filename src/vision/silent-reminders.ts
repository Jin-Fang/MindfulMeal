import manifest from './asset-manifest.json' with { type: 'json' }
import type { MealEvent, Quality } from './meal-events'

export const reminderRule = manifest.reminder
const gapResetMs = 1000

export interface Candidate {
  atMs: number
  observationEpoch: number
  eventIds: string[]
  intervalsMs: number[]
  coverage: number
}

export interface QualitySpan {
  startMs: number
  endMs: number
  quality: Quality
  observationEpoch: number
}

export class SilentReminders {
  private readonly recentEvents: MealEvent[] = []
  private readonly seen = new Set<string>()
  private readonly validSpans: { startMs: number; endMs: number }[] = []
  private readonly spans: QualitySpan[] = []
  private last?: { at: number; epoch: number; quality: Quality }
  private lastVirtualPlayback = -Infinity
  private lastAcceptedContact = -Infinity
  private validMs = 0
  private observedMs = 0
  private gapFrom: number | undefined
  private rewarmFrom: number | undefined
  private rewarmed = false
  private simulatedPlays = 0

  private readonly cooldownMs: number

  constructor(cooldownMs = reminderRule.standardCooldownMs) {
    this.cooldownMs = cooldownMs
  }

  private clearWindow() {
    this.recentEvents.length = 0
    this.validSpans.length = 0
    this.rewarmFrom = undefined
    this.rewarmed = false
    this.lastAcceptedContact = -Infinity
  }

  reset() {
    this.clearWindow()
    this.gapFrom = undefined
    this.last = undefined
  }

  observe(at: number, epoch: number, quality: Quality) {
    const previous = this.last
    if (previous && at < previous.at) {
      this.reset()
      return
    }
    if (!previous || previous.epoch !== epoch || at - previous.at > gapResetMs) {
      this.reset()
    } else if (at > previous.at) {
      this.observedMs += at - previous.at
      const spanQuality = previous.quality === quality ? quality : 'gap'
      const lastSpan = this.spans.at(-1)
      if (lastSpan?.quality === spanQuality && lastSpan.endMs === previous.at && lastSpan.observationEpoch === epoch) {
        lastSpan.endMs = at
      } else {
        this.spans.push({ startMs: previous.at, endMs: at, quality: spanQuality, observationEpoch: epoch })
      }
      if (spanQuality === 'valid') {
        this.validMs += at - previous.at
        const last = this.validSpans.at(-1)
        if (last?.endMs === previous.at) last.endMs = at
        else this.validSpans.push({ startMs: previous.at, endMs: at })
      }
    }
    this.last = { at, epoch, quality }
    if (quality === 'unknown') {
      this.clearWindow()
      this.gapFrom = undefined
    } else if (quality === 'gap') {
      this.gapFrom ??= at
      if (!this.rewarmed) this.rewarmFrom = undefined
      if (at - this.gapFrom > gapResetMs) this.clearWindow()
    } else {
      if (this.gapFrom !== undefined && at - this.gapFrom > gapResetMs) this.clearWindow()
      this.gapFrom = undefined
      this.rewarmFrom ??= at
      if (at - this.rewarmFrom >= reminderRule.rewarmMs) this.rewarmed = true
    }

    while (this.validSpans.length && this.validSpans[0].endMs < at - reminderRule.windowMs - gapResetMs) {
      this.validSpans.shift()
    }
  }

  accept(event: MealEvent, now: number): Candidate | null {
    if (this.seen.has(event.eventId)) return null
    this.seen.add(event.eventId)
    if (this.last?.quality !== 'valid' || this.last.epoch !== event.observationEpoch ||
      this.rewarmFrom === undefined || event.contactAtMs < this.rewarmFrom ||
      event.confirmedAtMs < event.contactAtMs || now < event.confirmedAtMs) return null
    if (event.contactAtMs <= this.lastAcceptedContact) {
      this.clearWindow()
      return null
    }
    this.lastAcceptedContact = event.contactAtMs
    this.recentEvents.push(event)
    while (this.recentEvents.length && (this.recentEvents.length > reminderRule.windowEvents ||
      now - this.recentEvents[0].contactAtMs > reminderRule.windowMs)) this.recentEvents.shift()

    if (this.recentEvents.length < reminderRule.windowEvents ||
      this.validMs < reminderRule.warmupMs || !this.rewarmed ||
      this.simulatedPlays >= reminderRule.maxPerMeal ||
      now - event.confirmedAtMs > reminderRule.maxPlaybackDelayMs ||
      now - this.lastVirtualPlayback < this.cooldownMs) return null

    const start = this.recentEvents[0].contactAtMs
    const end = event.contactAtMs
    const coverage = this.validSpans.reduce((sum, span) =>
      sum + Math.max(0, Math.min(span.endMs, end) - Math.max(span.startMs, start)), 0) / (end - start)
    const intervalsMs = this.recentEvents.slice(1).map((entry, i) => entry.contactAtMs - this.recentEvents[i].contactAtMs)
    if (coverage < reminderRule.minimumCoverage || intervalsMs.at(-1)! >= reminderRule.shortIntervalMs ||
      intervalsMs.filter((ms) => ms < reminderRule.shortIntervalMs).length < reminderRule.minimumShortIntervals) return null

    const candidate = { atMs: now, observationEpoch: event.observationEpoch,
      eventIds: this.recentEvents.map(({ eventId }) => eventId), intervalsMs, coverage }
    this.lastVirtualPlayback = now
    this.simulatedPlays++
    this.recentEvents.length = 0
    return candidate
  }

  summary() {
    return { quality: this.last?.quality ?? 'unknown', validMs: this.validMs, observedMs: this.observedMs,
      coverage: this.observedMs ? this.validMs / this.observedMs : null, candidateCount: this.simulatedPlays }
  }

  qualitySpans() {
    return this.spans.map((span) => ({ ...span }))
  }
}
