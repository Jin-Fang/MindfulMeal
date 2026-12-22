import type { ModelFrames } from './observations'
import { maxFrameAgeMs, maxObservationGapMs, pairedFrames } from './observations'

export type Quality = 'valid' | 'gap' | 'unknown'
export interface MealEvent {
  eventId: string
  observationEpoch: number
  contactAtMs: number
  confirmedAtMs: number
  quality: 'continuous-single-target'
}

export type Feature =
  | { at: number; kind: 'uncertain' | 'no-hand' }
  | { at: number; kind: 'hand'; id: string; distance: number; mouthOpen: boolean }

const thresholds = {
  approach: 0.68,
  contact: 0.23,
  withdrawal: 0.42,
  far: 0.7,
  minimumAdvance: 0.045,
  maxCycleMs: 3500,
  maxContactMs: 900,
}

export class MealEventDetector {
  private phase: 'idle' | 'approach' | 'contact' | 'withdraw' = 'idle'
  private startedAt = 0
  private contactAt = 0
  private previousAt = -Infinity
  private previousDistance = Infinity
  private handId = ''
  private readyForApproach = false
  private count = 0

  reset() {
    this.phase = 'idle'
    this.previousAt = -Infinity
    this.previousDistance = Infinity
    this.handId = ''
    this.readyForApproach = false
  }

  sample(feature: Feature, epoch: number, confirmedAtMs: number): { quality: Quality; event?: MealEvent } {
    if (feature.at === this.previousAt) return { quality: 'valid' }
    if (Number.isFinite(this.previousAt) &&
      (feature.at < this.previousAt || feature.at - this.previousAt > maxObservationGapMs)) {
      this.reset()
      this.previousAt = feature.at
      return { quality: 'unknown' }
    }
    this.previousAt = feature.at

    if (feature.kind !== 'hand') {
      const quality = feature.kind === 'uncertain' || this.phase !== 'idle' ? 'unknown' : 'valid'
      this.reset()
      this.previousAt = feature.at
      this.readyForApproach = quality === 'valid'
      return { quality }
    }

    if (this.phase !== 'idle' && (
      feature.id !== this.handId || feature.at - this.startedAt > thresholds.maxCycleMs
    )) {
      this.reset()
      return { quality: 'unknown' }
    }

    const distance = Number.isFinite(this.previousDistance)
      ? 0.75 * feature.distance + 0.25 * this.previousDistance
      : feature.distance
    const change = distance - this.previousDistance
    this.previousDistance = distance

    switch (this.phase) {
      case 'idle':
        if (distance >= thresholds.far) this.readyForApproach = true
        if (this.readyForApproach && distance <= thresholds.approach && distance > thresholds.contact &&
          change <= -thresholds.minimumAdvance) {
          this.phase = 'approach'
          this.startedAt = feature.at
          this.handId = feature.id
          this.readyForApproach = false
        }
        break
      case 'approach':
        if (distance >= thresholds.far) this.reset()
        else if (distance <= thresholds.contact && feature.mouthOpen) {
          this.contactAt = feature.at
          this.phase = 'contact'
        }
        break
      case 'contact':
        if (feature.at - this.contactAt > thresholds.maxContactMs) {
          this.reset()
          return { quality: 'unknown' }
        }
        if (distance >= thresholds.withdrawal) this.phase = 'withdraw'
        break
      case 'withdraw':
        if (distance < thresholds.withdrawal) {
          this.reset()
          return { quality: 'unknown' }
        }
        if (distance >= thresholds.far) {
          const event: MealEvent = {
            eventId: `${epoch}:${++this.count}`,
            observationEpoch: epoch,
            contactAtMs: this.contactAt,
            confirmedAtMs,
            quality: 'continuous-single-target',
          }
          this.reset()
          this.readyForApproach = true
          return { quality: 'valid', event }
        }
    }
    return { quality: 'valid' }
  }
}

interface Point { x: number; y: number }
const distance = (one: Point, two: Point, aspect: number) => Math.hypot((one.x - two.x) * aspect, one.y - two.y)
const midpoint = (one: Point, two: Point) => ({ x: (one.x + two.x) / 2, y: (one.y + two.y) / 2 })

export class TrackingFeatures {
  private previousFace?: { at: number; mouth: Point; scale: number }
  private lastHandAt = -Infinity
  private lastHand?: { id: string; at: number; wrist: Point }
  private stableFaceSamples = 0
  private openingMotion: number[] = []
  private previousAperture?: number
  private matched?: NonNullable<ReturnType<typeof pairedFrames>>
  private handQuality: Quality = 'unknown'

  reset() {
    this.previousFace = undefined
    this.lastHandAt = -Infinity
    this.lastHand = undefined
    this.stableFaceSamples = 0
    this.openingMotion = []
    this.previousAperture = undefined
    this.matched = undefined
    this.handQuality = 'unknown'
  }

  observe(frames: ModelFrames, now: number, aspect: number): { quality: Quality; feature?: Feature } {
    const latestFace = frames.face
    if (latestFace && now - latestFace.at <= maxFrameAgeMs && latestFace.data.faceLandmarks.length !== 1) {
      this.reset()
      return { quality: 'unknown' }
    }
    const current = pairedFrames(frames, now)
    if (current) this.matched = current
    const pair = this.matched
    if (!latestFace || !frames.hands || !pair || now - Math.min(pair.face.at, pair.hands.at) > maxFrameAgeMs) {
      return { quality: 'gap' }
    }

    const { face, hands } = pair
    const points = face.data.faceLandmarks[0]
    const [left, right, upperLip, lowerLip, nose] = [points[234], points[454], points[13], points[14], points[1]]
    if (!left || !right || !upperLip || !lowerLip || !nose) return { quality: 'unknown' }
    const mouth = midpoint(upperLip, lowerLip)
    const scale = distance(left, right, aspect)
    const faceCenter = midpoint(left, right)
    const yaw = Math.abs(nose.x - faceCenter.x) * aspect / scale
    const roll = Math.abs(left.y - right.y) / scale
    if (scale < 0.09 || yaw > 0.29 || roll > 0.3) {
      this.reset()
      return { quality: 'unknown' }
    }

    const aperture = distance(upperLip, lowerLip, aspect) / scale
    if (face.at !== this.previousFace?.at) {
      const previous = this.previousFace
      if (previous && (
        face.at - previous.at > maxObservationGapMs ||
        distance(previous.mouth, mouth, aspect) > 0.42 * scale ||
        scale / previous.scale < 0.66 || scale / previous.scale > 1.5
      )) {
        this.reset()
      }
      this.previousFace = { at: face.at, mouth, scale }
      this.stableFaceSamples++
      this.openingMotion.push(aperture - (this.previousAperture ?? aperture))
      if (this.openingMotion.length > 5) this.openingMotion.shift()
      this.previousAperture = aperture
    }
    if (this.stableFaceSamples < 2) return { quality: 'unknown' }

    if (hands.at <= this.lastHandAt) return { quality: this.handQuality }
    this.lastHandAt = hands.at
    this.handQuality = 'unknown'
    const at = hands.at
    if (!hands.data.landmarks.length) {
      this.lastHand = undefined
      this.handQuality = 'valid'
      return { quality: 'valid', feature: { at, kind: 'no-hand' } }
    }
    const nearby = hands.data.landmarks.flatMap((landmarks, index) => {
      const wrist = landmarks[0]
      const id = hands.data.handedness[index]?.[0]?.categoryName
      const tipDistance = Math.min(...[4, 8, 12].map((tip) => distance(landmarks[tip], mouth, aspect))) / scale
      if (tipDistance > 1.5) return []
      return [{ id, wrist, distance: tipDistance, knuckle: landmarks[9] }]
    })
    if (nearby.length === 0) {
      this.lastHand = undefined
      this.handQuality = 'valid'
      return { quality: 'valid', feature: { at, kind: 'no-hand' } }
    }
    const hand = nearby[0]
    if (nearby.length !== 1 || !hand.id || distance(hand.wrist, mouth, aspect) / scale > 2.8) return { quality: 'unknown' }

    const prior = this.lastHand
    this.lastHand = { id: hand.id, at, wrist: hand.wrist }
    if (prior && (prior.id !== hand.id || at - prior.at > maxObservationGapMs ||
      distance(prior.wrist, hand.wrist, aspect) > 0.9 * scale)) {
      return { quality: 'unknown' }
    }

    const mouthChanges = this.openingMotion.filter((change) => Math.abs(change) > 0.017)
    const alternating = mouthChanges.slice(1).filter((change, i) => change * mouthChanges[i] < 0).length
    const wristDistance = distance(hand.wrist, mouth, aspect)
    const knuckleDistance = distance(hand.knuckle, mouth, aspect)
    if ((alternating >= 2 && hand.distance < 0.45) ||
      (hand.distance < 0.35 && knuckleDistance > wristDistance + 0.14 * scale)) {
      return { quality: 'unknown' }
    }
    this.handQuality = 'valid'
    return { quality: 'valid', feature: { at, kind: 'hand', id: hand.id, distance: hand.distance, mouthOpen: aperture > 0.027 } }
  }
}
