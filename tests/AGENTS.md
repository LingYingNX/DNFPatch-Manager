<!-- Managed by agent: keep sections and order; edit content, not structure. Last updated: 2026-12-23 -->

# AGENTS.md — tests

## Overview

测试按层拆分：`unit/` 与 `renderer/` 走默认 jsdom 配置、`integration/` 走 node 配置与真实 core 服务、`e2e/` 用 Playwright。

## Key Files

| 路径 | 用途 |
|------|------|
| `tests/unit/` | 纯函数与契约（默认 jsdom 环境） |
| `tests/integration/` | core 服务与 IPC 契约集成（node） |
| `tests/renderer/` | React 组件与工作区行为（jsdom） |
| `tests/e2e/` | 构建后 Electron 应用端到端（Playwright） |
| `tests/renderer/fake-api.ts` | 渲染层测试用的假 `DnfApi`，改契约需同步 |

## Setup & environment

- `vitest.config.ts` 默认 jsdom；`vitest.integration.config.ts` 为 node 并只收集 `tests/integration/`。
- `clearMocks` 与 `restoreMocks` 已开启；测试间不得共享可变状态。
- 涉及中文路径/文件的用例必须用真实路径写法，不要硬编码盘符假设。
- Windows PowerShell 的 `PATH` 可能没有 `bash`；`tests/unit/verify-harness-drift.test.ts` 的 `spawnSync("bash", ...)` 会返回 `ENOENT`，表现为 `stdout` 为 `undefined`。先临时加入 `C:\Program Files\Git\bin` 或用 Git Bash 运行，不要改断言掩盖环境问题（ERR-20260924-001）。

## Running tests

```powershell
pnpm test
pnpm test:unit
pnpm test:integration
pnpm vitest run tests/renderer/<name>.test.tsx
pnpm test:e2e
```

## Test organization

- 文件名与被测对象对应：`<feature>.test.ts` / `<component>.test.tsx`。
- 断言用户可见行为，不锁内部实现细节。
- 外部依赖（网络、文件系统、时间）必须 mock 或隔离。
- 回归测试要能在这个 bug 上变红，修复后变绿。

## Code style & conventions

- 测试名描述期望行为，不写 `should work`。
- 优先 `screen.getByRole` 等语义查询，少用 test id。
- 时间相关行为用 fake timers，并确保恢复真实计时器。

## Security & safety

- 不在 fixture 中写真实凭据、令牌或用户数据。
- 不写入用户真实补丁库路径；测试使用临时目录。

## PR/commit checklist

- [ ] 目标测试通过并附输出
- [ ] 新行为有对应断言
- [ ] 无遗留 `[DEBUG-*]` 调试代码

## Patterns to Follow

> 参考 `tests/renderer/appearance-settings.test.tsx` 与 `tests/integration/category-style.test.ts` 的现有写法。

## When stuck

- 先确认 config 选对了环境（jsdom 还是 node）。
- 再确认是否漏了 `fake-api.ts` 的契约同步。

## House Rules (project-specific)

- 修改 `DnfApi` 契约后，必须同步 `tests/renderer/fake-api.ts`。
- 不要用 `pnpm lint` 的全量结果掩盖单文件问题；针对性跑 `biome check <文件>`。
- **CSS 计算样式断言只能放 `tests/e2e/`**：jsdom 不做样式计算，`getComputedStyle` 的 `box-shadow`/`border-color` 在 renderer 测试里恒为空值，写在那里等于恒真断言。渲染层测交互与 DOM 结构，视觉终值（线框、光晕、过渡后颜色）用 Playwright + Electron 在 e2e 断言。
- e2e 断言带 `transition` 的属性时必须 `expect.poll` 到终值，直接 `evaluate` 会采到过渡中间值（如 alpha 0.824）造成假红。
- e2e 启动 Electron 一律带独立 `--user-data-dir=`（等号形式），否则用户开着应用时单实例锁会挤掉测试实例（见 `.learnings/ERRORS.md` ERR-20260917-002）。
- **BK2 预览生成测试必须注入转换器桩**，不要在测试机真实调用 `bink2nvenc.exe` / `radvideo64.exe` / `ffmpeg.exe`：外部工具是否存在因机而异，真实调用会让测试在无工具的机器上恒红。用 `resolveVideoPreviewTools` 的依赖注入替代，断言文件命名与降级路径（ERR-20261009-003 / ERR-20261010-001）。
- **Windows 路径测试要能在 8.3 短路径下复现**：GitHub runner 的 `TEMP` 是 `RUNNER~1` 这类短路径，`realpath` 会展开成长路径。只在本机长路径 TEMP 跑绿会漏掉路径身份误判；把 `TEMP`/`TMP` 指向 `cmd /c for %I in ("<dir>") do @echo %~sI` 得到的短路径再跑一遍（ERR-20261215-001）。
- **协议层测试覆盖 URL 解析、文件读取/stat 与 byte-range**：`dnf-library:` 的 MP4 响应依赖 byte-range，`tests/integration/library-preview-protocol.test.ts` 覆盖合法/非法 URL、预览读取、媒体 stat 以及可满足/不可满足的 range；改 `src/main/managed-asset-protocol.ts` 时先看这里。
- `tests/unit/media-scheme-contracts.test.ts` 是 scheme 与 CSP 一致性的守卫：改 `src/main/library-schemes.ts` 或 `src/renderer/index.html` 的 CSP 必须同步它，否则悬停播放静默失效（ERR-20261009-004）。
- **e2e 的游戏根目录 fixture 必须建齐 `ImagePacks2` / `SoundPacks` / `video` 三个子目录**：`src/main/ipc/directory-settings-ipc.ts` 的 `assertGameRootHasSubdirectories` 要求三者齐全，缺任何一个 `selectGameDirectory` 都返回 `{ ok: false }`，测试只会看到 poll 超时而不报缺哪个子目录。补丁按种类写进对应子目录（`src/core/install/enable-install-items.ts` 的 `resolveTargetDir`），所以期望路径也要带上子目录。
- **点 `Dialog` 背景关弹窗时 `click` 的落点不能是面板中心**：`.dialog-backdrop-dismiss` 铺满窗口，中间被面板盖住，Playwright 会报「面板子树拦截指针事件」并等满 30s 超时；用靠边的 `position` 落点（如 `{ x: 20, y: 450 }`）。
- **空分类不渲染计数徽标**：`src/renderer/components/CategoryTree.tsx` 在 `patchCount === 0` 时返回 null（25186d4 `style: 优化侧栏滚动条和空分类计数`），侧栏行的可见文本就是分类名，断言写 `["Alpha", "Middle", "Zeta"]` 而不是 `["Alpha0", …]`；只有非空分类才有 `.category-count`，要断言计数就定位 `.category-count` 本身。
- **低频界面是动态导入块**：设置/外观/分类/操作/预设对话框、回收站与预设工作区、右键菜单都在挂载后异步加载；打开后必须 `await screen.findByRole("dialog" / "menu" / "main", ...)`，不能立即 `getByRole`；回收站/预设工作区的加载占位 aria-label 是「正在加载回收站」「正在加载预设工作区」，测试应等待最终 aria-label 或内容；设置/外观相关文件：`game-directory.test.tsx`、`appearance-settings.test.tsx`、`patch-tools.test.tsx`、`patch-library-directory.test.tsx`、`wallpaper-engine-directory.test.tsx`。
- 性能回归固定单测：`tests/unit/bounded-map.test.ts`（有界并发保序与首个错误）、`tests/unit/scan-cache-scope.test.ts`（分类级缓存失效）、`tests/integration/scan-index.test.ts`（根/分类索引持久化与指纹失效）、`tests/unit/virtual-window.test.ts`（虚拟化窗口）、`tests/e2e/preview-thumbnails.e2e.ts`（大图缩略图在隐藏渲染窗口 Canvas 生成并缓存）。
