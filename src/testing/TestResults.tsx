import type { VisionSession } from '../vision/session'
import { mealStep, negativeSteps } from './guided-evaluation'
import type { Capture, evaluateGuided } from './guided-evaluation'

type Segment = ReturnType<VisionSession['report']>['segments'][number]
type Result = ReturnType<typeof evaluateGuided>

const labels = { matched: '匹配', missed: '漏检', extra: '误报' }
const percent = (value: number | null) => value === null ? '样本不足' : `${(value * 100).toFixed(1)}%`
const seconds = (ms: number | null) => ms === null ? '样本不足' : `${(ms / 1000).toFixed(2)} 秒`

export function TestResults({ result, captures, camera, recovery, heard, outputEstimateMs, skippedBystander }: {
  result: Result
  captures: Capture[]
  camera: Segment
  recovery: Segment
  heard: boolean
  outputEstimateMs: number | null
  skippedBystander: boolean
}) {
  const { event, coverage, reminders } = result
  const meal = captures.find(({ id }) => id === mealStep.id)
  return (
    <div className="mt-4 space-y-5">
      <p className="text-sm leading-relaxed text-stone-600">已完成本轮采集和自动对齐。结果仅适用于本轮餐具、机位和设备。正式验收需要多位参与者和冻结样本。</p>
      <section aria-label="采集检查" className="rounded-xl bg-stone-100 p-4 text-sm">
        <dl className="grid grid-cols-[1fr_auto] gap-2">
          <dt>相机与双模型</dt><dd>通过 · {camera.actual}</dd>
          <dt>相机连续运行时长</dt><dd>{seconds(camera.durationMs)}</dd>
          <dt>脸 / 手推理帧率</dt><dd>{camera.faceFps?.toFixed(1) ?? '—'} / {camera.handFps?.toFixed(1) ?? '—'} FPS</dd>
          <dt>暂停释放与恢复</dt><dd>通过 · {recovery.actual}</dd>
          <dt>音频测试</dt><dd>{heard ? '已听到' : '未听到'}</dd>
          <dt>音频起播（浏览器估计）</dt><dd>{outputEstimateMs === null ? '未取得' : seconds(outputEstimateMs)}</dd>
          <dt>连续用餐实际推理设备</dt><dd>{meal?.acquisition.actual}</dd>
          <dt>旁人入镜</dt><dd>{skippedBystander ? '已跳过' : '已采集'}</dd>
        </dl>
      </section>
      <section aria-label="事件与时间序列结果">
        <h2 className="font-semibold">事件与时间序列</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ['序列 F1', percent(event.f1)], ['精确率', percent(event.precision)],
            ['召回率', percent(event.recall)], ['有效观察', percent(coverage.fraction)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl bg-emerald-50 p-3">
              <p className="text-xs text-emerald-900">{label}</p>
              <p className="mt-1 font-semibold tabular-nums text-emerald-950">{value}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-sm text-stone-700" data-testid="matching-summary">匹配 {event.tp} · 误报 {event.fp} · 漏检 {event.fn}</p>
        <p className="mt-2 text-sm leading-relaxed text-stone-600">按入口时刻 ±1 秒一对一匹配。序列 F1 综合整段的精确率和召回率。模型丢失追踪时，仍会计入可标注动作的漏检。时延包含人工点按误差。</p>
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-2 text-sm tabular-nums">
          <dt>入口时间误差 P95</dt><dd>{seconds(event.contactP95Ms)}</dd>
          <dt>撤离到模型确认 P95</dt><dd>{seconds(event.confirmationP95Ms)}</dd>
          <dt>提前确认次数</dt><dd>{event.earlyConfirmations}</dd>
          <dt>相邻入口间隔平均绝对误差（{event.matchedIntervals} 对）</dt><dd>{seconds(event.intervalMaeMs)}</dd>
          <dt>有人工参照的时长</dt><dd>{seconds(coverage.measuredMs)}</dd>
          <dt>人工看不清的排除时长</dt><dd>{seconds(coverage.excludedMs)}</dd>
        </dl>
      </section>
      <section aria-label="静默候选结果" className="border-t border-stone-200 pt-4 text-sm">
        <h2 className="font-semibold">静默候选</h2>
        <p className="mt-2">人工时间线符合规则 {reminders.expected} 次 · 模型匹配 {reminders.found} 次 · 额外候选 {reminders.extra} 次</p>
        <p className="mt-1">机会检出率 {percent(reminders.recall)} · 非进食误触发 {reminders.negativeCandidates} 次 / {seconds(reminders.negativeMs)}</p>
        <details className="mt-2">
          <summary className="cursor-pointer py-2">规则自检 · {result.ruleChecks.filter(({ passed }) => passed).length}/{result.ruleChecks.length} 通过</summary>
          <ul className="space-y-1 text-stone-600">
            {result.ruleChecks.map(({ label, passed }) => <li key={label}>{label} · {passed ? '通过' : '失败'}</li>)}
          </ul>
        </details>
      </section>
      <section aria-label="分场景事件详情" className="space-y-2">
        <h2 className="font-semibold">分场景结果</h2>
        {result.segments.map((segment) => (
          <details key={segment.id} className="rounded-lg border border-stone-200 px-3 py-2 text-sm">
            <summary className="cursor-pointer py-1">
              {segment.id === mealStep.id ? mealStep.title : negativeSteps.find(({ id }) => id === segment.id)?.title}
              {' · '}匹配 {segment.tp} · 误报 {segment.fp} · 漏检 {segment.fn}
            </summary>
            <p className="mt-2 text-stone-600">时长 {seconds(segment.durationMs)} · 额外静默候选 {segment.extraCandidates}</p>
            {segment.windows.length > 0 && <ul aria-label="每 30 秒事件对齐" className="my-2 space-y-1 rounded-lg bg-stone-100 p-2 tabular-nums">
              {segment.windows.map(({ fromMs, toMs, matched, missed, extra }) => (
                <li key={fromMs}>{fromMs / 1000}–{(toMs / 1000).toFixed(0)} 秒 · 匹配 {matched} · 漏检 {missed} · 误报 {extra}</li>
              ))}
            </ul>}
            {segment.timeline.length > 0 && (
              <ol className="mt-2 max-h-48 space-y-1 overflow-auto tabular-nums">
                {segment.timeline.map(({ atMs, kind, offsetMs }, index) => (
                  <li key={index}>{seconds(atMs)} · {labels[kind]}{offsetMs === null ? '' : ` · 模型时间偏差 ${seconds(offsetMs)}`}</li>
                ))}
              </ol>
            )}
          </details>
        ))}
      </section>
    </div>
  )
}
