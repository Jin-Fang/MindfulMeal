import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { probeAudio } from '../vision/audio-probe'
import type { AudioProbe } from '../vision/audio-probe'
import type { ReferenceEvent } from '../vision/evaluation'
import { initialSnapshot, VisionSession } from '../vision/session'
import type { Settings } from '../vision/session'
import type { QualitySpan } from '../vision/silent-reminders'
import { evaluateGuided, mealStep, minimumMealEvents, negativeDurationMs, negativeSteps, qualitySpan, reminderRule } from './guided-evaluation'
import type { Capture } from './guided-evaluation'
import { TestResults } from './TestResults'
import manifest from '../vision/asset-manifest.json'

const storageKey = 'mindfulmeal-guided-test-v1'
const primary = 'min-h-12 rounded-xl bg-emerald-800 px-4 py-2 font-semibold text-white hover:bg-emerald-900 disabled:opacity-40'
const secondary = 'min-h-12 rounded-xl border border-stone-300 px-4 py-2 font-medium hover:bg-stone-100 disabled:opacity-40'
const input = 'min-h-11 rounded-lg border border-stone-300 bg-white px-3 text-base'

type Diagnostics = ReturnType<VisionSession['report']>
type Point = NonNullable<ReturnType<VisionSession['collectionPoint']>>
type Segment = Diagnostics['segments'][number]

interface Run {
  id: string
  createdAt: string
  consent: true
  browser: string
  utensil: string
  position: string
  light: string
  settings: Settings
  cameraTargetMs: number
  camera?: Segment
  recovery?: { before: Segment; after: Segment }
  audio?: { heard: boolean; probe: AudioProbe | null }
  negatives: Capture[]
  skipBystander?: true
  meal?: Capture
}

interface Recording {
  start: Point
  reference: ReferenceEvent[]
  contactAt?: number
  unavailable: QualitySpan[]
  unavailableFrom?: number
}

function loadRun(): Run | null {
  try {
    const json = localStorage.getItem(storageKey)
    if (!json) return null
    const run: Run = JSON.parse(json)
    return run?.consent === true && typeof run.id === 'string' && Array.isArray(run.negatives) ? run : null
  } catch {
    return null
  }
}

function downloadRun(run: Run, results: ReturnType<typeof evaluateGuided>) {
  const data = JSON.stringify({ format: storageKey, assets: manifest, run, results }, null, 2)
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'mindfulmeal-guided-test.json'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const stages = ['测试设置', '相机与识别', '暂停与恢复', '音频输出', '非进食动作', '连续用餐', '测试报告']

export function GuidedTest({ close }: { close: () => void }) {
  const preview = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const session = useRef<VisionSession | null>(null)
  const audioController = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [snapshot, setSnapshot] = useState(initialSnapshot)
  const [pausedSegment, setPausedSegment] = useState<Segment | null>(null)
  const [run, setRun] = useState(loadRun)
  const [recording, setRecording] = useState<Recording | null>(null)
  const [clock, setClock] = useState(0)
  const [notice, setNotice] = useState('')
  const [storageFailed, setStorageFailed] = useState(false)
  const [audio, setAudio] = useState<{ probe: AudioProbe | null } | null>(null)
  const [playing, setPlaying] = useState(false)

  const negative = negativeSteps.find(({ id }) => !run?.negatives.some((capture) => capture.id === id) &&
    (id !== 'bystander' || !run?.skipBystander))
  const stage = !run ? 0 : !run.camera ? 1 : !run.recovery ? 2 : !run.audio ? 3 : negative ? 4 : !run.meal ? 5 : 6
  const scenario = stage === 5 ? mealStep : negative
  const elapsed = recording ? Math.max(0, clock - recording.start.at) : 0
  const collecting = recording !== null
  const useCamera = stage === 1 || stage === 2 || stage === 4 || stage === 5
  const { status, segment } = snapshot
  const running = status === 'running'
  const interrupted = recording && (!running || segment?.epoch !== recording.start.epoch)
  const minDuration = stage === 5 ? mealStep.durationMs : negativeDurationMs
  const unavailableMs = recording?.unavailable.reduce((total, span) => total + span.endMs - span.startMs, 0) ?? 0
  const minRefsMet = stage !== 5 || (recording?.reference.length ?? 0) >= minimumMealEvents
  const latestWithdrawal = recording?.reference.at(-1)?.withdrawnAtMs ?? -Infinity
  const cameraReady = Boolean(running && segment && segment.errors === 0 && segment.faceHits >= 2 &&
    segment.handHits >= 2 && (segment.durationMs ?? 0) >= (run?.cameraTargetMs ?? 0))
  const canFinish = elapsed - unavailableMs >= minDuration && minRefsMet &&
    recording?.contactAt === undefined && recording?.unavailableFrom === undefined && clock - latestWithdrawal >= 1000

  useEffect(() => {
    if (!preview.current || !overlay.current) return
    const controller = new VisionSession(preview.current, overlay.current, setSnapshot)
    session.current = controller
    return () => {
      controller.dispose()
      session.current = null
      audioController.current?.abort()
    }
  }, [])

  useEffect(() => {
    heading.current?.focus()
  }, [stage, negative?.id])

  useEffect(() => {
    if (!collecting) return
    const interval = window.setInterval(() => setClock(performance.now()), 250)
    return () => window.clearInterval(interval)
  }, [collecting])

  function save(next: Run) {
    setRun(next)
    setNotice('')
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setStorageFailed(false)
    } catch {
      setStorageFailed(true)
    }
  }

  function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    if (!form.has('consent')) return
    save({
      id: crypto.randomUUID(), createdAt: new Date().toISOString(), consent: true, browser: navigator.userAgent,
      utensil: String(form.get('utensil')), position: String(form.get('position')), light: String(form.get('light')),
      settings: { delegate: form.get('delegate') === 'CPU' ? 'CPU' : 'GPU',
        mode: form.get('mode') === 'power' ? 'power' : form.get('mode') === 'precision' ? 'precision' : 'balanced',
        fewerReminders: form.has('fewerReminders') },
      cameraTargetMs: Number(form.get('cameraDuration')) * 60_000,
      negatives: [],
    })
  }

  function turnOnCamera() {
    if (!run) return
    setNotice('')
    if (status === 'paused') session.current?.resume()
    else session.current?.start(run.settings)
  }

  function saveCameraCheck() {
    if (!run || !segment || !cameraReady || !session.current?.collectionPoint()) return
    save({ ...run, camera: segment })
  }

  function pauseCamera() {
    if (!segment || !session.current || !preview.current || !running) return
    const stream = preview.current.srcObject
    const tracks = stream instanceof MediaStream ? stream.getVideoTracks() : []
    session.current.pause()
    if (tracks.length && tracks.every((track) => track.readyState === 'ended') && !preview.current.srcObject) {
      setPausedSegment(segment)
      setNotice('')
    } else {
      setNotice('相机释放未确认，请恢复后再试。')
    }
  }

  function saveRecovery() {
    if (!run || !segment || !pausedSegment || segment.epoch <= pausedSegment.epoch || !segment.faceFrames ||
      !segment.handFrames || !session.current?.collectionPoint()) return
    save({ ...run, recovery: { before: pausedSegment, after: segment } })
    session.current?.stop()
  }

  async function playTone() {
    if (audioController.current) return
    const controller = new AbortController()
    audioController.current = controller
    setAudio(null)
    setPlaying(true)
    setNotice('')
    try {
      const probe = await probeAudio(controller.signal)
      if (!controller.signal.aborted) setAudio({ probe })
    } catch {
      if (!controller.signal.aborted) {
        setAudio({ probe: null })
        setNotice('浏览器未能完成播放测试。可以重试，或记录未听到。')
      }
    } finally {
      if (audioController.current === controller) audioController.current = null
      if (!controller.signal.aborted) setPlaying(false)
    }
  }

  function beginCapture() {
    const start = session.current?.collectionPoint(true)
    if (!start) {
      setNotice('正在等待相机新帧，请稍后重试。')
      return
    }
    setNotice('')
    setRecording({ start, reference: [], unavailable: [] })
    setClock(start.at)
  }

  function captureTime() {
    const point = session.current?.collectionPoint()
    if (point && point.epoch === recording?.start.epoch) return point
    setNotice('采集已中断。请重试本段，已完成步骤已保留。')
    return null
  }

  function markContact() {
    if (!recording || recording.unavailableFrom !== undefined) return
    const point = captureTime()
    if (!point) return
    if (recording.contactAt === undefined) {
      setRecording({ ...recording, contactAt: point.at })
    } else {
      setRecording({ ...recording, contactAt: undefined, reference: [...recording.reference, {
        observationEpoch: point.epoch, contactAtMs: recording.contactAt, withdrawnAtMs: point.at,
      }] })
    }
  }

  function markUnavailable() {
    if (!recording || recording.contactAt !== undefined) return
    const point = captureTime()
    if (!point) return
    setRecording(recording.unavailableFrom === undefined
      ? { ...recording, unavailableFrom: point.at }
      : { ...recording, unavailableFrom: undefined, unavailable: [...recording.unavailable,
        qualitySpan(recording.unavailableFrom, point.at, point.epoch, 'unknown')] })
  }

  function finishCapture() {
    if (!run || !scenario || !recording || !canFinish || !session.current) return
    const end = captureTime()
    if (!end) return
    const { start, reference, unavailable } = recording
    const acquisition = { actual: start.actual, faceFrames: end.faceFrames - start.faceFrames,
      handFrames: end.handFrames - start.handFrames, errors: end.errors - start.errors }
    const { behavior } = session.current.report(true)
    if (!acquisition.faceFrames || !acquisition.handFrames || !behavior.qualitySpans?.length) {
      setNotice('本段缺少可用的推理数据。请重试本段。')
      return
    }
    const referenceQuality: QualitySpan[] = []
    let cursor = start.at
    for (const gap of unavailable) {
      if (gap.startMs > cursor) referenceQuality.push(qualitySpan(cursor, gap.startMs, start.epoch, 'valid'))
      referenceQuality.push(gap)
      cursor = gap.endMs
    }
    if (cursor < end.at) referenceQuality.push(qualitySpan(cursor, end.at, start.epoch, 'valid'))
    const capture: Capture = {
      id: scenario.id, epoch: start.epoch, startMs: start.at, endMs: end.at, reference, referenceQuality, acquisition,
      model: { events: behavior.events ?? [], candidates: behavior.candidates ?? [], qualitySpans: behavior.qualitySpans },
    }
    setRecording(null)
    if (stage === 5) {
      session.current.stop()
      save({ ...run, meal: capture })
    } else {
      save({ ...run, negatives: [...run.negatives, capture] })
    }
  }

  function startNew() {
    setRun(null)
    setNotice('')
    setAudio(null)
    setPausedSegment(null)
  }

  const results = run?.meal ? evaluateGuided([...run.negatives, run.meal],
    run.settings.fewerReminders ? reminderRule.lessFrequentCooldownMs : reminderRule.standardCooldownMs) : null

  return (
    <main className="min-h-dvh bg-stone-50 px-4 py-6 text-stone-900 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <header className="mb-5 flex items-center justify-between gap-3">
          <p className="font-semibold text-emerald-950">MindfulMeal 测试中心</p>
          <button className={secondary} disabled={Boolean(recording)} onClick={close}>返回诊断</button>
        </header>
        <section className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-6">
          <progress className="mb-4 h-2 w-full accent-emerald-800" aria-label="测试进度" value={stage + 1} max={stages.length} />
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight text-emerald-950">
            {stages[stage]}{stage === 4 && scenario ? ` · ${scenario.title}` : ''}
          </h1>
          <div hidden={!useCamera || !running} className="relative mx-auto my-4 max-w-sm overflow-hidden rounded-xl bg-stone-900">
            <video ref={preview} playsInline muted className="block max-h-52 w-full -scale-x-100 object-contain" />
            <canvas ref={overlay} aria-hidden="true" hidden={stage >= 4}
              className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-contain" />
          </div>
          {useCamera && <p role="status" className="mt-2 text-sm text-stone-600">{snapshot.message}</p>}
          {useCamera && segment?.fallback && <p className="mt-2 text-sm text-amber-900">{segment.fallback}</p>}
          {notice && <p role="alert" className="mt-3 text-sm text-amber-900">{notice}</p>}
          {storageFailed && <p className="mt-3 text-sm text-amber-900">浏览器未保存进度。请保持页面打开，完成后下载测试报告。</p>}

          {stage === 0 && (
            <form onSubmit={setup} className="mt-4 space-y-5">
              <p className="text-sm leading-relaxed text-stone-600">请固定手机，让嘴和拿食物的手同时入镜。你可以自己标记，或请观察者在你照常用餐时操作标记按钮。相机画面只在本机实时处理，设备仅保存测试设置、事件时间和诊断数据。</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="grid gap-1 text-sm">餐具<select name="utensil" className={input}>
                  <option value="chopsticks">筷子</option><option value="spoon">勺子</option><option value="fork">叉子</option><option value="hand">徒手</option>
                </select></label>
                <label className="grid gap-1 text-sm">机位<select name="position" className={input}>
                  <option value="front">正面</option><option value="oblique">偏侧</option>
                </select></label>
                <label className="grid gap-1 text-sm">光照<select name="light" className={input}>
                  <option value="normal">正常</option><option value="dim">偏暗</option><option value="backlit">逆光</option>
                </select></label>
                <label className="grid gap-1 text-sm">推理设备<select name="delegate" className={input}><option>GPU</option><option>CPU</option></select></label>
                <label className="grid gap-1 text-sm">采样模式<select name="mode" className={input}>
                  <option value="balanced">均衡</option><option value="power">省电</option><option value="precision">高精度</option>
                </select></label>
                <label className="grid gap-1 text-sm">相机运行检查<select name="cameraDuration" className={input}>
                  <option value="0">快速</option><option value="30">30 分钟</option><option value="60">60 分钟</option>
                </select></label>
                <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" name="fewerReminders"
                  className="size-4 accent-emerald-800" />静默回放使用较长冷却</label>
              </div>
              <label className="flex items-start gap-3 text-sm leading-relaxed"><input type="checkbox" name="consent" required className="mt-1 size-4 accent-emerald-800" />画面中的测试者已同意相机分析和本机保存派生数据。</label>
              <button className={primary}>开始测试</button>
            </form>
          )}

          {useCamera && !recording && !running && (
            <button className={`mt-4 ${primary}`} disabled={status === 'starting'} onClick={turnOnCamera}>
              {status === 'paused' ? '恢复相机' : '打开相机'}
            </button>
          )}

          {stage === 1 && (
            <div className="mt-4 space-y-3">
              <p className="text-sm text-stone-600">看向相机，把拿食物的手抬到嘴附近。App 会检查脸部与手部是否都被检测到。</p>
              <p className="text-sm tabular-nums">脸部 {segment && segment.faceHits >= 2 ? '已检测' : '等待检测'} · 手部 {segment && segment.handHits >= 2 ? '已检测' : '等待检测'}</p>
              {Boolean(run?.cameraTargetMs) && <p className="text-sm text-stone-600 tabular-nums">
                当前连续运行 {Math.floor((segment?.durationMs ?? 0) / 1000)} 秒 / {(run?.cameraTargetMs ?? 0) / 1000} 秒
              </p>}
              {segment && segment.errors > 0 && (
                <div className="space-y-2">
                  <p className="text-sm text-amber-900">已观测到推理错误。请重新检查相机与模型。</p>
                  <button className={secondary} onClick={() => session.current?.stop()}>重启相机检查</button>
                </div>
              )}
              <button className={primary} disabled={!cameraReady}
                onClick={saveCameraCheck}>通过，继续</button>
            </div>
          )}

          {stage === 2 && (
            <div className="mt-4 space-y-3">
              <p className="text-sm text-stone-600">先点击「暂停相机」，再点击「恢复相机」。App 会核对旧相机轨道已释放，以及新观察段的脸部和手部模型都已运行。</p>
              {pausedSegment && <p className="text-sm text-emerald-900">旧相机轨道已释放。</p>}
              {running && (!pausedSegment || pausedSegment.epoch === segment?.epoch)
                ? <button className={primary} onClick={pauseCamera}>暂停相机</button>
                : <button className={primary} disabled={!running || !pausedSegment || !segment?.faceFrames || !segment.handFrames}
                  onClick={saveRecovery}>恢复通过，继续</button>}
            </div>
          )}

          {stage === 3 && run && (
            <div className="mt-4 space-y-4">
              <p className="text-sm text-stone-600">打开手机音量，点击下方按钮。听到一声短音后选择结果。</p>
              <button className={secondary} disabled={playing} onClick={() => void playTone()}>{playing ? '正在播放…' : audio ? '重播测试音' : '播放测试音'}</button>
              {audio && <div className="flex flex-wrap gap-2">
                <button className={primary} onClick={() => save({ ...run, audio: { ...audio, heard: true } })}>听到了</button>
                <button className={secondary} onClick={() => save({ ...run, audio: { ...audio, heard: false } })}>未听到，记录结果</button>
              </div>}
            </div>
          )}

          {(stage === 4 || stage === 5) && run && scenario && (
            <div className="mt-4 space-y-4">
              <p className="text-sm leading-relaxed text-stone-600">
                {'prompt' in scenario ? scenario.prompt : '照常用餐。观察者在食物接触嘴部时点「入口」，在手或餐具撤离完成时点「撤离」。看不清实际动作时可标记看不清。'}
              </p>
              {!recording && <div className="flex flex-wrap gap-2">
                <button className={primary} disabled={!running} onClick={beginCapture}>
                  {scenario.id === 'bystander' ? '旁人已同意，开始采集' : '开始采集'}
                </button>
                {scenario.id === 'bystander' && <button className={secondary} onClick={() => save({ ...run, skipBystander: true })}>没有已同意的旁人，跳过</button>}
              </div>}
              {interrupted && <p role="alert" className="text-sm text-amber-900">本段采集已中断。请重试本段，之前完成的步骤仍会保留。</p>}
              {recording && <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-stone-100 px-4 py-3 text-sm tabular-nums">
                  <span>{Math.floor(elapsed / 1000)} 秒 · 至少 {minDuration / 1000} 秒{stage === 5 ? '可标注时间' : ''}</span>
                  {stage === 5 && <span>已标记 {recording.reference.length} 口 · 至少 {minimumMealEvents} 口</span>}
                </div>
                {stage === 5 && <div className="grid grid-cols-2 gap-2">
                  <button className={`${primary} col-span-2 min-h-16 text-lg`} disabled={Boolean(interrupted) || recording.unavailableFrom !== undefined}
                    onClick={markContact}>{recording.contactAt === undefined ? '入口' : '撤离'}</button>
                  <button className={secondary} disabled={Boolean(interrupted) || recording.contactAt !== undefined} onClick={markUnavailable}>
                    {recording.unavailableFrom === undefined ? '标记看不清' : '恢复可见'}
                  </button>
                  <button className={secondary} disabled={Boolean(interrupted) || (!recording.reference.length && recording.contactAt === undefined) || recording.unavailableFrom !== undefined}
                    onClick={() => setRecording(recording.contactAt !== undefined ? { ...recording, contactAt: undefined } :
                      { ...recording, reference: recording.reference.slice(0, -1) })}>撤销上一标记</button>
                </div>}
                <div className="flex flex-wrap gap-2">
                  <button className={primary} disabled={Boolean(interrupted) || !canFinish} onClick={finishCapture}>
                    {stage === 5 ? '完成并生成报告' : '动作已完成，下一步'}
                  </button>
                  <button className={secondary} onClick={() => { setRecording(null); setNotice('') }}>重试本段</button>
                </div>
              </>}
            </div>
          )}

          {stage === 6 && run && results && <>
            <TestResults result={results} captures={[...run.negatives, run.meal!]} camera={run.camera!} recovery={run.recovery!.after}
              heard={run.audio!.heard} outputEstimateMs={run.audio!.probe?.outputEstimateMs ?? null} skippedBystander={run.skipBystander === true} />
            <div className="mt-5 flex flex-wrap gap-2">
              <button className={primary} onClick={() => downloadRun(run, results)}>下载测试报告</button>
              <button className={secondary} onClick={startNew}>新建测试</button>
            </div>
            <p className="mt-2 text-xs text-stone-600">本机保留最新一轮。开始新一轮后，旧报告可以从已下载的文件找回。</p>
          </>}
        </section>
      </div>
    </main>
  )
}
