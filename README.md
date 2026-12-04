# 焦栈

一个中文的摄影成像工作台，包含两个可切换的工作台：

- **错相超分台**（默认）：同一焦位下若干张小于 1 像素的亚像素错相照片 →
  选区核对偏移/模糊/重叠 → 保留一张照片验证 → 模型化多帧高采样重建 →
  方向性质证、局部帧证据归因、可信度/可验证区域、导出与冲突回退。
  详见 [`PHASE_SR.md`](./PHASE_SR.md)，三组可复现照片与 29 项自动断言见
  [`public/phase-sets/VERIFICATION.md`](./public/phase-sets/VERIFICATION.md)。
- **焦点合成台**：原有的多焦平面堆栈合成、区域取样、像素来源与 PNG 导出。

## 本地启动

使用 Node.js 22。

```sh
npm ci
npm run dev
```

打开终端提示的地址（默认 http://localhost:5173），默认进入「错相超分台」；
顶部可切换到「焦点合成台」。

## 重新生成错相照片与校验产物

`public/phase-sets/` 已随仓库提供生成好的三组照片、manifest、重建产物与报告。
如需用确定性种子重新生成并跑全部断言：

```sh
npm run phase:build
```

该命令用 esbuild 打包 `scripts/phase-build.ts` 后由 Node 执行，
与浏览器 Worker 共用 `src/features/phaseSR/lib` 同一套核心代码。

## 类型检查与生产构建

```sh
npm run typecheck
npm run build
npm run preview     # 预览 dist（默认 http://localhost:4173）
```

## Docker

```sh
docker compose up --build
```

打开 http://localhost:8053。可用 `FOCUS_STACK_PORT` 指定其他端口。
`public/phase-sets/` 会随 `vite build` 进入 `dist/phase-sets`，由 nginx 一并托管。
