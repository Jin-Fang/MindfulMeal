# 开发环境

## Purpose

统一 MindfulMeal 的本地工具链、验证命令和静态部署产物。开发者和托管平台使用同一份锁文件构建前端，便于在接入相机和模型之前验证浏览器运行环境。

## Requirements

### Requirement: 可复现的项目安装

项目 SHALL 在 `package.json` 中锁定 pnpm 与 Node.js 版本，并通过 `pnpm-lock.yaml` 锁定依赖。

#### Scenario: 在新环境安装依赖

- **WHEN** 开发者运行 `pnpm install --frozen-lockfile`
- **THEN** pnpm 按锁文件安装依赖，项目脚本使用固定的 Node.js 版本

### Requirement: 统一验证入口

项目 SHALL 提供 `pnpm run check` 和 `pnpm run test:e2e` 供本地及构建环境验证。

#### Scenario: 验证生产构建

- **WHEN** 开发者运行 `pnpm run check` 并运行已配置浏览器的 `pnpm run test:e2e`
- **THEN** 代码通过 lint、单元测试和类型检查，浏览器能够加载生产构建首页

### Requirement: 静态构建

项目 SHALL 将前端产物写入 `dist/`，供 HTTPS 静态站点部署。

#### Scenario: 构建前端

- **WHEN** 开发者安装开发依赖并运行 `pnpm run build`
- **THEN** 构建生成可在静态服务器访问的 HTML、JavaScript 和 CSS，无需 API 凭据
