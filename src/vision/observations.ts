import type { FaceFrame, HandFrame } from './landmarkers'

export interface Timed<T> {
  at: number
  data: T
}

export interface ModelFrames {
  face?: Timed<FaceFrame>
  hands?: Timed<HandFrame>
}

export const maxFrameAgeMs = 750
export const maxPairSkewMs = 200
export const maxObservationGapMs = 1000

export function pairedFrames(frames: ModelFrames, now: number) {
  const { face, hands } = frames
  if (!face || !hands) return null
  if (now - Math.min(face.at, hands.at) > maxFrameAgeMs || Math.abs(face.at - hands.at) > maxPairSkewMs) {
    return null
  }
  return { face, hands }
}
