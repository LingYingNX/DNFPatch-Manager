<!-- Managed by agent: keep sections and order; edit content, not structure. Last updated: 2026-12-23 -->

# AGENTS.md — src

## Overview

Electron 主进程、预加载桥、渲染进程 React UI 与共享类型。补丁库支持 `.npk`（图像/音效）与 `.bk2`（视频）两类。生产代码不得反向依赖 `tests/`。

## Key Files

| 路径 | 职责 |
|------|------|
| `src/main/` | Electron 窗口、生命周期、`ipc/` 处理器、资源协议 |
| `src/main/desktop-runtime.ts` | 当前补丁库的 module graph（扫描、分组、安装、预览、设置 binding） |
| `src/main/library/library-read-model.ts` | 分类/组详情的读取编排：状态读取、live member、安装/预览装饰与 BK2 预览调度 |
| `src/main/desktop-session.ts` | 当前库的启动、切换、handler 重注册与 runtime dispose |
| `src/main/ipc/directory-settings-ipc.ts` | `AppSettingsBinding` 与游戏目录/补丁资源库目录/补丁制作工具 exe 路径的 validate、in-use guard、persist |
| `src/main/ipc/bootstrap-ipc.ts` | 启动状态批量读取（`app:get-bootstrap`，契约在 `src/shared/bootstrap-contracts.ts`）；只读恢复模式必须放行 |
| `src/main/ipc/patch-tool-launcher.ts` | 右键「打开方式」启动外部补丁制作工具的唯一入口（detached 子进程，补丁路径作为独立参数） |
| `src/main/ipc/patch-drag-ipc.ts` | 卡片拖出到桌面/QQ 等外部程序：校验库内补丁后调用 `webContents.startDrag`（icon 必须非空） |
| `src/core/library/category-export.ts` | 分类右键「导出」：递归复制分类下 `.npk`/`.bk2` 到目标同名文件夹，保留原文件 |
| `src/main/ipc/category-export-ipc.ts` | 分类导出 IPC：目录选择框 + `exportCategoryPatches` |
| `src/main/library-schemes.ts` | 自定义 scheme（`dnf-asset:` / `dnf-library:` / `dnf-wallpaper:`）与特权声明，须与 `renderer/index.html` 的 CSP 同源 |
| `src/main/wallpaper-engine-protocol.ts` | `dnf-wallpaper:` 协议：只服务已扫描 Wallpaper Engine 项目目录内的预览图、视频与网页壁纸资源；扫描根来自设置里手动指定的 `wallpaperEngineDirectory`（不自动探测 Steam） |
| `src/main/preview-thumbnails.ts` | 大图 512px PNG 缩略图磁盘缓存、in-flight 去重与启动后 1.2s 空闲预热；图像解码/缩放/编码交给注入的异步生成器 |
| `src/main/thumbnail-renderer.ts` | 隐藏 `BrowserWindow` + Canvas 缩略图生成器：通过 `executeJavaScript` 在独立渲染进程生成 PNG，主进程只排队与收 base64，不阻塞事件循环 |
| `src/renderer/thumbnail-worker.html` | 缩略图隐藏窗口的空白页面，CSP 只允许 `file:`/`data:`/`blob:` 图片 |
| `src/main/library/video-preview-generator.ts` | BK2 预览生成：探测本机外部转换器，产出同名 JPG 封面与 MP4 |
| `src/preload/` | `contextBridge` 暴露给渲染进程的 `DnfApi` |
| `src/renderer/` | React 界面（`components/`、`styles/`、`workspace/`） |
| `src/renderer/workspace/useDirectorySettings.ts` | 游戏目录与补丁资源库目录的统一 save/select/busy/notice 状态 |
| `src/renderer/workspace/useLoadedComponent.ts` | 动态组件挂载后预热加载（`useLoadedComponent`），避免 React.lazy 首次打开的 Suspense 等待 |
| `src/renderer/workspace/virtual-window.ts` | 大列表虚拟化窗口计算（默认超过 24 行才启用，小列表保持全量 DOM） |
| `src/core/` | 按业务域拆分的逻辑，不得依赖 renderer 组件 |
| `src/core/application/category-relocation-service.ts` | 分类改名/移动时统一迁移目录、安装记录、组、预览、预设、排序与样式 |
| `src/core/groups/live-group-members.ts` | 组 live member 的唯一判定，安装源、扫描和开关装饰共用 |
| `src/core/concurrency/bounded-map.ts` | 有界并发 `mapWithConcurrency`：结果保序，全部任务结束后按输入顺序抛出首个错误 |
| `src/core/filesystem/hash-file.ts` | 流式 SHA-256：≥32MB 文件进入最多 4 个可复用 worker，失败回退主线程 |
| `src/main/library/scan-cache.ts` | 扫描结果短时缓存；目录变化按分类路径粒度失效，根/组/未知路径保守清空 |
| `src/main/library/scan-index.ts` | 根/分类级持久化扫描索引：目录子树指纹校验（目录 mtime、条目名、普通文件 mtime 与大小），`createScanIndexProvider` 按分类懒创建，分类少于 64 项不落盘，启动/切库时 `pruneStaleScanIndexes` 回收已失效分类索引 |
| `src/core/paths/relative-path.ts` | 主进程侧相对路径工具（父路径、`.npk` 判断、`win32.normalize` 身份） |
| `src/shared/path-key.ts` | 主/渲染进程共用的纯字符串路径键（`pathKey`、`isPathWithin`） |
| `src/shared/relative-path-guard.ts` | 拒绝绝对路径与 `..` 穿越的校验器，供各契约 schema 组合 |
| `src/shared/` | 主进程/渲染进程共享契约与 schema |

## Setup & environment

- Node >= 24，包管理器 pnpm 11.5.2。
- 路径含中文与空格，脚本与文档中始终使用 `-LiteralPath`。

## Build & tests

```powershell
pnpm typecheck
pnpm lint
pnpm vitest run tests/renderer/<name>.test.tsx
pnpm build
```

## Code style & conventions

- TypeScript strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`；不要用 `any` 或非空断言。
- Biome 是唯一格式化/检查入口，禁止手工调整格式对抗它。
- React 组件使用函数组件与 `React.JSX.Element` 返回类型；只读 props 用 `readonly`。
- 渲染进程不得直接 `import` Electron；所有原生能力走 preload 暴露的 API。
- 复用 `src/shared/` 已有契约与 `src/core/` 已有服务，不新增重复抽象。
- 视觉值一律走设计变量：颜色、圆角、字号、字重、控件尺寸先查 `src/renderer/styles/tokens.css`，有对应 `--token` 就用 `var(--token)`，不写硬编码字面量；token 不够时先补 token 再消费，不要绕开它（2026-10 的 UI 收敛已把全库硬编码清掉，别再引入）。选中态统一线框语言（`--color-focus` 等），不用填充高亮。
- 新增行为必须补对应测试，不弱化或删除既有断言。

## Security & safety

- IPC 请求必须先过 schema 校验，再触达文件系统。
- 破坏性文件操作必须在解析后的绝对路径内，且遵守事务/回收站约束。
- 对外部可见的文件写入（导入、安装、迁移、预览产物）必须走 `core/filesystem/copy-file-atomic.ts` 的 `copyFileAtomic`：先写同目录 staging 再 `rename`，避免崩溃时把截断文件暴露成正式补丁或游戏文件。
- 路径身份判断不要用 `realpath` 结果与原始文本直接比较：Windows 8.3 短路径（`RUNNER~1`）和 junction 父目录都会让 `realpath` 返回不同文本，正常目录会被误判成被替换。判断目录是否被替换用 `lstat(...).isSymbolicLink()`；确需规范化时两边都规范化（见 ERR-20261215-001）。
- 不在渲染进程暴露文件系统路径或凭据。

## PR/commit checklist

- [ ] `pnpm typecheck` 通过
- [ ] `pnpm exec biome check <改动文件>` 通过
- [ ] 相关测试通过，并附命令输出
- [ ] 未改动与任务无关的模块

## Patterns to Follow

> 优先参考仓库内真实实现，不要照搬通用模板。

## When stuck

- 先读 `docs/ARCHITECTURE.md` 与 `docs/FUNCTION_MODULES.md`。
- 再读同域至少 2 个相似模块，对齐后再动手。

## House Rules (project-specific)

- 改 `src/shared/contracts.ts` 的 `APP_VERSION` 时，必须同步 `package.json` 版本与 Git 标签。
- 库根切换统一经 `DesktopSession`/`DesktopRuntime`；`registerIpc` 只注册 handler，不在 handler registry 里构建 service graph。
- 移动、回收和分类删除不得各自判断 `GAME_DIRECTORY_REQUIRED`；统一经 `LibraryLifecycleService`，安装不可用时由 module 内部降级。
- 外观相关 CSS 变量由 `src/renderer/workspace/useAppearance.ts` 统一写入，不要在组件里另起变量名。
- 补丁右键「打开方式」的三项工具（EX / ES / 黑猫）路径存在 `settings.json` 的 `patchTools`，未配置时菜单项必须保持禁用；启动外部工具只走 `src/main/ipc/patch-tool-launcher.ts`，不要在 handler 里直接 `spawn`（`tests/integration/patch-tools-ipc.test.ts` 依赖该模块可替换）。
- 分类排序：`scanCategory` / `scanCategoryTree` 的 `savedOrders` 是显示顺序的唯一输入。改名、新建或固化同级顺序前必须传入 `categoryOrder.getAll()` 的结果；未记录的分类会回落到 `byName`，不能只改顺序记录而不迁移或固化。回归测试要覆盖“从未排序过”和“陈旧且不完整记录”两类场景（见 ERR-20260920-004 / ERR-20260920-005）。
- 分类改名/移动必须调用 `core/application/category-relocation-service.ts`，同时迁移安装记录、组、预览、预设、排序与样式；不要只重命名目录。
- 补丁卡片拖出（带 `.npk`/`.bk2`）统一走 `webContents.startDrag`（`src/main/ipc/patch-drag-ipc.ts`）：`icon` 为空时 Electron 会静默不启动拖拽；原生拖拽回窗口的 drop 事件晚于 `startDrag` 返回，`item-drag.ts` 的拖拽会话必须延迟清理，drop 处理器用 `readWorkspaceItemDrag` 读取项目、`workspaceItemDropEffect` 设置 `copy`，不要各自 `getData`。纯组卡片没有实体文件，仍走 HTML5 自定义 MIME。
- 分类右键「导出」是复制语义，必须走 `core/library/category-export.ts` 并保持只复制补丁文件；导出位置在补丁库或源文件夹内部时拒绝。
- 启动状态读取：渲染层首屏目录/工具/外观/分类样式/预设/回收站/恢复/窗口状态走 `app:get-bootstrap` 一次批量 IPC；preload 只在字段首次调用时消费批量结果，后续刷新必须回落原通道。新增只读通道必须同时加入 `src/main/ipc/recovery-mode.ts` 的 `READ_CHANNELS`，否则只读恢复模式会把它当写操作屏蔽。
- 低频块（设置/外观/分类/操作/预设对话框、回收站与预设工作区、右键菜单）由 `useLoadedComponent` 在挂载后预热动态导入（`src/renderer/workspace/useLoadedComponent.ts`）；不要改回同步导入或 `React.lazy`（首开会多约 300ms Suspense 等待）；相关测试必须 `await screen.findByRole(...)`，加载占位的 aria-label 不得复用最终视图的 aria-label。
- 大列表（>24 行）由 `virtual-window.ts` 只渲染可见窗口；改 `ItemWorkspace` 时保留小列表全量 DOM 与滚动占位。
- 扫描索引只缓存目录树指纹（目录 mtime + 条目名称 + 普通文件 mtime 与大小）匹配的快照，关闭期间的原地内容修改也会失效；代价是每次校验需 stat 子树内每个文件（有界并发 16）。扫描缓存/索引键必须包含 `savedOrdersKey` 与 `groupsKey`；运行时文件变化由 `scan-cache` 的 watcher 按分类路径失效。
- 批量安装/导入/重定位校验/禁用/回收删除统一用 `mapWithConcurrency` 做有界并发（上限 4），错误按输入顺序返回，部分失败先清理已写目标再抛出，不要改成无界 `Promise.all` 直接写盘。
- 主窗口仍等 `ready-to-show` 显示；`index.html` 用内联 `#151d2b` 画布背景配合入口脚本 `async` 让深色首帧先绘制，避免窗口出现时闪白并提前感知启动；内联背景必须与 `tokens.css` 默认 `--color-canvas` 一致，入口挂载必须兼容 DOM 未就绪（`src/renderer/main.tsx` 等 `DOMContentLoaded` 兜底）；改动显示时机或首帧背景必须做真实截图验收。
- 缩略图解码/缩放/PNG 编码不得在主进程同步调用 `nativeImage.createFromPath`/`resize`/`toPNG`；`utilityProcess` 在 Electron 43 只有 `net`/`systemPreferences` 没有 `nativeImage`，`nativeImage.createThumbnailFromPath` 实测仍阻塞主线程（冷 8.7MB 约 354ms），统一走 `thumbnail-renderer.ts` 的隐藏渲染窗口 Canvas 生成并提供异步生成器注入。

## 视频补丁（BK2）

`.bk2` 与 `.npk` 在库里同权，但**安装路由不同**：BK2 只能装到 `video`，NPK 按 `NpkPatchKind`（`image` / `sound` / `video`）分流到 `ImagePacks2` / `SoundPacks`。判定入口统一走 `classifyPatch`（`core/install/npk-type.ts`）。

- **拖入端与扫描端必须共用同一判定**：`isLibraryPatchPath` 是拖拽、导入、扫描、移动、分组、删除、重命名、回收、预设与安装源校验的唯一扩展名口径。任一环节另写 NPK-only 判断，就会出现“拖不进也扫不出”或“扫得出拖不进”的不对称（ERR-20261009-001）。
- **预览只在拖入路径生成是错的**：手动复制进库的 BK2 也要在扫描时补齐封面/MP4，每个补丁每进程只尝试一次，生成完成后再通知渲染进程刷新（ERR-20261009-005）。
- **转换器是外部工具，且是命令分发器**：`radvideo64.exe` / `Bink2ForUnreal.exe` 必须写成 `<exe> BinkConv <输入> <输出> [/开关]`，漏掉 `BinkConv` 会立刻静默 `exit=1` 且无产物（ERR-20261009-002）。转换与抽帧都要等产物稳定后显式结束进程树，`radvideo64.exe` 转换完仍驻留（ERR-20261009-003）。
- **中文路径必须先搬进 ASCII 工作目录**：`bink2nvenc.exe` 只能打开纯 ASCII 路径，中文路径直接 `BinkOpen failed: Error opening file.`。见 `resolveWorkspaceRoot`。
- **`--start N --count M` 组合不可靠**：不同 N 会产出 byte 相同的结果；封面抽帧一律走 `radvideo64.exe` 的单帧 JPG，不用它抽帧。JPG 导出器对 `/Z2000` 这类开关会静默放弃产物（ERR-20261010-001）。
- **视频能否播放取决于 CSP**：`<video>` 走 `media-src`，`src/renderer/index.html` 的 CSP 未列出 `dnf-library:` 时元素渲染出来但永远拿不到帧（表现为悬停一个黑框，ERR-20261009-004）。改动 scheme 或 CSP 需同步 `tests/unit/media-scheme-contracts.test.ts`。
- **同名 MP4 预览随补丁一起走**：回收、清空、单条删除、重命名、移动时都要连带处理同名 MP4，否则会留下孤儿预览。
- **转换器不入库但随包分发**（`tools/bink2nvenc/` 在 `.gitignore`，二进制不提交）：打包经 `package.json` 的 `build.extraResources` 进 `<安装目录>\resources\tools\bink2nvenc`，`desktop-runtime.ts` 把 `process.resourcesPath` 与库根父目录一起作为搜索根传入，`resolveVideoPreviewTools`（`video-preview-generator.ts`）按 环境变量 → 应用目录 → PATH 顺序探测；探测不到就静默跳过，不影响导入。编码器选择不要硬编码：启动时用捆绑 ffmpeg `-encoders` 实测选 H.264 档（libx264 优先、h264_nvenc 兜底），测试走纯函数 `parseEncoderProfile`。
- **转换器探测不得扫描桌面/下载目录**：这些目录用户可写，自动执行同名 exe 等于提供代码执行入口；只允许环境变量、应用目录和 PATH。
- **BK2 头字段按规范读**：帧数 `u32@8`，帧率分母在 `u32@32`，最终 fps 是 `u32@28 / u32@32`；不要按 u8 或单个 u32 解读。

## 禁止重复造路径/状态辅助（简化前必读）

路径与状态读取的辅助函数已在 2026-09 收敛为共享实现，**新增或改写这些逻辑前必须先 import 现有函数，不得再写本地副本或内联等价表达式**。

必须复用的函数（写代码前先查这里）：

| 需求 | 唯一实现 | 注意 |
|------|----------|------|
| 路径比较键（大小写不敏感） | `shared/path-key.ts` 的 `pathKey` | 只换分隔符，**不**折叠 `..`/`.`/重复分隔符 |
| 判断子路径 | 同上 `isPathWithin` / `isPathWithinKey` | 不要手写 `startsWith(parent + "\\")` |
| 拒绝绝对路径与 `..` 穿越 | `shared/relative-path-guard.ts` 的 `isSafeRelativePath` | 契约 schema 组合用，勿各自内联正则 |
| 扩展名判断 `.npk` | `core/paths/relative-path.ts` 的 `isNpkPath` | 仅用于“必须是 NPK”的严格场景；**补丁库内含 `.bk2`，一律改用下一行** |
| 补丁库扩展名（`.npk` / `.bk2`） | `shared/library-patch-extensions.ts` 的 `isLibraryPatchPath` / `isVideoPatchPath` / `libraryPatchExtension` / `libraryPatchBaseName` | 库导入、扫描、移动、分组、删除、重命名与安装源校验统一复用；不得另写 basename 或扩展名辅助 |
| 父级相对路径 | 同上 `parentRelativePath` | 顶层项归一化为 `""` |
| 去掉 `./` 前缀 | 同上 `normalizeRelativePath` | 不转小写，调用方自行决定 |
| 已存在路径的身份比较 | 同上 `normalizedPathKey`（`win32.normalize` 后转小写） | 会折叠 `..`/`.`，与 `pathKey` **语义不同，不可互换** |
| 捕获 ENOENT | `core/filesystem/path-exists.ts` 的 `isNotFoundError` | 勿写 `error.code === "ENOENT"` 内联判断 |
| 判断路径是否存在 | 同上 `pathExists` | 勿写本地 `exists()`（`legacy-group-migration.ts` 曾有此副本，因改换函数名而逃过检查脚本） |
| 状态读取回退默认值 | `core/state/atomic-json-store.ts` 的 `readOrFallback` | 勿重写 `STATE_MISSING` 分支 |
| 回收站相对路径越界校验 | `core/recycle/recycle-items.ts` 的 `resolveRecyclePath` | 回收站根与库根不同，**不要**改用 `resolveLibraryPath` |
| 判断是否为工作区项目拖拽 | `renderer/workspace/item-drag.ts` 的 `isWorkspaceItemsDrag` | 勿写本地副本（曾在 `ItemWorkspace`/`CategoryTree` 各有一份） |
| 组成员是否为 live member | `core/groups/live-group-members.ts` 的 `listLiveGroupMembers` | 安装源、分类扫描、组扫描和开关装饰统一复用；缺失、目录、扩展名不符都跳过 |
| 有界并发映射 | `core/concurrency/bounded-map.ts` 的 `mapWithConcurrency` | 结果顺序与输入一致；全部任务结束后按输入顺序抛出首个错误 |

约束：

- **`pathKey` 与 `normalizedPathKey` 不可互换**：前者是纯字符串键（保留 `a//b`、`./a`、`a/../b` 原样），后者走 `win32.normalize` 会折叠。混用会静默改变去重与匹配行为；已有单测锁定该差异（`tests/unit/relative-path.test.ts`）。
- 允许保留的例外：`src/core/library/group-marker.ts` 与 `src/core/groups/group-service.ts` 的 ENOENT 判断用更窄的 `error instanceof Error` 形式，比 `isNotFoundError` 限制更严，合并会放宽输入范围，故有意保留。同理 `AppearanceDialog` 的 `hexToHsv`/`hsvToHex` 与 `CategorySidebar` 的 `hexToHue`/`hueToHex` 存在 ±1 度取整差异，**不得合并**。
- 新增共享辅助前先在本文件与 `src/shared/`、`src/core/paths/` 搜索；确认不存在才新增，并在本表登记。
- **检查脚本按函数名匹配，改名副本是已知盲区**：`scripts/check-path-helpers.mjs` 只拦截"同名 function 重复声明"与固定的内联表达式。把 `pathExists` 抄成 `exists`、把 `isWorkspaceItemsDrag` 抄成 `isLibraryItemsDrag` 都能通过 CI。因此重构时不要只依赖 `pnpm verify:no-dup-helpers` 的绿灯，要按本表逐个语义核对。
- 修改上表任一函数时，同步跑 `pnpm vitest run tests/unit/path-key.test.ts tests/unit/relative-path.test.ts tests/unit/relative-path-guard.test.ts`。
