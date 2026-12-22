export interface AudioProbe {
  scheduledDelayMs: number
  outputEstimateMs: number | null
}

export async function probeAudio(signal: AbortSignal): Promise<AudioProbe> {
  const audio = new AudioContext()
  try {
    await audio.resume()
    signal.throwIfAborted()
    const confirmedAt = performance.now()
    const startsAt = audio.currentTime + 0.035
    const oscillator = audio.createOscillator()
    const envelope = audio.createGain()
    oscillator.frequency.value = 520
    envelope.gain.setValueAtTime(0, startsAt)
    envelope.gain.linearRampToValueAtTime(0.075, startsAt + 0.01)
    envelope.gain.exponentialRampToValueAtTime(0.001, startsAt + 0.1)
    oscillator.connect(envelope).connect(audio.destination)
    oscillator.start(startsAt)
    oscillator.stop(startsAt + 0.11)

    let outputEstimateMs: number | null = null
    while (performance.now() - confirmedAt < 1000) {
      signal.throwIfAborted()
      const timestamp = audio.getOutputTimestamp?.()
      if (timestamp?.contextTime != null && timestamp.contextTime >= startsAt && timestamp.performanceTime) {
        outputEstimateMs = Math.max(0, timestamp.performanceTime - (timestamp.contextTime - startsAt) * 1000 - confirmedAt)
        break
      }
      await new Promise((resolve) => window.setTimeout(resolve, 25))
    }
    return { scheduledDelayMs: 35, outputEstimateMs }
  } finally {
    await audio.close()
  }
}
