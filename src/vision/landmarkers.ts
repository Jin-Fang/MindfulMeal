import { FaceLandmarker, FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import type { FaceLandmarkerResult, HandLandmarkerResult } from '@mediapipe/tasks-vision'
import manifest from './asset-manifest.json'

export type Delegate = 'CPU' | 'GPU'
export type FaceFrame = FaceLandmarkerResult
export type HandFrame = HandLandmarkerResult

export async function createLandmarkers(delegate: Delegate, signal: AbortSignal, onContextLost: () => void) {
  const root = `${import.meta.env.BASE_URL}vision/`
  const files = await FilesetResolver.forVisionTasks(root + manifest.runtime.directory)
  signal.throwIfAborted()
  const faceCanvas = document.createElement('canvas')
  const handCanvas = document.createElement('canvas')
  let face: FaceLandmarker | undefined
  let hand: HandLandmarker | undefined
  const listeners = new AbortController()
  const close = () => {
    listeners.abort()
    try {
      face?.close()
    } finally {
      try {
        hand?.close()
      } finally {
        for (const canvas of [faceCanvas, handCanvas]) {
          canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
        }
      }
    }
  }
  try {
    face = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { delegate, modelAssetPath: root + manifest.models.face.path },
      canvas: faceCanvas,
      runningMode: 'VIDEO',
      numFaces: 2,
    })
    signal.throwIfAborted()
    hand = await HandLandmarker.createFromOptions(files, {
      baseOptions: { delegate, modelAssetPath: root + manifest.models.hand.path },
      canvas: handCanvas,
      runningMode: 'VIDEO',
      numHands: 2,
    })
    signal.throwIfAborted()
    for (const canvas of [faceCanvas, handCanvas]) {
      canvas.addEventListener('webglcontextlost', onContextLost, { signal: listeners.signal })
    }
    return { face, hand, close }
  } catch (error) {
    close()
    throw error
  }
}

export type Landmarkers = Awaited<ReturnType<typeof createLandmarkers>>
