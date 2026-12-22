# Mindful Meal — 产品与技术设计文档
**版本：0.2 | 日期：2026-12-22 | 状态：设计规则已细化，待实现、待真机验证**

> 本文同时是交给 Codex 的实施说明。请先阅读全文，再检查现有 repository；如为空，按第 12 节初始化。先实现能在 iPhone 上测试的真实 POC，再逐步扩展，避免直接生成一个只有 UI、没有真实推理的产品。

## 1. 产品定义

面向希望改善进食节奏与膳食多样性的成年人，尤其是习惯吃饭较快、关注代谢健康、糖尿病前期或二型糖尿病的用户。产品定位为健康习惯辅助工具，不是医疗器械、诊断工具或糖尿病治疗方案。

核心闭环：**餐前拍摄整餐 → 输入用餐人数 → 自动评价整餐搭配与可见比例（可选纠错）→ 餐中本地视觉识别进食动作和温和提醒 → 餐后回顾 → 结合近期整餐记录推荐下一餐搭配方向。**

食物评价的对象是照片中呈现的整餐，不追踪每道菜由谁食用，也不推断本人实际摄入。用餐人数只记录共餐情境；餐中仍只追踪一位主动使用者。

### MVP 目标
- iPhone 16 Pro 及以上为首要测试设备，Safari / 主屏幕 PWA 为首要运行环境；iOS 26+ 为主要支持基线。
- 餐中持续 30 分钟，以 60 分钟为压力测试目标。
- 食物拍照仅需每餐一次，支持中式多菜共餐和西式餐盘。
- 拍照后输入用餐人数（预填 1，可修改）；有效人数确定后默认自动评分，不要求逐菜确认或标记是否吃过。评分仅针对整餐搭配与可见比例，不评价个人摄入量。
- 使用者不必看着手机，也不需要智能餐具或穿戴设备。
- 中国大陆无 VPN 可用；餐中核心功能完全离线，纯离线食物识别作为可选路线。
- 相机画面本地处理、默认不录制或上传用户人脸视频。
- 提醒由用户主动启用、可暂停或关掉，不限制正常进食、不设强制间隔、不鼓励少吃或补偿性饮食。

### 非目标
- 精确估算卡路里、克重、摄入宏量营养素或血糖。
- 诊断营养缺乏、糖尿病、吞咽问题；调整胰岛素或药物。
- 在锁屏、后台或其他 App 前台时强行持续使用摄像头。
- 多人同时追踪、账号系统、社交、支付、CGM 接入、原生 iOS App（均非 MVP）。
- 用 VLM 对餐中视频逐帧分析。

## 2. 用户旅程与界面

| 页面/状态 | 用户行为 | 系统行为 |
|---|---|---|
| 首页 | 开始用餐、历史、设置 | 显示模型可用性与离线状态 |
| 餐前拍照 | 允许相机，拍摄一张完整餐盘/餐桌照片 | 默认后置摄像头；仅一次分析，展示可见菜品、食材与不确定项 |
| 人数与整餐评价 | 输入用餐人数；按需编辑、删除、补充识别项 | 默认自动显示整餐搭配分及比例观察；不要求逐菜确认。照片不完整或比例不可靠时自动显示部分评价，见 §6 |
| 餐中校准 | 将手机放至稳定支架，前置摄像头能看到脸和手 | 检测单人、光线/关键点覆盖；启动本地模型和屏幕 Wake Lock |
| 用餐中 | 正常用餐，可静音、暂停、结束 | 黑底低亮度友好界面；按需非强制提示，检测丢失时沉默并显示状态 |
| 餐后 | 确认结束，选填用餐感受 | 展示用餐时间、观察数据是否足够、整餐搭配评价和下次可选搭配；不再核对本人是否吃过每道菜 |
| 历史 | 回顾 7/30 天 | 已记录整餐的食物多样性、记录天数与搭配评价；不把共餐记录称为个人摄入记录，不做排名或进食行为评分 |
| 设置 | 声音、提醒、隐私、清除/导出记录 | 模型缓存、权限状态、资料删除；可启用诊断 |

UI 方向：简洁、柔和、手机优先、可访问性（大字号、高对比度、可关闭声音）。初期诊断页应比完整 UI 优先；诊断模式显示关键点 overlay、状态、帧率、耗时、跟踪质量。正式用餐模式默认隐藏原始视频预览，但保留相机运行和暂停状态的可见提示。

## 3. 架构与技术决策

```mermaid
flowchart TD
    A[Camera Service] --> B[餐前照片]
    A --> C[餐中视频]
    B --> D[FoodRecognitionProvider]
    D --> E[结构化候选菜品]
    E --> F[输入人数与可选纠错]
    C --> G[AdaptiveScheduler]
    G --> H[Face / Hand Landmarker]
    H --> I[行为特征与时序状态机]
    I --> J[可选温和提醒]
    I --> K[会话摘要]
    F --> L[(IndexedDB)]
    K --> L
    L --> M[本地整餐搭配规则与评分]
    M --> N[回顾与下一餐搭配建议]
```

### 3.1 技术选型
| 模块 | 首选 |
|---|---|
| 前端 | React + TypeScript + Vite，Tailwind CSS（若现有项目已有成熟 UI 方案可沿用） |
| PWA | Manifest + Service Worker（vite-plugin-pwa/Workbox）；静态 HTTPS 部署 |
| 餐中推理 | @mediapipe/tasks-vision，Face Landmarker、Hand Landmarker，VIDEO 模式 |
| 加速 | MediaPipe GPU delegate（其实际后端取决于库版本/浏览器，不能把 GPU delegate 等同于 WebGPU），CPU/WASM fallback |
| 餐前视觉识别 | Provider 接口；优先可选境内云 VLM 后端，另保留本地 ONNX/Transformers.js |
| 营养判断 | 纯 TypeScript、确定性、可测试的规则引擎 |
| 存储 | IndexedDB（Dexie），Cache Storage（静态资源与模型文件） |
| 声音 | Web Audio API + 本地短音频；点击开始时解锁音频上下文 |
| 屏幕 | Screen Wake Lock API；生命周期监听 |
| 测试 | Vitest、Playwright（桌面流程/模拟时钟），真实 iOS Safari 人工测试 |
| 后端 | 仅使用云端食物识别时需要；轻量 Node/TypeScript 或服务端函数，密钥仅服务器持有 |

Safari iOS 26 支持 WebGPU，但本方案不依赖 Safari 直接访问 Neural Engine（没有可用 WebNN/ANE API）。原生优化留待真机指标不达标后，通过 Capacitor + Swift/Core ML 替换 camera/inference adapter，而非重写 UI。

### 3.2 文件结构建议
```text
src/
  app/                    # 路由、应用状态、错误边界
  pages/                  # Home, MealPhoto, FoodReview, Calibration, Session, Summary, History, Settings, Diagnostics
  camera/                 # CameraService, WakeLock, lifecycle
  inference/              # VisionAdapter, MediaPipeAdapter, AdaptiveScheduler
  behavior/               # FeatureExtractor, EatingStateMachine, QualityGate
  feedback/               # FeedbackEngine, AudioPlayer
  food/                   # FoodRecognitionProvider, ManualProvider, CloudProvider, future LocalProvider
  nutrition/              # Taxonomy, Rules, HistoryAggregator, RecommendationEngine
  storage/                # Dexie schema, migrations, repository, export/delete
  diagnostics/            # latency/FPS/errors, JSON report export
  shared/                 # types, config, clock, runtime capabilities
public/
  models/                 # pinned .task files, optional local VLM
  wasm/                   # pinned corresponding runtime
  audio/                  # local audio prompts
  icons/
server/                   # optional; cloud recognition proxy only
tests/                    # fixtures and integration tests
docs/                     # design, test results, model manifest
```

不要将模型二进制 Base64 内嵌进 JS；资源版本写入 manifest 并校验 hash/size。对依赖锁定版本；更新模型与 WASM 时一起测试。

## 4. 餐中视觉与时序模块

### 4.1 相机与设备
- 仅用户主动开始后申请摄像头权限，不申请麦克风。
- 分析餐前后置照片后，停止旧 track，再开启前置相机；使用 `facingMode`，实际配置由 `getSettings()` 记录。iOS video 设 `playsinline`、`muted`。
- 默认请求 640×480、15 FPS（ideal 而非硬性要求），实测缩放及关键点准确度。
- 不使用原始视频录制 API；处理帧及时释放，不积累图像数组。
- Wake Lock 被释放或页面隐藏时暂停分析；回来时显式恢复并重新申请 Wake Lock。
- 监听 track ended/mute、visibilitychange、pagehide、设备权限失败。相机失效时不要假装仍在识别。
- 用户暂停、结束或页面退出时释放 track、调度循环、模型对象及 GPU 资源。
- 恢复属于同一会话的新观察段：按需重新初始化已释放的相机/模型，重新校准并递增 `observationEpoch`；清空动作状态机、待播提醒与事件窗口，不跨暂停拼接两口间隔。结束、暂停与重复生命周期事件必须幂等。
- 接电话、锁屏、低电量模式、切换 App 可能中断运行，不能承诺后台监控。

### 4.2 推理策略
默认只追踪一位目标使用者、最多双手；Face + Hand 模型。单脸输出不能证明画面中只有一人，POC 必须验证多人检查和手脸归属；目标切换或归属有歧义时进入 UNKNOWN。手模型单独运行只能作为工程调试步骤，不能据此通过行为识别验收。

| 模式 | Face 目标 | Hand 目标 | 短时峰值 |
|---|---:|---:|---:|
| 省电 | 3 FPS | 2 FPS | 6 FPS |
| 均衡（默认） | 5 FPS | 3 FPS | 10 FPS |
| 高精度（诊断） | 10 FPS | 5 FPS | 15 FPS |

这些是候选参数，不是经实测的性能承诺。低频等待可能漏掉快速动作；通过 POC 比较不同采样率，按识别表现调整。

- 用单调时钟（performance.now）调度 detectForVideo；每个模型的 timestamp 单调递增。
- 同一时刻最多一帧待处理；drop stale frames，禁止任务无限堆积。
- 在会话开始、暂停恢复后模型已释放、或 context loss 后按需初始化模型，不逐帧重建。GPU 创建失败时切换 CPU；对 context loss 提供单次重建和用户可见降级状态。
- MediaPipe Web 调用同步，优先验证 Worker/OffscreenCanvas/ImageBitmap 方案；若 Safari GPU/worker 不兼容，则限制主线程频率，确保交互可用。勿假定所有浏览器路径皆支持。
- 记录实际 FPS、p50/p95 推理时延、丢帧、连续错误。超出时延预算时降频，稳定后缓慢恢复；目标为流畅和可重复测试，不要求使用 GPU。
- 不同时加载和运行餐前本地 VLM 与餐中双模型；前者结束后释放 session/buffer。

### 4.3 特征与事件识别
每帧提取：嘴部中心、相对于脸尺度归一化的手嘴距离、距离变化率、手指/手腕方向、嘴部开合变化、头部姿态、时间戳、跟踪质量。仅使用模型实际提供的数据，不假设每种 landmark 都有独立置信度字段。

Face/Hand 特征携带同一单调时钟上的源帧时间，不能用推理完成时间代替采样时间。初始配对上限为 200 ms，结果陈旧超过 750 ms 不参与特征计算；连续缺帧超过 1 s、动作中遮挡或目标不连续时重置事件窗口。这些是待 POC 调整的工程参数。正常两口之间手不入镜，不自动等于相机观察失效；应区分“模型正常运行且当前无手”和“无法观察/推理失败”。

初版有限状态机：
```text
IDLE -> APPROACH -> POSSIBLE_CONTACT -> WITHDRAW -> EVENT_CONFIRMED -> IDLE
           |              |                  |
           +---- timeout / poor tracking ---+--> UNKNOWN / IDLE
```

- 组合连续观察而非单帧判定；采用平滑、迟滞阈值与事件去重。
- 遮挡、嘴部说话、擦嘴、喝水、手靠近脸等属于困难负样本；不确定时标为 UNKNOWN，不触发反馈。
- 筷子尖端可能远离手部；若仅手部关键点无法通过筷子场景验收，必须在启用该场景行为提醒前验证餐具检测、ROI 小模型或其他可行方案。未达标时保持诊断/记录模式，不能用叉子结果宣称支持筷子。
- 局部关键点运动不等于实际吞咽、咀嚼次数或食物摄入量，不向用户宣称可精确计数。
- 每次会话保留观测覆盖率与不确定性。默认仅保存摘要；原始行为事件仅按用户诊断选择导出，不作饮食评分。
- 事件包含 `eventId`、`contactAtMs`（估计接触时刻）、`confirmedAtMs`（WITHDRAW 后确认时刻）、`observationEpoch` 和质量依据。口间隔使用 `contactAtMs`，反馈时效使用 `confirmedAtMs`；同一接触周期只产生一个事件。它代表高可信的疑似进食动作，不代表已吞咽。
- 可先使用有限状态机独立验证事件检测。真实样本不足时不要训练或虚构准确率，后续再用已获同意的时序数据训练轻量 TCN、分类器等。

### 4.4 提醒策略：有研究依据的试验规则 v1

#### 4.4.1 证据与适用边界

| 资料 | 能支持什么 | 不能据此推断什么 |
|---|---|---|
| [Hermans 等，2017，Appetite，114 人随机试验](https://research.birmingham.ac.uk/en/publications/the-effect-of-real-time-vibrotactile-feedback-delivered-through-a/) | 智能餐叉对不足 10 s 的口间隔给出振动反馈，能改变进食节奏 | 该试验未发现饱足感或食物摄入的显著改善；10 s 不是全民最佳间隔 |
| [Hermsen 等，2019，141 人随机试验](https://link.springer.com/article/10.1186/s12966-019-0857-7) | 在自报吃得较快且超重的成年人中，采用 10 s 餐叉反馈的干预组进食节奏变慢 | 餐叉接触传感与摄像头视觉事件不同；不能直接外推至筷子、所有成年人或血糖疗效 |
| [Robinson 等，2014，22 项研究的系统综述与荟萃分析](https://pubmed.ncbi.nlm.nih.gov/24847856/) | 实验操纵进食速度会影响同期能量摄入，但研究间异质性较大 | 没有给出通用的每口秒数、固定咀嚼次数或人人适用的最短用餐时间 |
| [反馈形式的系统综述，2024](https://pubmed.ncbi.nlm.nih.gov/38178230/) | 反馈研究的形式与结果差异大，最佳频率仍需验证 | 不能把本 App 的连续事件窗口、冷却时间称为已验证的最佳干预 |

决策：采用 **10 s 作为有研究出处的试验起点**，不把它定义为医疗阈值或强制目标。连续事件判断、热身、质量门槛、冷却和次数上限是本产品为降低误报与打扰而提出的工程参数，必须独立验证；本规则不等同于复现上述餐叉干预。MVP 不采用“每口咀嚼 20/30 次”“必须吃够 20 分钟”等缺少本场景直接证据的硬规则。

#### 4.4.2 确定性触发条件

行为提醒默认关闭，用户主动启用后，仅在当前餐具/机位配置通过 §10.3 验收时启用。未验证的配置可运行诊断，但不输出基于行为的提醒。默认提示：“如果愿意，可以放松一下，留意这一口的味道。”

| 参数 | v1 初值 | 性质 |
|---|---|---|
| 参考口间隔 `T` | 10 s；严格小于才算短间隔 | 餐叉试验采用过的参数，跨模态有效性待验证 |
| 热身 | 本餐累计有效观察至少 60 s；恢复/质量重置后连续有效观察至少 10 s | 工程参数 |
| 事件窗口 | 同一观察段、最近 60 s 内的最后 5 个有效事件，形成 4 个间隔 | 工程参数 |
| 持续性 | 最近 4 个间隔至少 3 个 `< T`，且最新间隔也 `< T` | 工程参数；已恢复较缓节奏时不因旧事件提醒 |
| 观察质量 | 事件窗口首尾之间有效观察时长占比 ≥90%；不得跨 UNKNOWN/暂停/目标切换段 | 工程参数；无手但检测正常可计有效观察 |
| 提醒冷却 | 标准 120 s；“更少提醒”240 s；从实际播放时刻计时 | 软件限频，不是进食目标 |
| 每餐上限 | 实际播放最多 6 次 | 工程参数；达到后本餐不再自动提醒 |
| 播放时效 | WITHDRAW 确认后 1 s 内有可用播放机会才播放；超时直接丢弃 | 工程参数；不追补过时提醒 |

处理顺序：
1. 校验会话运行、提醒开启、配置已验证、音频可用、未达次数上限；否则不播放，也不排队等待恢复。
2. 对重复事件 ID 去重；非递增时间戳、UNKNOWN、相机失效、动作中遮挡、目标/手归属不连续时清空事件窗口与待播内容。用户关闭、静音或暂停立即取消待播提醒；重新开启时从新窗口积累证据。
3. 仅把同一 `observationEpoch` 内的有效事件加入窗口，剔除超过 60 s 的旧事件；不足 5 个事件或热身/观察质量不足时沉默。
4. 用接触时刻计算 `d1…d4`；满足 `count(di < 10 s) >= 3 && d4 < 10 s`，且冷却结束，才产生一次候选提醒。冷却到期本身不会触发播放，必须有新的确认事件。
5. 再次检查质量与播放条件，仅在手已撤离、无说话/饮水等歧义时播放一次短提示；无法在时限内播放就丢弃。不推断已经吞咽，不在用餐结束后补播。
6. 实际播放后更新冷却/次数并清空事件窗口；不能让同一批事件重复触发。事件窗口只保存在运行内存，默认仅持久化提醒次数与质量摘要。

例如热身完成后，事件接触时刻为 `[70, 78, 87, 95, 103]` s，四个间隔均不足 10 s，可产生候选提醒；`[70, 78, 87, 95, 108]` s 的最新间隔为 13 s，不提醒。两例均以观察连续、质量合格、无冷却且允许播放为前提；若中间进入 UNKNOWN，必须重新积累完整窗口。

#### 4.4.3 用户控制与验证

- 不显示每口倒计时、剩余进食额度、速度排名或负面行为评分；不要求延长用餐或减少份量。整餐搭配评分与餐中事件完全独立。
- 不把漏检当作用户放慢，也不把 UNKNOWN 当作正常间隔。质量不足时沉默并显示状态，不自动切换成定时催促。
- 低血糖处理、医嘱及按时进餐优先；用户可随时关闭、静音、暂停，不影响食物记录与回顾。
- POC 先以静默方式记录候选提醒，与人工标注核对；通过后再小范围测试真实音频的接受度。报告每观察小时的错误候选提醒、实际提示次数、打扰感、关闭率及观察覆盖率；不以进食量下降、体重或血糖变化作为本版本成功条件。
- `reminder-rule-v1` 与全部参数写入版本清单；调整参数后重跑冻结验证集。不宣称本版本改善 HbA1c、预防或治疗糖尿病。

## 5. 餐前食物识别

### 5.1 模式与优先级
云端识别为可选功能；配置真实服务并取得传输同意后，默认执行“拍照 → 输入人数 → 自动评价”，逐菜纠错为可选。未配置密钥、离线且无可用本地模型时，显示当前识别不可用，并提供手动类别/大致比例录入；输入不足时不生成完整分数，不能模拟成功结果。

| 方案 | 说明 |
|---|---|
| MVP 云 VLM | 可选中国大陆可访问的视觉语言模型服务（如通义千问视觉系列），通过自有服务端代理；具体型号、价格及地域可用性实施时核实 |
| 完全离线路线 | SmolVLM2 500M ONNX 量化或经评估的其他小模型，按需缓存；优先验证中文菜品识别能力、Safari 内存与延迟 |
| 专用视觉模型 | 后续可用食物分类/检测模型，需足够中式菜品数据，单分类模型不适合复杂多菜场景 |

首次 MVP 可保留 manual provider + mock fixtures（仅用于测试）+ cloud provider 接口，使用者明确配置真实服务后再启用云功能。

### 5.2 处理流程
1. 用户明确同意餐前拍照；如果是云分析，再单独告知并同意图片传输。
2. 拍摄完整餐盘/餐桌，尽量从上方拍摄并包含主食、菜品；可裁剪以避开人脸、地址等隐私信息。裁剪掉食物会影响评价完整性。
3. 将照片缩放至最长边约 768–1024 px，JPEG 压缩、去除 EXIF；不做实时照片上传。
4. 输入用餐人数，预填 1，校验为 1–99 的整数。人数是本地表单数据，不由 VLM 推断，也无需传给模型。
5. VLM 仅输出可见菜品、可见组成、类别、可见面积占比候选及不确定项；不输出评分、用户确认、实际食用、精确克重、热量或隐藏配料事实。
6. 将输出解析并按严格 schema 校验；失败可有一次有限重试，否则进入手动录入。校验后由本地生成记录 ID、来源和质量评估，再按 §6 自动计算评价；无需用户逐菜确认。
7. 展示“供 N 人共餐参考”的整餐搭配分、可见比例、依据与局限。用户可选编辑菜名、增删类别、补充未拍到的主食或修正大致比例；修改后立即重新计算。不询问共享/本人吃过，不推算每人吃了多少。
8. 默认原图仅驻留识别任务内存；任务成功/失败/取消后释放，默认不持久化。纠错基于结构化结果；需要再次查看原图时由用户重新选择/拍摄，不暗中保留原照片。

### 5.3 统一接口与示例数据
```ts
type FoodGroup = 'grain_starch' | 'nonstarchy_vegetable' | 'fruit'
  | 'protein_animal' | 'legume_soy' | 'dairy' | 'nuts_seeds' | 'other' | 'unknown';

// grain_starch 包含谷类和薯类/玉米等淀粉类蔬菜；groups 可描述多种营养角色。
// 实际比例计算使用不重复的可见组成，每个组成仅有一个主要分组。
type Certainty = 'high' | 'medium' | 'low' | 'unknown';
type FoodCandidate = {
  name: string;
  groups: FoodGroup[];
  visibleParts: {
    name: string;
    primaryGroup: FoodGroup;
    role: 'main' | 'side' | 'garnish' | 'unknown';
    // 占照片中可见固体食物投影面积的比例；非重量/体积/营养素比例。
    // 无法估计则 null，不能拿菜品个数替代面积。所有组成不得重复计数。
    visualAreaShare: number | null;
    certainty: Certainty;
  }[];
  possibleIngredients: string[];
  certainty: Certainty;
  uncertaintyNotes: string[];
};
type FoodRecognition = {
  schemaVersion: 2;
  status: 'ok' | 'partial' | 'unavailable';
  items: FoodCandidate[];
  imageHints: {
    mealCompleteness: 'apparently_complete' | 'partial' | 'unknown';
    perspective: 'near_top_down' | 'oblique' | 'unknown';
    proportions: 'estimable' | 'uncertain' | 'unavailable';
  };
  limitations: string[];
};
interface FoodRecognitionProvider {
  recognize(image: Blob, signal: AbortSignal): Promise<FoodRecognition>;
}

// 以下字段只由本地表单、应用逻辑和规则引擎创建；不是 Provider 响应字段。
type MealCompositionRecord = {
  id: string;
  sessionId: string;
  recordScope: 'table_meal';
  dinerCount: number;
  analysis: FoodRecognition;
  // 保留原始分析；纠错单独记录，只由用户表单创建，不能来自模型响应。
  userEdits: {
    items: FoodCandidate[] | null;
    visibleProportions: { V: number; P: number; C: number } | null;
    mealCompleteness: 'complete' | 'partial' | null;
  } | null;
  inputRevision: number;
  reviewState: 'auto_analyzed' | 'user_edited';
  source: 'cloud' | 'local' | 'manual';
  providerVersion: string | null;
  analyzedAt: string;
  editedAt: string | null;
};
```

VLM prompt 要求严格 JSON schema；禁止输出热量、克重、药物建议、诊断、推断血糖和隐藏的食材作为确定事实。`possibleIngredients` 不参与存在性判断、比例或评分；`certainty` 与 `imageHints` 只是模型意见，不是经校准的概率或图像真值。

信任边界：所有层级使用严格白名单，拒绝额外字段，尤其是 `userConfirmed`、`consumption`、`reviewState`、`userEdits`、`dinerCount`、`score`、本地 ID 和时间戳；通过类型检查也不能把模型内容提升为用户声明。限制菜品数/组成数/字符串长度，检查比例为有限数且处于 `[0,1]`；需要完整比例时检查不重复组成的占比总和在 `1±0.02` 内，不能用归一化掩盖漏项。显示文本转义，不执行模型内容。Provider 与数据库记录分别定义 schema，不将外部对象直接 spread 进本地记录。

有效输入由本地将原始分析与显式 `userEdits` 合并产生。用户主动填写的大致比例也要校验非负、有限且和为 1，并标注“用户估计”；这可以替代自动比例估计，但不能自动证明照片外的整餐完整。只有用户另外补充完整整餐信息时才能相应修正完整性；单纯输入人数不等于确认了食物结果。

### 5.4 云代理（选择启用时）
- `POST /api/food-recognition`：multipart image + locale，响应 FoodRecognition。
- 服务端限制文件类型、最大上传体积（建议 2 MB）、超时、并发和日调用预算；验证实际图像格式。
- API key 环境变量，仅服务器使用；禁止写到 Vite 客户端配置、PWA 缓存或 repo。
- 真实部署前提供访问控制与滥用限流；日志不含图片、健康资料或密钥；不默认保留图像，核实供应商保留政策和数据地区。
- 明确网络错误、速率限制、超时与离线回退；不循环重试、不阻断餐中功能。
- 不传输餐中视频、身份、面部 landmarks、病史或完整膳食历史。营养规则在本地执行。

## 6. 本地营养规则引擎

### 6.1 评价对象与依据

输入：整餐可见食物类别与大致面积比例、用餐人数、可选口味/过敏/饮食禁忌及近期整餐记录。输出：可解释的整餐搭配分、比例观察、可选择的搭配方向与数据局限。默认自动评价，不以逐菜确认作为前提。

依据：[中国营养学会对《膳食指南（2022）》的解读](https://www.cnsoc.org/activitykit2/6522002010.html)支持食物多样、合理搭配；[ADA Diabetes Plate](https://diabetes.org/sites/default/files/2025-07/Nutrition_DFH_Diabetes-Plate-Flyer.pdf)提供约一半非淀粉蔬菜、四分之一蛋白质食物、四分之一碳水食物的餐盘教育框架。前者的每日/每周多样性建议不能变成单餐必须达标的种类数，后者不能直接证明多人餐桌的照片面积等于个人餐盘比例。

因此本版采用“蔬菜、蛋白质食物、主食的正餐搭配参考”模板。**100 分制是产品自定义的可解释启发式分数，不是经临床验证的营养量表或医学健康评分；照片面积只是可见搭配的代理，不是重量、体积、能量或宏量营养素占比。** 对明显不适用该模板的零食/饮料照片、特殊饮食或无法判断的混合食物，只给组成观察，允许跳过模板。

### 6.2 人数与比例计算

- `dinerCount` 只用于“供 N 人共餐参考”的记录和文案。相同食物与比例，人数从 1 改为 4，分数保持一致；不得将总菜量除以人数推断个人摄入，也不按“每人几道菜”加减分。
- 本地 taxonomy 将清楚识别的非淀粉蔬菜归 V；肉/鱼/蛋/豆腐等归 P；谷薯/面食/淀粉类蔬菜归 C。干豆等兼具多种营养角色时，本版选择一个主要餐盘角色（干豆默认 P），描述中保留多标签，但同一可见组成只计一次面积，不等同于按营养素分配。
- 菜肴按可见组成拆分，例如肉炒青菜中能辨认的肉与青菜分别归组；仅凭菜名或隐藏配料不能臆造分量。装饰性葱花/调味料不作为主要组成加分；汤汁、容器和空白背景不计食物面积。
- 水果、奶、坚果等旁配单列观察，不因单餐没有它们扣分；若它们是照片中的正餐主体，或旁配/主餐界限不清，本版三类模板不适用。无法归组的主要食物保留 unknown，不能删去后重算为“完整比例”。
- 仅在比例可用时，对不重复的 V/P/C 主餐组成可见面积求和为 `aV,aP,aC`，计算 `p=(aV,aP,aC)/(aV+aP+aC)`；同时保留原始占比与未归组信息。禁止按菜品数、盘子数或标签数计算比例，也不使用容器面积代替食物面积。

### 6.3 自动评分 v1

完整评分需要：人数有效、模板适用、照片看起来包含完整整餐、无未归组的主要组成、全部比例数值有效、关键组成识别清楚，且拍摄角度/遮挡通过质量门槛。图像规则与 Provider 的比例质量门槛必须在真实照片集上验证并固定版本；模型单独自报 `high` 或合法 JSON 不足以认定比例可靠。多盘深浅不同、严重透视、碗内遮挡或模糊时，自动转为部分评价，用户可选修正大致比例，不增加强制确认步骤。

| 项目 | 分值 | 确定性规则 |
|---|---:|---|
| 主体搭配覆盖 | 40 | 作为主要组成出现的 V 得 20、P 得 10、C 得 10；已完整观察且确实未出现的组得 0；未知则该项未评。少量装饰不算主体；名称与面积为零等输入冲突时转为部分评价 |
| 可见比例匹配 | 60 | 参考中心 V/P/C = 50%/25%/25%；容差带分别为 40–60% / 15–35% / 15–35%，按下式计算 |

令 `distance(x,[l,u]) = max(l-x, 0, x-u)`，则：

```text
D = distance(pV,[0.40,0.60]) + distance(pP,[0.15,0.35]) + distance(pC,[0.15,0.35])
ratioPoints = max(0, 60 - 100 * D)
rawScore = coveragePoints + ratioPoints
displayScore = round(rawScore / 5) * 5
```

权重、容差带、线性距离和 5 分粒度均为产品初始参数，不是指南规定的临床阈值；容差用于避免把粗略图像差异过度解释成精确营养差异。界面标为“整餐搭配参考分（估计）”，同时展示组成和大致比例；不显示优秀/不及格、进食额度或疾病风险。更丰富的蔬菜种类、全谷物、不同蛋白来源用文字说明，本版不把食材数量直接变成单餐达标任务。

示例：完整照片中 V/P/C 为 50/25/25，三组均为主体，参考分为 100；30/35/35 时为 90；1 人与 4 人共餐得分相同。这表示与当前模板的匹配程度，不证明营养充足或适合某位糖尿病患者。

**部分评价规则**：比例未知时 `total=null`、`ratioPoints=null`，仍自动展示已识别搭配和可解释的覆盖项，例如“已识别搭配 30/40，比例暂未评价”；未知项标未评，不计成 0，也不把部分分数折算成 100 分。照片不完整时不因“没有拍到”扣分；识别不可用且无手动信息时不出数字。用户可以继续用餐或选择纠错，不受评价失败阻断。

### 6.4 历史与建议

- 当前整餐与最近 7 天是两个时间尺度；历史只说明“记录中的整餐出现过什么”，不说明本人吃过什么，也不从单餐分数推断个人营养充足程度。
- 记录覆盖展示“过去 7 天有 X 天、Y 餐记录”，不把相机 `trackingCoverage` 当作饮食覆盖率，也不假定每天固定三餐。未记录、照片外及 unknown 不等于未摄入。
- 从已记录整餐里寻找较少出现的食物种类和搭配灵感，自动识别与用户修正的来源分别保留；“记录中较少出现”不能改写成“你缺乏这种营养”。
- 示例：本次识别有米饭、肉、青菜；下一餐可尝试鱼或豆腐、不同种类蔬菜及全谷物主食。说明这是搭配灵感，不是在补偿上一餐，也不要求吃更多或更少。
- 不通过照片推断克重、钠、糖、油、营养素不足或过敏安全性；过敏/医嘱信息由用户提供，不能保证图片排除过敏原。不根据病史生成个人碳水限额、进食时间处方、药物剂量或血糖预测。
- 规则模板分语言维护（zh-CN 优先、en-US 可扩展），包含规则 ID、依据版本和原因。整餐搭配评分不包含餐中进食次数、速度、提醒次数或用餐时长，不生成行为评分、惩罚语句或少吃建议。
- 历史太少时说明“记录还不足以观察长期搭配”；单餐评价仍可独立生成。糖尿病患者遵循个人医疗计划，餐盘教育框架不替代临床营养师。

建议输出：
```ts
type NutritionFeedback = {
  scope: 'table_meal';
  dinerCount: number;
  score: {
    ruleVersion: 'meal-composition-v1';
    status: 'estimated' | 'partial' | 'unavailable';
    total: number | null;
    coveragePoints: number | null;
    coverageUnassessed: ('V' | 'P' | 'C')[];
    ratioPoints: number | null;
    visibleProportions: { V: number; P: number; C: number } | null;
    reasons: string[];
  };
  observations: string[];
  suggestions: { id: string; title: string; reason: string; examples: string[]; sourceId: string }[];
  limitations: string[];
  insufficientHistory: boolean;
};
```

## 7. 数据与隐私

本地数据库建议：
- `sessions`：id、startedAt、endedAt、status、duration、trackingCoverage、optionalUserReflection、foodRecognitionStatus、version。
- `mealCompositions`：MealCompositionRecord；只记录整餐类别/可见比例、人数、分析来源和可选修正，不保存共享/本人吃过标记、克重或热量。
- `mealFeedback`：sessionId、inputRevision、NutritionFeedback、computedAt；本地计算并匹配输入版本，编辑后覆盖失效评价，不把模型响应中的分数写入。
- `preferences`：locale、reminderEnabled（首次默认 false）、reminderFrequency（standard / fewer）、soundEnabled、preferredFoods、optionalAllergens、privacySettings。
- `diagnostics`：按选择保存的技术汇总（FPS、延迟、错误类型、测试版本）；有保留上限。
- `rulesManifest`：搭配评分/提醒规则版本、模型版本、资源哈希及经过验证的配置清单。验证状态由本地随发布版本提供，不接受 Provider 设置。
- 持久化日期使用 ISO/epoch，展示时使用设备时区；帧/事件及冷却使用单调时钟，只在同一运行期/观察段比较，不直接转换成日期。会话暂停时间与有效观察时间分开，浏览器重启后重建观察段。

默认无账户、无跟踪广告、无遥测、无视频上传。用户可导出 JSON、删除指定会话、清除全部数据及模型缓存。浏览器系统可能清理 PWA 数据；不承诺永久保存。后端仅为可选云识别代理。面向公众时需根据实际部署、健康数据处理方式、产品宣称和目标地区另行开展隐私/合规审查。

## 8. 中国大陆无 VPN / 离线策略
- 构建后所有第三方 JS、WASM、.task 文件、图标、字体、音频都从自己的 origin 获取，禁止运行时依赖 Google Storage、Google Fonts、Hugging Face、jsDelivr 等外站。
- 检查 MediaPipe 版本是否存在遥测；通过配置、资源自托管及 CSP/网络审计控制非必要请求。版本与许可/NOTICE 一并保留。
- 使用 HTTPS；初期可测试香港节点的阿里云/腾讯云静态托管和同源 API 代理；大陆规模部署根据实际要求办理备案/合规。香港节点不保证稳定，必须在真实大陆网络验证。
- Service Worker precache UI、WASM/JS 和基础模型；使用清楚的“离线资源准备完成”状态。可选大 VLM 单独下载，检查缓存配额及完整性，不与小型基础包强绑定。
- 缓存更新按版本原子化，保留上一成功版本直至新版本完整；离线刷新与 PWA 冷启动必须可用，缓存被清除时提示重新下载。
- 云模式需要网络，并明确显示；断网时改为手动录入餐前类别/可选比例，餐中追踪及规则建议仍可执行。比例不足时给部分评价，不伪造自动识别或完整分数。
- 核心离线验收：首次完整下载后开启飞行模式，关闭并重新启动 PWA，完成手动整餐记录、人数输入、适当的完整/部分评价、餐中相机识别、餐后反馈及历史查看。

## 9. 资源与性能预算（非实测）

| 项目 | 初始估算 / 目标 |
|---|---|
| Face .task | ~3.8 MB |
| Hand .task | ~7.8 MB |
| WASM | 单选版本约 9–12 MB；多变体缓存会增大 |
| 基础 App 资源 | 25–50 MB（含缓存预算，实际由 build 清单计算） |
| 餐中 RAM | 150–350 MB 初步估计，峰值目标 ≤500 MB |
| 本地可选 VLM | SmolVLM2 500M q4f16 组件约 357 MB；完整资源暂估 400–500 MB |
| 本地 VLM RAM | 0.7–1.5 GB 粗略估计；Safari 内存/算子兼容性必须实际验证 |
| 餐中帧率 | 自适应，初始 1–10 FPS 推理 |
| 续航 | 30 分钟尽量 ≤5% 电量下降，属优化目标并非预期保证 |
| 会话时间 | 30 分钟正常，60 分钟压力测试 |
| 历史数据 | 仅摘要的小量数据；原图和视频默认不保留 |
| 成本 | 餐中无 AI API 成本，云餐前按次计费；静态托管/带宽仍有成本 |

iPhone 16 Pro 的物理 RAM 为 8 GB，但 Safari 网页可用额度远小于全机 RAM，并因设备/版本/压力情况变化。不要硬编码固定 Safari 内存上限。Web API 通常无法可靠读取 iOS RAM、温度或电池数据；使用 Web Inspector/Xcode Instruments（适用时）、系统日志和人工测试记录，不要把缺失指标伪装成数字。

## 10. 测试与验收

### 10.1 自动化
- 搭配规则：空输入、unknown/照片不完整、混合菜、主食未拍入、多标签不重复计面积、旁配/装饰、中文菜名、过敏/偏好；同一照片改人数不改分。50/25/25 得 100、30/35/35 得 90；比例未知时总分为 null，部分分数不得折算为 100。无个人实际摄入推断。
- 提醒规则：§4.4 正反例、恰好 10 s 不算短间隔、只有 4 个事件不提醒、最新间隔已变长不提醒、热身/连续观察不足、冷却边界、重复事件、次数上限、音频失效/过时丢弃；UNKNOWN、静音、重开或暂停后不能借旧窗口触发。以 fake clock 验证，避免等待实际秒数。
- 状态机：合成 landmark 序列，包括正常接近/离开、遮挡、说话、喝水、相机丢失、重复帧、时间戳异常；使用 fake clock。
- 本地存储：迁移、保存、导出、删除，刷新恢复；暂停/中断不重复写入。
- Provider：严格 schema 校验、无密钥、拒绝同意、超时、异常响应、离线 fallback、取消请求；嵌套注入 userConfirmed/consumption/reviewState/userEdits/dinerCount/score/ID/时间戳一律拒绝；NaN/Infinity/负比例/重复组成/不完整面积和不得获得完整评分。自动分析不标成用户确认。
- PWA：manifest、网络请求白名单、冷启动、模型版本更新；浏览器端不得出现 API key。
- E2E：桌面 mock 摄像头验证流程和错误；真机测试仍是必需。

### 10.2 真机测试计划
至少一台 iPhone 16 Pro、如有更新机型再补充；记录 iOS/Safari 版本。分别测试 Safari 与主屏幕 PWA、CPU/GPU 两种模式、均衡/省电配置。
- 每种核心配置 30 分钟，候选最佳配置 60 分钟；同一屏亮度、网络状态、相近室温，不边充电。记录前后电量、人工发热等级、时延趋势、崩溃、中断及可恢复性。
- 多餐测试样本：筷子、勺子、叉子、徒手，左右手；正面/偏角、明暗、遮挡、戴眼镜、多人背景。
- 以获得明确测试同意的人工标注为参照，按 §10.3 固定事件定义、匹配窗口、分母与通过条件。不收集未同意的旁人资料。
- 分开评估检测质量与提醒接受度；不能用进食量下降当作成功指标。
- 餐前 VLM 测试集建议覆盖至少 30–50 张不同中式多菜照片和西式餐盘；评价菜品/类别 precision、recall、不确定项、用户更正率、端到端时延；额外人工标注可见投影比例、主食遗漏、混合菜和不适合比例估计的照片。人工面积标注只验证照片代理，不作为重量/个人摄入真值。禁止用生成示例替代实际照片评测。
- 完整评分质量门槛：按组面积比例平均绝对误差初始目标 ≤10 个百分点，且不适合比例估计的冻结照片中被错误放行完整评分的比例 ≤10%；同时报告适合评分照片的实际放行比例，不能靠全部拒判通过。小样本仅为工程初筛，不宣称营养学有效性；未验证的 Provider/模型版本默认部分评价，用户可手动提供比例。
- 使用大陆移动/联通/电信及家用 Wi-Fi 中可获得的网络测无 VPN 下载、云代理与飞行模式。
- 初始目标：事件 precision ≥90%、recall ≥85%，并满足 §10.3 的提醒级别验收；30 分钟连贯运行、无原视频上传，UI 可暂停/结束，低质量时无误导提醒。确认和播放延迟分别测量，不能把慢确认隐藏在“确认后提示快”里。
- 任何目标未达成应记录失败及建议，不虚构测试结论。未获真机访问时清楚标注 NOT RUN。

### 10.3 行为识别与提醒的 POC 闸门

**通过关键点演示只表示工程链路可行，不能直接启用进食提醒。** Phase 0 必须交付两个独立结果：A 相机/模型/性能链路；B 事件识别与静默候选提醒。可继续开发存储等独立模块，但 B 未通过时，面向用户的行为提醒保持关闭。

1. **固定目标事件**：人工能辨认的食物由餐具/手送至嘴部的一次接触周期；多次咀嚼不是多个事件，喝水、擦嘴、说话、摸脸不是正样本。标注接触时刻、撤离完成时刻与观察是否受阻；无法辨认的参考片段单列，不凭模型输出反向定义真值。
2. **真实样本先行**：最小工程初筛包含至少 3 位已同意成年人；每种拟支持的餐具/方式（筷子、勺子、叉子、徒手）在冻结验证集中至少 100 个真实事件，另覆盖说话、饮水、擦嘴、摸脸、夹菜未入口、遮挡及旁人进入等负样本。配置计划启用的提醒必须另有足够连续用餐段供 §4.4 回放，并累计至少 60 min 明确非进食的负样本观察。此数量是工程采样起点，不是临床样本量论证。
3. **调参与验收分离**：按参与者/会话划分调参与冻结验证数据，至少留一位未参与调参的参与者；冻结模型、阈值、FPS、委托模式与提醒版本后再验收。报告人数、事件数、观察分钟数、餐具、机位、光照、设备和 iOS 版本，不能只展示成功片段。
4. **事件匹配与分母**：使用接触时刻 ±1 s 的预设一对一匹配，重复输出计 FP、未匹配参考事件计 FN。主指标为完整测试段上的端到端 precision/recall，模型主动 UNKNOWN 或丢跟踪导致的真实事件漏检仍计 FN；另报“可观察子集”指标、拒判率与有效观察时长，不能靠沉默获得高准确率。参考本身无法判读的片段数量和排除时长另报。
5. **通过条件**：各拟支持餐具/配置分别达到 precision ≥90%、recall ≥85%，报告样本数与不确定性；撤离完成到事件确认的 p95 ≤1 s，确认到实际音频起播的 p95 ≤1 s，接触到提示的总体延迟另外报告。音频管线可在单独诊断模式以测试事件验证，不必先启用面向用户的行为提醒。低质量、暂停、背景人物接管和 UNKNOWN 段不允许有候选/实际提醒。
6. **提醒本身另验**：用冻结参数回放相同时间轴的人工事件与模型事件，候选提醒按 ±5 s 的预设窗口一对一匹配；未匹配的模型候选为额外提醒，未匹配的人工候选为遗漏机会。工程初筛目标为额外候选 ≤1 次/有效观察小时，人工候选机会检出率 ≥80%；明确非进食的负样本累计 60 min 内不得产生候选提醒。每个拟启用配置至少有 20 个来自真实连续用餐段的人工候选机会，少于此数只报告探索结果。以上窗口、频率、机会数和检出率均是暂定产品验收参数，不是研究给出的健康阈值；不足时标为证据不足，不能宣布通过。
7. **失败分支**：筷子或困难负样本未通过时，先调整观察机位/特征/采样率，必要时验证餐具/ROI 检测；未通过前仅提供诊断与整餐记录。UI 明示当前未启用行为提醒，不用定时提示伪装实时识别。没有真实样本或真机访问时 B 标为 NOT RUN，不能签发配置通过状态。

评测默认采用现场人工时间标注和本地派生特征；如确实需要评测录像，必须另行明确同意、限定用途与删除期限，不改变产品默认不录制/不上传视频的行为。交付混淆计数、逐配置结果、静默提醒对照、失败案例与改进决定；合成序列只用于自动化边界测试。

## 11. 医学与产品证据边界
观察性研究发现进食速度与二型糖尿病风险关联；并不能由此推断改变速度就能按相同幅度降低风险。部分短期试验同时改变进食顺序，存在混杂；已有研究证明实时行为反馈能改变进食节奏，但尚无此 App 改善 HbA1c 的临床证据。不要在 UI、营销、报告中宣称预防/治疗/逆转糖尿病。

§4.4 中 10 s 来自特定餐叉试验，其他提醒参数是待验证的产品选择；不能把整个规则包装成已获临床验证的方案。§6 的整餐搭配分只表示照片可见结构与选定模板的匹配程度，权重与公式由产品定义；既不是《中国居民膳食指南》或 ADA 发布的评分，也不是个人摄入或代谢健康评估。所有研究证据与产品参数分别标注版本，研究检索/核对日期为 2026-12-22。

参考资料（实现时按版本核对）：
- WebKit Safari 26 WebGPU：https://webkit.org/blog/17333/
- WebKit Safari 18.4 Wake Lock：https://webkit.org/blog/16574/
- MediaPipe Face Landmarker：https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker
- MediaPipe Hand Landmarker：https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker
- Screen Wake Lock：https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API
- SmolVLM2 ONNX：https://huggingface.co/HuggingFaceTB/SmolVLM2-500M-Video-Instruct/tree/main/onnx
- 中国居民膳食指南：https://dg.cnsoc.org/article/04/D5ZFYyhzTgmHGvOsfS-1hg.html
- ADA Meal Planning：https://diabetes.org/food-nutrition/meal-planning
- ADA Mindful Eating：https://diabetesfoodhub.org/blog/mindful-eating-approaches-while-managing-diabetes
- 进食速度队列研究：https://pmc.ncbi.nlm.nih.gov/articles/PMC8125533/
- 速度/进食顺序试验（注意混杂）：https://pmc.ncbi.nlm.nih.gov/articles/PMC7551722/
- 智能餐具行为反馈 RCT：https://pubmed.ncbi.nlm.nih.gov/28192220/ 、https://pubmed.ncbi.nlm.nih.gov/31640791/
- 2017 RCT 作者机构摘要（§4.4 的来源）：https://research.birmingham.ac.uk/en/publications/the-effect-of-real-time-vibrotactile-feedback-delivered-through-a/
- 2019 RCT 出版社全文：https://link.springer.com/article/10.1186/s12966-019-0857-7
- 速度与摄入系统综述（Robinson 等，2014）：https://pubmed.ncbi.nlm.nih.gov/24847856/
- 反馈形式系统综述（2024）：https://pubmed.ncbi.nlm.nih.gov/38178230/
- 中国营养学会“食物多样，合理搭配”解读：https://www.cnsoc.org/activitykit2/6522002010.html
- ADA Diabetes Plate 教育材料（2025）：https://diabetes.org/sites/default/files/2025-07/Nutrition_DFH_Diabetes-Plate-Flyer.pdf

## 12. Codex 实施任务与交付顺序

**原则：先真功能、后 UI；逐步验证，禁止只搭空壳。每阶段完成后运行相应测试并记录结果。**

### Phase 0 — POC（最高优先）
- 初始化（或检查现有）React/TS/Vite 项目与 lint/test；建立版本清单。
- 自托管 MediaPipe JS/WASM/.task，建立可运行的 HTTPS 诊断网页。
- A 工程链路：真实 camera → 实际 Face/Hand landmark → overlay + FPS/latency → start/pause/stop。
- CPU/GPU 配置切换，Wake Lock、错误反馈、资源释放。
- B 行为可行性：实现最小特征提取/事件状态机/质量 gate，使用真实进食和困难负样本验证事件；按 §4.4 运行静默候选提醒，按 §10.3 给出分餐具/机位的通过、失败或证据不足结果。此阶段不需要完整产品 UI。
- 提供真机测试清单、记录实际性能；无法执行真机测试时标注，并提供用户操作步骤。
- A 可用后才进入 B；仅通过 A 不代表核心进食识别成立。B 未通过时先迭代检测方案，可开发独立基础模块，但行为提醒保持禁用；不得把 NOT RUN 或 mock 结果当作通过。

### Phase 1 — 餐中 MVP
- 在 POC 已验证的配置上完善特征提取、状态机、质量 gate、§4.4 的确定性提醒规则、可关闭音频、调度器及会话摘要；不向未验证的餐具/机位默认放开行为提醒。
- IndexedDB、开始/校准/用餐/结束、隐私、历史、诊断。
- PWA 资源缓存与无网络运行。实现相机中断恢复和缓存失败提示。
- 基础目标：可以完成一顿真实的用餐会话。

### Phase 2 — 食物识别与推荐 MVP
- 餐前拍照、人数输入、自动整餐搭配评价、可选纠错/跳过、手动录入及食物 taxonomy；删除共享/本人吃过确认流程。
- CloudProvider 后端代理与配置文档；未配置时完整离线降级。
- Provider 候选数据与本地用户操作/评价 schema 分离，严格拒绝越界字段；自动识别结果不能写成用户确认。
- §6 的本地评分与建议、会话摘要、7 天整餐类别回顾；照片比例不可靠时部分评价，保持人数改变不影响同一餐的搭配分。
- 接入前做好异常响应、上传同意、图片释放、限流、日志审计。
- 端到端验证完整闭环；拍照识别的质量测试与提醒质量测试独立。

### Phase 3 — 优化（后续）
- 中文菜品识别准确率、动态帧率与功耗优化；30 天历史与更丰富食物知识库。
- 本地 VLM feasibility spike：按需下载，测试加载耗时、内存、中文、多菜照片；不达标保持混合路线。
- 有数据后加入时序模型、餐具识别；必要时切换 Capacitor 原生适配。
- CGM 关联分析为研究性功能，另行设计隐私、证据、设备/数据接口、安全验证，不在本 MVP 承诺。

### 交付物
源代码、README（安装、开发、构建、HTTPS、资源下载、可选云配置、真机调试）、锁定依赖和资源 manifest、单元/E2E 测试、诊断导出、性能报告模板、分餐具事件评测与静默提醒报告、提醒/搭配评分规则版本及来源、已知限制。任何未落实的功能明确标注，不留假数据。

### 开工指令（可直接交给 Codex）
读取本文，检查 repository。先实现 Phase 0 可在 iPhone Safari 测试的 HTTPS POC：A 包含自托管 MediaPipe、真实双模型视频推理、GPU/CPU 两种模式、可视化诊断、Wake Lock 和释放/恢复资源；B 包含最小事件检测、真实负样本及 §4.4 静默提醒验证。按 §10.3 独立报告 A/B 结果，不能仅因关键点能运行就开启行为提醒。运行能运行的自动测试，列出无法验证的真机项目和本地运行/部署步骤。根据验证结果再按 Phase 1、2 逐项推进；食物部分采用拍照后输入人数、默认整餐评价、可选纠错，不追踪个人实际食用。不提前把临床效果、识别精度、照片比例质量或续航目标当作既定事实。未提供 API 凭据时不要阻塞基础 POC，不要产生实际外部调用费用。
