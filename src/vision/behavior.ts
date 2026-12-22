import { MealEventDetector, TrackingFeatures } from './meal-events'
import type { MealEvent } from './meal-events'
import { maxObservationGapMs } from './observations'
import type { ModelFrames } from './observations'
import { SilentReminders, reminderRule } from './silent-reminders'
import type { Candidate } from './silent-reminders'

export class BehaviorDiagnostics {
  private readonly features = new TrackingFeatures()
  private readonly detector = new MealEventDetector()
  private readonly reminders: SilentReminders
  private readonly events: MealEvent[] = []
  private readonly candidates: Candidate[] = []
  private lastFrame?: number

  constructor(private readonly fewerReminders = false) {
    this.reminders = new SilentReminders(fewerReminders ? reminderRule.lessFrequentCooldownMs : reminderRule.standardCooldownMs)
  }

  interrupt(epoch: number, at: number) {
    this.features.reset()
    this.detector.reset()
    this.reminders.observe(at, epoch, 'unknown')
    this.lastFrame = undefined
  }

  observe(frames: ModelFrames, now: number, epoch: number, aspect: number) {
    if (this.lastFrame !== undefined && now - this.lastFrame > maxObservationGapMs) this.interrupt(epoch, now)
    this.lastFrame = now

    if ((!frames.face && !frames.hands) || !Number.isFinite(aspect) || aspect <= 0) {
      this.interrupt(epoch, now)
      return
    }
    const observation = this.features.observe(frames, now, aspect)
    const result = observation.feature ? this.detector.sample(observation.feature, epoch, now) : undefined
    const quality = result?.quality ?? observation.quality
    this.reminders.observe(now, epoch, quality)
    if (quality === 'unknown') this.detector.reset()
    if (!result?.event) return

    this.events.push(result.event)
    const candidate = this.reminders.accept(result.event, now)
    if (candidate) this.candidates.push(candidate)
  }

  summary() {
    return { ...this.reminders.summary(), eventCount: this.events.length }
  }

  report(includeDetails: boolean) {
    return {
      rule: reminderRule.version,
      cooldownMs: this.fewerReminders ? reminderRule.lessFrequentCooldownMs : reminderRule.standardCooldownMs,
      parameters: reminderRule,
      ...this.summary(),
      ...(includeDetails ? { events: [...this.events], candidates: [...this.candidates],
        qualitySpans: this.reminders.qualitySpans() } : {}),
    }
  }
}
