# MindfulMeal

产品需求、技术设计、证据依据和阶段路线见 [OpenSpec 产品设计](./openspec/product-design.md)。

## 本地开发

项目使用 Node.js 24 LTS 和 pnpm。项目脚本使用 `package.json` 中固定的 Node.js 版本，首次安装时 pnpm 会自动获取所需版本。依赖版本由 `pnpm-lock.yaml` 固定。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

打开 [本地开发页](http://localhost:5173)。新机器可以用 `npm install --global pnpm@12.30.1` 安装项目所需的 pnpm。首次开发或构建时会校验并准备 MediaPipe 模型与 WASM 文件。

## 验证

```sh
pnpm run check
pnpm exec playwright install chromium
pnpm run test:e2e
```

`check` 运行 ESLint、Vitest、TypeScript 检查与生产构建。浏览器测试会重新构建并预览生产产物。在已经安装 Chrome 的机器上，也可以执行 `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome pnpm run test:e2e`。

## 静态部署

```sh
pnpm install --frozen-lockfile
pnpm run build
```

将 `dist/` 部署到启用 HTTPS 的静态站点。如果托管平台负责构建，使用仓库根目录、Node.js 24、pnpm 12，构建命令为 `pnpm run build`，发布目录为 `dist`。首次构建需要从清单中的 Google 地址下载两个固定版本模型。也可以预先将校验匹配的模型放到 `public/vision/models/`，以清单中的路径命名。浏览器运行所需资源均在构建产物内。

### Vercel 测试站

在 Vercel 新建独立的 `mindfulmeal` 项目，连接 `OpenCraft-AI-Lab/MindfulMeal`，生产分支设为 `main`。在 Preview 和 Production 环境设置 `ENABLE_EXPERIMENTAL_COREPACK=1`，让 Vercel 使用项目固定的 pnpm。部署会按 [vercel.json](./vercel.json) 执行 lint、单元测试、类型检查及生产构建。GitHub Actions 另跑 Chrome 浏览器测试及 OpenSpec 校验。

在 Vercel 项目的 Domains 中添加 `mindfulmeal.opencraft-ai.com`。使用 Cloudflare DNS 按 Vercel 给出的值为 `mindfulmeal` 建立 DNS only 的 CNAME。HTTPS 证书签发后，可打开该域名在 iPhone Safari 进行 Phase 0 测试。

## Phase 0 诊断

首页提供前置相机、CPU/GPU、采样模式、暂停和恢复、性能指标及 JSON 导出。需要单独点击按钮才能播放测试音。诊断可记录静默候选，行为提醒保持关闭。

用 iPhone Safari 打开 HTTPS 静态站点即可测试。同一局域网也可以用 iPhone 已信任且覆盖访问地址的证书运行。

```sh
pnpm build
VISION_HTTPS_KEY=certs/key.pem VISION_HTTPS_CERT=certs/cert.pem pnpm preview --host 0.0.0.0
```

模型来源、许可、版本和哈希在 [资源清单](./src/vision/asset-manifest.json)。真机测试记录和评测数据格式见 [Phase 0 验证](./docs/phase-0-validation.md)。

## OpenSpec

```sh
pnpm exec openspec list
pnpm exec openspec validate --all --strict
```

在 Codex 的 Skills 菜单中选择 `openspec-propose` 提出变更、`openspec-apply-change` 实施、`openspec-archive-change` 归档。变更和规格分别位于 `openspec/changes/` 和 `openspec/specs/`。更新项目中的 OpenSpec 依赖后，运行 `pnpm exec openspec update` 刷新 Codex skills。

用 `pnpm exec openspec list` 查看[待实施变更](./openspec/changes/)，从对应的 `tasks.md` 接手。阶段顺序见产品设计 §12，后续变更可引用生效规格与归档记录。
