import { expect, test } from 'vitest'
import { MealEventDetector, TrackingFeatures } from './meal-events'
import type { Feature } from './meal-events'
import { pairedFrames } from './observations'
import type { ModelFrames } from './observations'
import { BehaviorDiagnostics } from './behavior'

const mouthCycle = [0.9, 0.56, 0.12, 0.1, 0.65, 0.9]

function sample(distance: number, at: number, id = 'Right'): Feature {
  return { at, kind: 'hand', id, distance, mouthOpen: true }
}

test('one approach, contact and withdrawal produces one event with distinct timestamps', () => {
  const detector = new MealEventDetector()
  const results = mouthCycle.map((distance, i) => {
    const point = sample(distance, i * 200)
    const result = detector.sample(point, 1, point.at + 30)
    expect(detector.sample(point, 1, point.at + 40).event).toBeUndefined()
    return result.event
  })
  expect(results.filter(Boolean)).toEqual([
    { eventId: '1:1', observationEpoch: 1, contactAtMs: 600, confirmedAtMs: 1030, quality: 'continuous-single-target' },
  ])
})

test('occlusion, displaced hands, gaps and observation changes discard incomplete cycles', () => {
  const detector = new MealEventDetector()
  mouthCycle.slice(0, 4).forEach((distance, i) => detector.sample(sample(distance, i * 200), 1, i * 200))
  expect(detector.sample({ kind: 'no-hand', at: 700 }, 1, 700)).toEqual({ quality: 'unknown' })
  expect(detector.sample(sample(0.9, 800), 1, 800).event).toBeUndefined()
  expect(detector.sample({ kind: 'no-hand', at: 950 }, 1, 950)).toEqual({ quality: 'valid' })

  mouthCycle.slice(0, 4).forEach((distance, i) => detector.sample(sample(distance, 1000 + i * 200), 1, 1000 + i * 200))
  expect(detector.sample(sample(0.6, 1800, 'Left'), 1, 1800)).toEqual({ quality: 'unknown' })
  detector.sample(sample(0.9, 2000), 1, 2000)
  expect(detector.sample(sample(0.5, 3100), 1, 3100)).toEqual({ quality: 'unknown' })
  detector.reset()
  expect(detector.sample(sample(0.9, 3300), 2, 3300).event).toBeUndefined()
})

const point = (x: number, y: number) => ({ x, y, z: 0, visibility: 1 })
const face = Array.from({ length: 478 }, () => point(0.5, 0.5))
face[234] = point(0.35, 0.5)
face[454] = point(0.65, 0.5)
face[13] = point(0.5, 0.58)
face[14] = point(0.5, 0.6)

function frames(faceAt: number, handAt: number, faces = [face]): ModelFrames {
  return {
    face: { at: faceAt, data: { faceLandmarks: faces, faceBlendshapes: [], facialTransformationMatrixes: [] } },
    hands: { at: handAt, data: { landmarks: [], handedness: [], handednesses: [], worldLandmarks: [] } },
  }
}

test('uses the source clock, calibrates an empty-hand frame and rejects a second face', () => {
  expect(pairedFrames(frames(100, 300), 850)).not.toBeNull()
  expect(pairedFrames(frames(100, 301), 360)).toBeNull()
  expect(pairedFrames(frames(100, 200), 851)).toBeNull()
  const tracking = new TrackingFeatures()
  expect(tracking.observe(frames(100, 100), 120, 1).quality).toBe('unknown')
  expect(tracking.observe(frames(300, 300), 320, 1)).toEqual({
    quality: 'valid', feature: { at: 300, kind: 'no-hand' },
  })
  expect(tracking.observe(frames(500, 300, [face, face]), 520, 1).quality).toBe('unknown')
  expect(tracking.observe({}, 1600, 1).quality).toBe('gap')
})

function handFrames(at: number, tipDistance: number, aperture = 0.02, reverseGrip = false): ModelFrames {
  const mouthY = 0.59
  const landmarks = Array.from({ length: 21 }, () => point(0.5 + tipDistance * 0.3, mouthY))
  landmarks[0] = point(reverseGrip ? 0.56 : 0.82, mouthY)
  landmarks[9] = point(0.72, mouthY)
  const sampleFrame = frames(at, at, [face.map((landmark, i) =>
    i === 13 ? point(0.5, mouthY - aperture / 2) :
      i === 14 ? point(0.5, mouthY + aperture / 2) : landmark)])
  const handedness = [[{ categoryName: 'Right', displayName: '', score: 0.99, index: 0 }]]
  sampleFrame.hands!.data = { landmarks: [landmarks], handedness, handednesses: handedness, worldLandmarks: [] }
  return sampleFrame
}

test('landmark geometry reaches one event and competing mouth or hand motion is ambiguous', () => {
  const diagnostic = new BehaviorDiagnostics()
  diagnostic.observe(handFrames(0, 0.91), 20, 1, 1)
  mouthCycle.forEach((relative, index) => {
    const at = (index + 1) * 200
    diagnostic.observe(handFrames(at, relative), at + 20, 1, 1)
  })
  expect(diagnostic.summary()).toMatchObject({ eventCount: 1, candidateCount: 0 })

  const talking = new TrackingFeatures()
  const lipPattern = [0.003, 0.029, 0.003, 0.029]
  lipPattern.forEach((aperture, index) => {
    const at = index * 200
    talking.observe(handFrames(at, 0.25, aperture), at + 20, 1)
  })
  expect(talking.observe(handFrames(800, 0.25, 0.003), 820, 1).quality).toBe('unknown')

  const grip = new TrackingFeatures()
  grip.observe(handFrames(0, 0.9), 20, 1)
  expect(grip.observe(handFrames(200, 0.2, 0.02, true), 220, 1).quality).toBe('unknown')
})
