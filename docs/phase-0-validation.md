# Phase 0 验证记录

## 应用内功能测试

打开测试站首页的「功能测试」。向导检查相机、脸手关键点、暂停与恢复、测试音，再引导采集各类非进食动作和连续用餐。采集时使用「入口」「撤离」和「标记看不清」。通过采集检查后，App 在同一时间轴自动对齐并生成初筛报告。报告可在本机查看或下载，原始画面仅用于实时推理。快速模式适合先验证链路，可选连续运行 30 或 60 分钟。

序列 F1 综合所有可判读片段上的一对一事件匹配。间隔误差只计算人工和模型均连续匹配的相邻事件对，并显示分母。报告同时保留缺少人工标注的时长和模型有效观察时长。真实静默候选对应同段人工序列上的规则回放，合成规则自检独立展示。正式冻结数据集仍按下文与产品设计 §10.3 验收。

## A 相机、双模型与性能

| 环境 | 验证内容 | 结果 |
| --- | --- | --- |
| 本机 HTTPS 生产预览 | 两个模型、两套 WASM 和加载脚本的大小、SHA-256、WASM MIME | 通过 |
| 桌面 Chrome 与合成相机输入 | 权限拒绝、前置视频约束、CPU 双模型执行、暂停释放、恢复新观察段、GPU 初始化失败转 CPU、导出 | 通过 |
| 桌面 Chrome | 手动触发独立音频诊断；行为分析期间没有自动音频 | 通过 |
| iPhone 16 Pro 或更新机型，iOS 26+ Safari | CPU/GPU、均衡/省电、30 分钟测试、候选配置 60 分钟及中断恢复 | NOT RUN |

在目标设备上分别记录机型、iOS/Safari、光照、机位、网络、亮度和初始电量。开始前核对相机实际配置及脸手覆盖，运行中测试锁屏、切换 App、恢复与结束。测试前后记录电量及发热情况，保留诊断 JSON。缺失系统指标记为未取得。验收细节见产品设计 §9–10。

## B 事件与静默提醒

合成序列用于验证事件生命周期、时间配对、严格 10 秒边界、质量门槛、冷却、次数上限和暂停重置。真实用餐的事件准确率和静默提醒验收仍为 **NOT RUN**，目前没有经同意的标注样本和 iPhone 实测数据。适用餐具和机位等待产品设计 §10.3 的独立结果。

正式收集前按 §10.3 获得参与者同意。默认在现场记录参考接触、撤离、可观察性和困难负样本的时间，使用匿名编号。诊断页勾选“导出含验证用的事件时间线”，模型事件与观察段使用同一单调时间轴。用诊断段中的 `timelineStartMs` 对齐人工计时。评测数据可以放在本地 `validation-data/`。

### 回放输入

运行 `pnpm run vision:evaluate validation-data/frozen.json`。输入 JSON 包含 `frozenVersion`、`ruleVersion`（当前为 `reminder-rule-v1`）和 `sessions`。冻结版本对应模型、特征阈值、FPS、委托模式及各配置的机位记录。

| 会话字段 | 含义 |
| --- | --- |
| `id`、`participant`、`consent`、`split` | 唯一会话 ID、匿名参与者 ID、明确同意 `true`、`tuning` 或 `holdout` |
| `configuration`、`utensil`、`position`、`light` | 固定配置名、`chopsticks` / `spoon` / `fork` / `hand`、机位及光照 |
| `device`、`ios`、`hardware`、`cooldownMs` | 设备及版本、`ios-safari` / `desktop` / `synthetic`、120000 或 240000 毫秒 |
| `referenceEvents` | 人工参考事件数组。每项含 `observationEpoch`、`contactAtMs`、`withdrawnAtMs` |
| `referenceQuality` | 人工观察区间数组。每项含 `observationEpoch`、`startMs`、`endMs`、`quality`（`valid` / `gap` / `unknown`）。人工无法辨认区间用 `unknown` |
| `negatives` | 明确非进食区间，同样使用段号和起止时间。其 `kind` 可为 `talking`、`drinking`、`wiping`、`face-touch`、`missed-mouth`、`occlusion` 或 `bystander` |
| `audioOnsetSamplesMs` | 独立音频诊断的确认至起播测量。浏览器输出时间戳是软件估计，真机验收时单独核对实际起播 |
| `model` | 诊断导出 `behavior` 中的 `events` 和 `qualitySpans` |

报告按配置输出一对一匹配、观测覆盖、静默候选机会与时延，并标记样本不足。候选使用固定的虚拟播放时刻推进冷却，诊断音频走独立按钮。每段有效/无效状态及困难负样本逐项复查，失败配置保留诊断状态。
