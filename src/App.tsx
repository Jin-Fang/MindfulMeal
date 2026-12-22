import { useEffect, useRef, useState } from 'react'
import type { Mode } from './vision/frame-loop'
import type { Delegate } from './vision/landmarkers'
import { initialSnapshot, VisionSession } from './vision/session'
import { probeAudio } from './vision/audio-probe'
import type { AudioProbe } from './vision/audio-probe'
import { GuidedTest } from './testing/GuidedTest'

function display(value: number | null | undefined, digits = 0) {
  return value == null ? '—' : value.toFixed(digits)
}

const primary = 'rounded-lg bg-emerald-800 px-4 py-2.5 font-medium text-white hover:bg-emerald-900 disabled:opacity-50'
const secondary = 'rounded-lg border border-stone-300 px-4 py-2.5 font-medium hover:bg-stone-100 disabled:opacity-50'

export function App() {
  const [guided, setGuided] = useState(false)
  return guided ? <GuidedTest close={() => setGuided(false)} /> : <Diagnostics openTests={() => setGuided(true)} />
}

function Diagnostics({ openTests }: { openTests: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const session = useRef<VisionSession | null>(null)
  const [{ status, message, segment, behavior }, setSnapshot] = useState(initialSnapshot)
  const [delegate, setDelegate] = useState<Delegate>('GPU')
  const [mode, setMode] = useState<Mode>('balanced')
  const [fewerReminders, setFewerReminders] = useState(false)
  const [includeEvents, setIncludeEvents] = useState(false)
  const [audioResult, setAudioResult] = useState<AudioProbe | null>(null)
  const [audioStatus, setAudioStatus] = useState('')
  const audioController = useRef<AbortController | null>(null)

  useEffect(() => () => audioController.current?.abort(), [])

  useEffect(() => {
    if (!video.current || !overlay.current) return
    const controller = new VisionSession(video.current, overlay.current, setSnapshot)
    session.current = controller
    return () => {
      controller.dispose()
      session.current = null
    }
  }, [])

  const active = status === 'starting' || status === 'running'
  const camera = segment?.camera
  const exportDiagnostics = () => {
    if (!session.current) return
    const data = JSON.stringify({ ...session.current.report(includeEvents), audioProbe: audioResult }, null, 2)
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'mindfulmeal-vision-diagnostics.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const testAudio = async () => {
    if (audioController.current) return
    const controller = new AbortController()
    audioController.current = controller
    setAudioResult(null)
    setAudioStatus('正在播放测试音…')
    try {
      const result = await probeAudio(controller.signal)
      if (controller.signal.aborted) return
      setAudioResult(result)
      setAudioStatus(result.outputEstimateMs == null
        ? '测试完成。浏览器未提供音频输出时间戳。'
        : `测试完成。浏览器估计确认到输出 ${display(result.outputEstimateMs, 1)} 毫秒。`)
    } catch {
      if (!controller.signal.aborted) setAudioStatus('音频测试无法运行。')
    } finally {
      if (audioController.current === controller) audioController.current = null
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-stone-50 px-4 py-8 text-stone-900 sm:py-14">
      <div className="w-full max-w-5xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-emerald-950">MindfulMeal</h1>
            <p className="mt-1 text-stone-600">餐中视觉诊断</p>
          </div>
          <button className={primary} onClick={openTests}>功能测试</button>
        </header>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <section aria-label="相机" className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className={`relative grid place-items-center bg-stone-900 ${status === 'running' ? '' : 'min-h-56'}`}>
              <video ref={video} playsInline muted className="block w-full -scale-x-100" />
              <canvas ref={overlay} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100" />
              {status !== 'running' && (
                <p className="pointer-events-none absolute px-4 text-center text-sm text-stone-200">
                  {status === 'starting' ? '相机和模型准备中' : '相机已停止'}
                </p>
              )}
            </div>
            <div className="space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap gap-3">
                <label className="grid gap-1 text-sm text-stone-700">
                  推理设备
                  <select value={delegate} disabled={active || status === 'paused'} onChange={(event) => setDelegate(event.target.value as Delegate)} className="rounded-lg border border-stone-300 px-3 py-2">
                    <option>GPU</option>
                    <option>CPU</option>
                  </select>
                </label>
                <label className="flex items-end gap-2 pb-2 text-sm text-stone-700">
                  <input type="checkbox" checked={fewerReminders} disabled={active || status === 'paused'} onChange={(event) => setFewerReminders(event.target.checked)} className="mb-0.5 accent-emerald-800" />
                  静默回放使用较长冷却
                </label>
                <label className="grid gap-1 text-sm text-stone-700">
                  采样模式
                  <select value={mode} disabled={active || status === 'paused'} onChange={(event) => setMode(event.target.value as Mode)} className="rounded-lg border border-stone-300 px-3 py-2">
                    <option value="power">省电</option>
                    <option value="balanced">均衡</option>
                    <option value="precision">高精度</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                {status === 'paused'
                  ? <button className={primary} onClick={() => session.current?.resume()}>恢复</button>
                  : <button className={primary} disabled={active} onClick={() => session.current?.start({ delegate, mode, fewerReminders })}>开始诊断</button>}
                <button className={secondary} disabled={!active} onClick={() => session.current?.pause()}>暂停</button>
                <button className={secondary} disabled={!active && status !== 'paused'} onClick={() => session.current?.stop()}>结束</button>
              </div>
            </div>
          </section>
          <section aria-label="诊断数据" className="rounded-xl border border-stone-200 bg-white p-4 sm:p-5">
            <h2 className="font-semibold">诊断数据</h2>
            <p role="status" className="mt-2 break-words text-sm text-stone-600">{message}</p>
            {segment?.fallback && <p className="mt-2 break-words text-sm text-amber-900">{segment.fallback}</p>}
            <dl className="mt-4 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-sm tabular-nums">
              <dt>行为提醒</dt><dd>关闭</dd>
              <dt>观察质量</dt><dd>{behavior?.quality === 'valid' ? '有效' : behavior?.quality === 'gap' ? '短暂缺帧' : '待确认'}</dd>
              <dt>有效观察占比</dt><dd>{behavior?.coverage == null ? '—' : `${display(behavior.coverage * 100, 1)}%`}</dd>
              <dt>疑似事件 / 静默候选</dt><dd>{display(behavior?.eventCount)} / {display(behavior?.candidateCount)}</dd>
              <dt>观察段</dt><dd>{display(segment?.epoch)}</dd>
              <dt>实际推理设备</dt><dd>{segment?.actual ?? '—'}</dd>
              <dt>相机分辨率</dt><dd>{camera ? `${display(camera.width)} × ${display(camera.height)}` : '—'}</dd>
              <dt>相机帧率</dt><dd>{display(camera?.fps, 1)}</dd>
              <dt>检测到的脸 / 手</dt><dd data-testid="landmark-counts">{display(segment?.faces)} / {display(segment?.hands)}</dd>
              <dt>脸 / 手推理 FPS</dt><dd>{display(segment?.faceFps, 1)} / {display(segment?.handFps, 1)}</dd>
              <dt>脸 p50 / p95（毫秒）</dt><dd>{display(segment?.faceP50Ms, 1)} / {display(segment?.faceP95Ms, 1)}</dd>
              <dt>手 p50 / p95（毫秒）</dt><dd>{display(segment?.handP50Ms, 1)} / {display(segment?.handP95Ms, 1)}</dd>
              <dt>漏帧 / 采样跳过</dt><dd>{display(segment?.missedFrames)} / {display(segment?.skippedFrames)}</dd>
              <dt>推理错误</dt><dd>{display(segment?.errors)}</dd>
              <dt>观察时长（秒）</dt><dd>{segment?.durationMs == null ? '—' : display(segment.durationMs / 1000, 1)}</dd>
            </dl>
            <p className="mt-3 text-sm text-stone-600">相机画面仅在本机处理。</p>
            <label className="mt-3 flex items-center gap-2 text-sm text-stone-700">
              <input type="checkbox" checked={includeEvents} onChange={(event) => setIncludeEvents(event.target.checked)} className="accent-emerald-800" />
              导出含验证用的事件时间线
            </label>
            <button className={`${secondary} mt-4`} disabled={!segment} onClick={exportDiagnostics}>导出诊断 JSON</button>
            <div className="mt-4 border-t border-stone-200 pt-4">
              <button className={secondary} disabled={active} onClick={() => void testAudio()}>测试音频输出</button>
              {audioStatus && <p aria-live="polite" className="mt-2 text-sm text-stone-600">{audioStatus}</p>}
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
