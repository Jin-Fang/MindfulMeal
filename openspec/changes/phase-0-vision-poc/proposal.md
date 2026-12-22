# Phase 0 餐中视觉 POC

## Why

当前项目已有可部署的前端骨架。进入餐中 MVP 前，需要在 iPhone Safari 上分别验证相机与模型链路，以及基于真实用餐样本的动作识别与静默候选提醒。

## What Changes

- 提供 HTTPS 诊断页，运行本地 Face 和 Hand 模型，观察相机、推理与中断恢复表现。
- 检测高可信的疑似入口接触周期，并按产品设计 v1 在诊断中生成静默候选提醒。
- 按餐具和机位报告两项独立验收结果，保留证据不足和未运行的状态。
- 在诊断页内引导采集、人工标记、时间序列对齐和初筛报告，保存本机进度。
- 将正式提醒、完整用餐流程、整餐搭配评分和历史记录留给产品设计 §12 中的后续阶段。

## Capabilities

### New Capabilities

- `meal-vision-diagnostics`：用餐相机、端侧双模型、会话生命周期与诊断指标。
- `meal-event-validation`：疑似入口事件、静默提醒和按配置验收。

### Modified Capabilities

## Impact

涉及 React/Vite 诊断入口、浏览器相机与 Wake Lock、MediaPipe 本地资源、时序规则和测试。沿用现有静态部署方式。验收范围与阶段顺序见 `openspec/product-design.md` §4、§7、§9–12。
