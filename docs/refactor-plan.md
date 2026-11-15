# 重构计划

## 1. 项目快照

- 生成日期：2026-11-15
- 范围：`siyuan-assets-manager`（思源笔记资源管家插件）v1.2.3 全代码库
- 背景：上一轮重构（2026-11-08，RF-001~008 + 遗留 1-3）已全部完成并提交（21d41cf、16e221c、82af151）。本轮基于当前代码做全新分析，三路并行审查：utils 大模块深审、组件层重复审查、测试覆盖缺口审计。
- 目标：在不改变用户可见行为（除明确标注的缺陷修复）的前提下——① 修复引用匹配口径缺陷（前缀误伤、外链 URL 误清理）；② 消除 cleanup-workflow / image-editor / deduplicate 三处大型重复；③ 补齐 api/file-system/storage 等零覆盖核心链路测试；④ 清理约 300 行死代码；⑤ 补强模块边界规则；⑥ 刷新架构文档。
- 文档刷新目标：`docs/project-structure.md`、`README.md`
- 当前基线验证：`pnpm test` → **55 套件 / 526 测试全部通过**（2026-11-15）。
- 仓库现状：工作区干净，全部改动已提交。

## 2. 架构与模块分析

### 2.1 发现汇总（三路审查）

| 类别 | 关键发现 | 证据位置 |
| --- | --- | --- |
| **真 bug** | `removeAssetFromMarkdownSingle` 的 pathRegex 无终止符守卫：删除 `pic.png` 会连带损坏同文档 `pic.png.bak`、`pic.png_thumb.jpg` 引用（replace 侧已修复，remove 侧漏改）；已实证 `![bak](assets/pic.png.bak)` → `![bak](.bak)` | `asset-markdown.ts:387`（对照 buildAssetPathRegex:280-282） |
| **真 bug** | 外链 URL 误清理链：AV 检测 `text.includes('assets/foo.png')` 命中外链 `https://cdn.example.com/assets/foo.png` → removeAssetFromMarkdown 将其改坏为 `https://cdn.example.com/`；引用计数口径（extractMarkdownLinkAssets 协议拒绝）从未计入外链，即"没算引用却被改写且无快照回退"。上一轮遗留事项 9.4 的正式闭环 | `attribute-view.ts:388-389,413,421-427,432`、`asset-markdown.ts:387`、`asset-markdown.ts:230-231`（fallback 绕过协议拒绝，提取完整 URL 为"垃圾名"污染引用明细） |
| 谓词重复 | `hasAssetIn`（`includes(assets/name) || encoded` 变体）在 siyuan-block 手写 **10 处**（3 处闭包 + 5 处内联），且是外链误清理链的检测起点 | `siyuan-block.ts:107,132,144,154,281,317,352,459,469` |
| 大型重复 | cleanup-workflow 三执行函数：引用块快照采集循环 ×2 逐字重复（29 行）、删除前三联快照 + 删除序列 ×2（16 行）、删除记录构造 ×2（15 行）、recordDeletionBatch 包装 ×2（13 行）、底图删除循环 ×2（25 行）、`isTrashSupported() ? 'os-trash' : 'permanent'` ×4；合计可减 **120-150 行** | `cleanup-workflow.ts:333-361/468-497、365-381/501-516、399-413/525-539、571-585/743-756、546-570/717-741、289/391/573/744` |
| 大型重复 | image-editor 三段异步函数 Promise 包装骨架**逐字三连**（resolved 旗标 + setTimeout 保底 + img.onload/onerror + cleanup，共约 150 行）；两个行为核心纯函数埋在异步体里不可单测（`< 0.02`、`< 10` 魔法数） | `image-editor.ts:103-155、340-440、603-690`；纯函数候选：`computeTrimTargetSize`（380-396）、`computeThumbnailSize`（642-652）、`extractDataUrlMime`（142/424 重复 ×2） |
| 大型重复 | `scanDuplicates` 单函数 346 行：exact/similar 分组装配同构 ×2、进度节流 ×2、并查集聚类不可单测、O(n²) 相似度双重计算（union 判定与组内平均对同一对 dHash 各算一遍） | `deduplicate.ts:256-601`（装配 397-421/550-586、聚类 515-546、重复计算 529-536/569-574） |
| 超长函数 | `replaceAssetInBlocks` 141 行 7 件事（重查→kramdown 兜底→快照→正文替换→IAL 替换→re-edit 元数据→AV 同步→flush）；**replace 侧 kramdown 兜底分支零测试**（remove 侧有）；flushTransaction try/catch ×4（末处裸 catch） | `siyuan-block.ts:87-227、364-373、222-431` |
| 零覆盖 | `api.ts` 整文件 mock-only：request 契约（code!==0→null）、getChildBlocks null/空数组区分（rollback-anchor 降级链的输入契约）、sqlGuarded/readDirGuarded 实际接线、putFile FormData 组装 | `api.ts:11-17、146-153、48-56、70-84` |
| 零覆盖 | `file-system.ts` 删除链路真实实现从未运行：deleteAsset trash/permanent 两路径处处被 mock、renameAssetFile 级联零覆盖；`copyAssetToOriginals` 全仓库零引用（死导出） | `file-system.ts:65-70、87-103、144-156` |
| 零覆盖 | `storage/index.ts` detectStorageAdapter 整函数零执行（生产入口 defaultStorage 的适配器选择无测试）；三个 deleteToTrash 门面方法"适配器不支持→普通 delete"回退分支零覆盖；readAssetMetadata JSON.parse 失败→null 零覆盖 | `storage/index.ts:71-98、154-200、227-234` |
| 零覆盖 | image-editor 三个导出函数零覆盖：prepareCanvasExport（含裁剪回退链）、trimAndScaleDataUrl（3s 超时/全透明回退）、adjustDataUrlResolution（2s 超时回退） | `image-editor.ts:517-575、332-441、94-156` |
| 死代码 | DeletionHistoryDialog：`getBatchAffectedDocIds` 零引用（15 行）、未用导入 ×2、**约 225 行不可达卡片重复 CSS**（scoped 下无宿主，与 DeletionHistoryCard.vue 逐行重复）；AssetsManager：未用导入 ×2、无消费 re-export ×1；ImageEditorDialog：`isEditorReady` 只写不读 ×4 | `DeletionHistoryDialog.vue:590-604、235/238、828-1107`、`AssetsManager.vue:350/408/1099`、`ImageEditorDialog.vue:110/169/271/374` |
| 边界违规 | ImageEditorDialog 从 `'../index'`（应用根）导入常量，实际 `src/index.ts:19` 只是 re-export utils——全仓库唯一一处组件→index 导入；module-boundaries 测试未封该方向 | `ImageEditorDialog.vue:86` → `src/index.ts:19` → `@/utils/editor-tools` |
| 组件重复 | formatTime ×2 逐字符重复且是对 `formatAssetTime` 的重实现；getItemDocIds 同型 ×2 + 收集逻辑变体 ×2（共 4 份）；doc-jump i18n 选项对象三处手工组装 | `DeletionHistoryDialog.vue:443-452/609-617`、`DeletionHistoryCard.vue:218-227/265-273`、`AssetsManager.vue:1239-1287`、`DeduplicateDialog.vue:881-893` |
| 组件内抽取 | ImageEditorDialog `watch(visible)` 125 行（全项目最长单函数，该组件零测试）内含 re-edit 元数据解析编排（Sidecar 优先→块属性回退→自愈迁移）；拆卸块同文件重复 ×3；save() payload 构造 ×2 | `ImageEditorDialog.vue:161-286、269-285/288-303/392-403、455-497` |

### 2.2 测试覆盖态势

- 45 个 utils/storage 模块中 **40 个 direct**、5 个 indirect（catalog-resolve、dedup-normalize、plugin-settings、editor-tools、storage/types——均经门面 re-export 覆盖主链路）。
- 高风险零覆盖 TOP4：api.ts（全文件）、file-system 删除/重命名真实路径、storage detectStorageAdapter + deleteToTrash 门面回退、image-editor 三个导出函数。
- 已充分覆盖（无需补测）：rollback-anchor/engine 降级链、attribute-view 快照还原、catalog-snapshot 容错、asset-catalog-fetch 降级链、cleanup-workflow pre-deletion verify 中止。

### 2.3 边界规则现状（tests/module-boundaries.test.ts 仅 3 条规则）

- 现有：R1 utils 禁 import main；R2 asset-model 白名单；R3 catalog/block/attribute-view 禁 import siyuan-db。
- 缺口：components 层零约束（组件可自由 import `'../index'`，现状已有一处实际违规）；R3 文件列表硬编码。

## 3. 按优先级排序的重构待办

| ID | 优先级 | 模块/场景 | 涉及文件 | 重构目标 | 风险等级 | 重构前测试清单 | 文档影响 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| RF-001 | P0 | 引用匹配口径统一修复（真 bug ×2 + 谓词收敛 ×10→1，上轮遗留 9.4 正式闭环） | `src/utils/asset-markdown.ts`、`src/utils/siyuan-block.ts`、`src/utils/attribute-view.ts`、`tests/asset-markdown.test.ts`、`tests/siyuan-block.test.ts`、`tests/attribute-view.test.ts` | ① `removeAssetFromMarkdownSingle:387` 的 pathRegex 换 `buildAssetPathRegex`（修复 `.bak`/`_thumb` 前缀误伤）；② `extractMarkdownLinkAssets:230-231` fallback 加协议门槛（`://` 完整 URL 不提取为垃圾名）；③ `hasAssetIn` 收敛为单一谓词工厂（siyuan-block 10 处 → 1）并在判定中排除协议前导外链；④ `removeAssetFromAttributeViews`（attribute-view.ts:388-432）url/content/mAsset 检测与改写对齐引用计数口径：外链不再被误清理/误改写，本地引用清理行为不变；⑤ replaceAssetInMarkdown 外链前导不拦的同类问题一并核对修复。**语义锚点**：修复后"检测 ⊇ 引用计数口径，且不越过本地路径边界" | 高 | - [x] 红测试锁定现状缺陷：remove 前缀误伤（`.bak`、`_thumb`）、外链 md 链接被提取为垃圾名、AV url 列外链被误改写（14 例红）；<br>- [x] 现有 asset-markdown（remove/replace 全量）+ siyuan-block（快照/替换/删除）+ attribute-view（清理/快照/回退）测试全过（行为不变式：本地引用清理/替换/计数逐字节保持）；<br>- [x] 新增绿测试：外链 URL 三类位置（md 正文、AV url 列、mAsset）不被误改、不被误清理、不被误计数（17 例新增全绿）；<br>- [x] deduplicate.test.ts + missing-assets.test.ts + cleanup-workflow.test.ts（消费链）全过（全量 55 套件 / 543 测试） | `docs/project-structure.md`：口径约定小节更新 | done |
| RF-002 | P0 | cleanup-workflow.ts 三执行函数重复收敛 | `src/utils/cleanup-workflow.ts`、`tests/cleanup-workflow.test.ts` | 抽取公共助手：① `collectRefSnapshots(references)`（快照采集循环 ×2→1，带出 batch 版 `hasAnyRollbackableRefs` 标记）；② 单资产删除序列（三联快照 + canvas/missing 分支删除 + removeAssetFromBlocks）合并为共享实现（保留 canvas 三处跳过哨兵）；③ 删除记录构造 + recordDeletionBatch 包装收敛（差异仅 actionType/canRollback 参数化）；④ 底图删除循环 ×2→1；⑤ `getDeleteDestination()` 收敛 `isTrashSupported() ? 'os-trash' : 'permanent'` ×4。预计净减 120-150 行 | 中 | - [x] 现有 cleanup-workflow.test.ts（single/batch/unified 全分支）+ missing-assets.test.ts:309-349 全过（23 例）；<br>- [x] 抽取前后确认：快照语义（IAL/单元格快照先于删除采集）、canvas 跳过哨兵（空 Map/空对象）、actionType 差异逐项保持；unified 的孤儿资源循环保持"纯文件删除、无引用清理"的独立语义不并入共享序列；<br>- [x] `pnpm test` 全量 55 套件 / 543 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：模块职责描述更新 | done |
| RF-003 | P1 | image-editor.ts 异步样板收敛 + 位图管线补测 | `src/utils/image-editor.ts`、`tests/image-editor.test.ts` | ① 抽 `loadImageWithTimeout(src, timeoutMs)`（~30 行）收敛三连 Promise 包装骨架（超时时长参数化：2000/3000/1500ms，保留 once 语义与 objectURL revoke）；② 抽纯函数 `computeTrimTargetSize`（含 `< 0.02`、`< 10` 决策点）、`computeThumbnailSize`、`extractDataUrlMime`（×2→1）并补直测；③ 基于 ① 的新可测缝隙补 prepareCanvasExport / trimAndScaleDataUrl / adjustDataUrlResolution 三个导出函数的降级链测试（超时回退、ctx null、onerror、全透明回退、导出失败回退链） | 中 | - [x] 现有 image-editor.test.ts + tui-bridge.test.ts 全过（46 例）；<br>- [x] 新增：三个纯函数直测（裁剪决策矩阵 0.02/10 阈值、等比缩放短边 ≥1、mime 提取降级，7 例）；<br>- [x] 新增：三函数超时/失败回退链 + prepareCanvasExport 全链路降级（可控 Image 桩 + fake timers + jsdom ctx-null 降级，11 例）；<br>- [x] `pnpm test` 全量 55 套件 / 561 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：记录新助手函数 | done |
| RF-004 | P1 | 零覆盖核心链路补测（纯补测，不改 src） | `tests/api.test.ts`（新增）、`tests/file-system.test.ts`、`tests/storage.test.ts`、`tests/deduplicate.test.ts` | ① api.ts：request 契约（code!==0→null、data===undefined→{}、异常穿透）、getChildBlocks null/空数组区分、putFile FormData 组装（modTime 秒级）、sqlGuarded/readDirGuarded 真实接线（mock fetch 层）；② file-system：deleteAsset trash/permanent 两真实路径（mock storage 适配器）、renameAssetFile 级联（读失败→false、copy+deleteOld、异常→false）；③ storage：detectStorageAdapter 四分支（Electron require / dataDir / workspaceDir / http 兜底）、deleteToTrash 门面"适配器不支持→普通 delete"回退、readAssetMetadata 坏 JSON→null；④ dedup-normalize 经 re-export 补：canonicalName 缺失 throw、captureAttributeViewAssetCells 失败降级 warn | 中 | - [x] 新增测试全绿且断言的是真实实现（api.ts 经 vi.mock('siyuan') 注入可控 fetchSyncPost 首次真实运行，15 例；file-system 删除/重命名真实路径 7 例；storage 探测/门面回退/元数据容错 10 例；dedup-normalize 降级分支 3 例，共 36 例新增）；<br>- [x] `pnpm test` 全量 56 套件 / 597 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：测试索引更新 | done |
| RF-005 | P1 | 组件死代码清理（约 300 行纯删除） | `src/components/DeletionHistoryDialog.vue`、`src/components/DeletionHistoryCard.vue`（仅核对）、`src/components/AssetsManager.vue`、`src/components/ImageEditorDialog.vue` | ① DeletionHistoryDialog：删 `getBatchAffectedDocIds`（零引用）、未用导入 AlertTriangle/CheckCircle2、约 225 行不可达卡片重复 CSS（**硬约束**：保留测试正则钉住的 `.dialog-body{...min-height:0}` 与 `.history-card{...flex-shrink:0}` 两条规则、`.badge` 基类与 `.badge-status.is-missing-file`）；② AssetsManager：删未用导入 Sparkles/splitFileName、无消费 re-export AssetTargetedUpdateDetail；③ ImageEditorDialog：删只写不读的 isEditorReady（ref + 3 处赋值）；④ ImageEditorDialog.vue:86 `DEFAULT_IMAGE_EDITOR_TOOLS` 导入源 `'../index'` → `'../utils/editor-tools'`（边界修正） | 低 | - [x] deletion-history-dialog.test.ts:428-437 源码正则断言全过（两条 CSS 规则保留：.dialog-body/.history-card/.badge/.badge-status/.text-danger-emphasis 均在位）；<br>- [x] deletion-history-card.test.ts + deletion-history-dialog.test.ts（9 例）+ asset-manager 三件套 + asset-targeted-update 共 6 文件 42 例全过；<br>- [x] `pnpm test` 全量 56 套件 / 597 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：组件描述更新 | done |
| RF-006 | P1 | siyuan-block.ts replaceAssetInBlocks 拆分 + 兜底补测 | `src/utils/siyuan-block.ts`、`tests/siyuan-block.test.ts` | ① `replaceAssetInBlocks`（141 行 7 件事）拆为 `replaceSingleBlockRef`（重查→兜底→快照→正文+IAL 替换）+ `syncReEditMeta`（re-edit 元数据维护）+ 尾部 AV 同步/flush，主函数降至 ~40 行；② 补 replace 侧 kramdown 兜底分支测试（remove 侧已有、replace 侧零覆盖）；③ flushTransaction try/catch ×4 收敛为 `flushQuietly()`（末处裸 catch 显式化）；④ 396 行条件冗余核对（removeAssetFromBlockAttrs 空转问题，行为保持前提下消除重复查询）。**隐性契约保持**：146 行 `hasIalOld || (!hasMdOld && !currentMarkdown)` 强制属性清理条件、快照采集条件原样保留 | 中 | - [x] 现有 siyuan-block.test.ts + batch-verify 全过（28 例）；<br>- [x] 新增：replace 侧 kramdown 兜底 3 例（SQL 未命中→getBlockKramdown 采纳→替换 / 兜底也无引用→不更新 / 兜底抛错→告警不中断）；<br>- [x] `pnpm test` 全量 56 套件 / 600 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：模块职责描述更新 | done |
| RF-007 | P2 | deduplicate.ts scanDuplicates 分段拆解 | `src/utils/deduplicate.ts`、`tests/deduplicate.test.ts` | ① exact/similar 分组装配同构块收敛为 `buildDuplicateGroup(mode, items, similarity)`（指纹合并策略 460-467"绝不合并旧字段"契约注释随迁）；② 并查集聚类抽 `clusterBySimilarity(features, minSimilarity)` 纯函数 + 直测（当前只能穿透 scanDuplicates 间接测）；③ union 阶段记忆化相似度 Map，组内平均阶段查表复用（O(n²) 减半，同对同值）；④ 进度节流 `done % 5 === 0 || done === total` ×2→1。**三档中止语义逐档保持**（310-317 全空、389-391 空但保留指纹、510-512 保留 exactGroups 且 similarGroups 置空） | 中 | - [x] 现有 deduplicate.test.ts（指纹复用/中毒/中止/并发度归一化）+ dedup-batch-confirm.test.ts 全过（45 例）；<br>- [x] 新增：clusterBySimilarity 直测 4 例（阈值边界含 1.0、异类孤立、链式传递合并、缓存按 dHash 对去重）；<br>- [x] `pnpm test` 全量 56 套件 / 604 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：记录新纯函数 | done |
| RF-008 | P2 | 组件轻量重复收敛 | `src/components/DeletionHistoryDialog.vue`、`src/components/DeletionHistoryCard.vue`、`src/utils/deletion-logger.ts`、`tests/deletion-history-dialog.test.ts`、`tests/deletion-history-card.test.ts` | ① formatTime ×2（逐字符重复）删除改用 `formatAssetTime`（格式完全一致，删除时间戳恒正无行为差异）；formatSize 一行包装 ×2 同步收敛；② `getItemDocIds` 同型 ×2 + 收集变体 ×2 → 抽 `collectAffectedDocIds(blocks)` 移入 `utils/deletion-logger.ts`（IBlockRef 类型所在）+ 单测；③ F1：ImageEditorDialog `watch(visible)` 125 行拆解——re-edit 元数据解析编排（177-226）机械搬移为 `reedit-data.ts` 的 `resolveReEditMetadata(assetName, blockId)`（依赖均为 utils），拆卸块 ×3 抽本地 `teardownEditorChrome()`，save() payload 构造 ×2 抽 builder。**搬运为机械等价**：自愈迁移必须先于 readOriginalImage 的时序、onReady 回调嵌套原样保留 | 中 | - [x] deletion-history-card/dialog 测试全过（13 例，时间渲染断言兜底）；<br>- [x] collectAffectedDocIds 新增 3 例 + resolveReEditMetadata 新增 4 例（Sidecar 命中不触块属性 / 回退+自愈迁移 / 块 ID 推断 / 全源失败容错）；<br>- [x] `pnpm test` 全量 56 套件 / 611 测试全过 + `npx tsc --noEmit` 0 错误 | `docs/project-structure.md`：记录新函数 | done |
| RF-009 | 2026-11-15 | 2026-11-15 | `npx vitest run tests/module-boundaries.test.ts`（4 例）；`pnpm test` | pass（全量 56 suites / 611 tests） | 无（RF-010 统一刷新） | 新增 R4（components 禁 import 应用根 main/index——组件须经 utils/plugin-context 获取能力，导入 index 会形成 组件→index→AssetsManager→组件 依赖环）；R1 增补 index 禁令与 .ts 后缀变体；R3 正则放宽 + 清单文档化。**计划修正**：原②"扩展为 utils 全目录通用禁令"不可行——siyuan-db 门面本就是更高层 utils（cleanup-workflow 等 30 个消费方）的合法消费点，一刀切会误伤预期架构，降级为显式清单+文档化（见第 5 节） |
| RF-010 | 2026-11-15 | 2026-11-15 | `pnpm test`；`pnpm run build` | pass（56 suites / 612 tests；构建成功，package.zip 10 条目集市规范校验通过） | `docs/project-structure.md` | 模块职责与测试索引对齐本轮全部产出；README 双语核对无需改动 |
| RF-009 | P2 | module-boundaries 规则补强 | `tests/module-boundaries.test.ts` | ① 新增 R4：components 层禁止 import `'../index'` / `'../main'`（杜绝组件→应用根环，RF-005 已修复唯一一处实际违规）；② R1 正则补 `.ts` 显式后缀变体并增补 `'../index'` 禁令；③ R3 清单显式文档化（位于 siyuan-db 依赖闭包内的模块加入清单，更高层模块经门面消费是预期架构）+ 正则放宽为深层相对路径变体。注意：不为 utils→vue 加禁令（confirm.ts/asset-thumbnail.ts 现状合法使用 ref，与上轮 RF-003 决策一致） | 低 | - [x] 新规则自身全绿（当前代码库零违规状态可验证，4 例）；<br>- [x] module-boundaries.test.ts 全部规则全过；<br>- [x] `pnpm test` 全量无回归 | `docs/project-structure.md`：边界约定小节更新 | done |
| RF-010 | P2 | 刷新仓库文档 | `docs/project-structure.md`、`README.md` | 最后一个获批条目 `done` 后统一刷新：模块清单与职责映射对齐最新结构（新增助手函数/新测试文件）；README 核对（上轮结论为纯功能介绍文档、无开发命令章节，本轮无用户可见能力变化——除 bug 修复需在 CHANGELOG 层面体现，不在 README 范畴） | 低 | - [x] project-structure.md 更新：日期/计数（56 套件 / 612 测试）、8 个模块职责补注本轮新函数（buildAssetPathRegex/makeAssetInChecker/clusterBySimilarity/loadImageWithTimeout/collectAffectedDocIds/resolveReEditMetadata/flushQuietly/cleanup 六助手）、依赖方向约定对齐 R1-R4、测试索引补 api.test.ts 与 8 条覆盖描述更新；<br>- [x] README.md / README.zh_CN.md 核对：纯功能介绍文档，本轮为缺陷修复无新增能力 → 无需改动；<br>- [x] 最终同步检查：`pnpm test` 56 套件 / 612 测试全绿 + `pnpm run build` 产物校验通过（package.zip 10 条目，符合思源集市规范） | 两个文档全部刷新 | done |

优先级说明：
- `P0`：真 bug 修复（数据损坏类：前缀误伤、外链误清理）与最大重复块收敛，优先执行并强化测试
- `P1`：零覆盖链路补测、死代码清理与结构拆分，在 P0 之后执行
- `P2`：一致性整理、规则补强与文档刷新，最后执行

状态说明：`pending` / `in_progress` / `done` / `blocked`

## 4. 执行日志

| ID | 开始日期 | 结束日期 | 验证命令 | 结果 | 已刷新文档 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 基线验证 | 2026-11-15 | 2026-11-15 | `pnpm test` | pass（55 suites / 526 tests） | 无 | 基线全绿 |
| RF-001 | 2026-11-15 | 2026-11-15 | `npx vitest run`（asset-markdown/attribute-view/siyuan-block 3 文件，14 红→绿）；`pnpm test`；`npx tsc --noEmit` | pass（全量 55 suites / 543 tests；tsc 0 错误） | 无（RF-010 统一刷新） | 实施中修正方案：外链排除以**负向环视**并入共享匹配器 `buildAssetPathRegex`（替换/计数/限量/删除/AV 替换六路共用），而非逐处修补——replaceAssetInMarkdown、countAssetOccurrences 的外链误改写/误计数随之同步修复；attribute-view 的 replaceAssetInAttributeViews 弃手写正则改用共享匹配器（顺带对齐 markdown 侧 `/` 终止符，PDF 标注母体路径在 AV 中随重命名更新——新测试锁定）；hasAssetIn 保留保守包含语义（检测 ⊇ 计数），改写精度由共享匹配器保证，removeAssetFromBlocks 与 AV mAsset 分支加"改写未生效不落盘"守卫；**顺带发现并修复第 3 个真 bug**：imgRegex/linkRegex 懒惰 `.*?` 跨链接边界回溯，删除资产时会把前方无关图片/链接整段吞掉（`![a](x.png)![b](assets/pic.png)` 全消失，思源导出的相邻图片形态高发），修复为锚文本不可跨 `]`（3 例新测试锁定） |
| RF-002 | 2026-11-15 | 2026-11-15 | `npx vitest run`（cleanup-workflow/missing-assets 2 文件 23 例）；`pnpm test`；`npx tsc --noEmit` | pass（全量 55 suites / 543 tests；tsc 0 错误） | 无（RF-010 统一刷新） | 新增 6 个共享助手（getDeleteDestination / collectRefSnapshots / deleteAssetWithRefCleanup / buildAffectedDeletionRecord / recordDeletionSafely / deleteOriginalsBatch），快照采集循环 ×2→1、删除序列 ×2→1、记录构造 ×2→1、底图循环 ×2→1、日志包装 ×2→1、目的地判定 ×4→1；文件 782→755 行（重复逻辑净减约 130 行，助手含契约注释）；unified 孤儿资源循环保持纯文件删除独立语义不并入；single 的 isOriginal 死分支三元（本体删除前已 return）随收敛消除 |
| RF-003 | 2026-11-15 | 2026-11-15 | `npx vitest run`（image-editor/tui-bridge 2 文件 46 例，4 红→绿）；`pnpm test`；`npx tsc --noEmit` | pass（全量 55 suites / 561 tests；tsc 0 错误） | 无（RF-010 统一刷新） | 新增 loadImageWithTimeout 共享骨架（resolved 旗标 + 超时保底 + onload/onerror 收敛为单一实现，超时时长参数化）；新增 computeThumbnailSize / computeTrimTargetSize / extractDataUrlMime 三个纯函数（0.02/10 魔法数决策点获得直测缝隙，mime 提取 ×2→1）；adjustDataUrlResolution / trimAndScaleDataUrl / captureAssetThumbnail 三函数体降级链逻辑保持原语义；captureAssetThumbnail 的 blob URL 回收时点提前到 await 返回后（onload 已持有解码数据，drawImage 不受影响，注释说明）；顺带修复 prepareCanvasExport 注释序号错乱（2→4/3→5） |
| RF-004 | 2026-11-15 | 2026-11-15 | `npx vitest run`（api/file-system/storage/deduplicate 4 文件，共 +36 例）；`pnpm test`；`npx tsc --noEmit` | pass（全量 56 suites / 597 tests；tsc 0 错误） | 无（RF-010 统一刷新） | api.ts 整文件 mock-only 状态终结：tests/api.test.ts 经 vi.mock('siyuan') 工厂注入可控 fetchSyncPost，request 契约 / getChildBlocks null≠[] / putFile FormData（jsdom 会把 Blob 规范化为 File，按 size 断言）/ 守卫接线全部真实运行；file-system deleteAsset 两条真实路径 + renameAssetFile 四分支（断言适配器方法名为 deleteToTrash 而非 deleteAssetToTrash）；storage detectStorageAdapter 分支实测揭示真实语义——vitest/Node 环境全局 require 存在，HTTP 兜底的条件是"dataDir 解析不出"而非"没有 require"（测试按真实行为断言并注释）；dedup-normalize 三条降级分支（canonicalName 缺失 throw / AV 快照失败降级继续 / AV 替换失败标记失败且不删文件）；审计项"copyAssetToOriginals 死导出"与"批量 onProgress"核实：前者零消费方不补测（待后续删除），后者在批量测试中已有断言（无需新增） |
| RF-005 | 2026-11-15 | 2026-11-15 | `npx vitest run`（deletion-history-dialog/card + asset-manager 三件套 + asset-targeted-update 6 文件 42 例）；`pnpm test`；`npx tsc --noEmit` | pass（全量 56 suites / 597 tests；tsc 0 错误） | 无（RF-010 统一刷新） | DeletionHistoryDialog 净减 288 行（271 行死 CSS + getBatchAffectedDocIds 15 行 + 2 个未用导入，1611→1323 行）；AssetsManager 删 Sparkles/splitFileName/无消费 re-export（4 行）；ImageEditorDialog 删 isEditorReady（ref+注释+3 处赋值）并把 DEFAULT_IMAGE_EDITOR_TOOLS 导入源 '../index'→'../utils/editor-tools'（唯一一处组件→应用根导入，边界修正）；实施教训：CSS 批量行删除首版因升序执行导致行号漂移损坏文件，已 git 恢复并改为降序（自底向上）+ 边界断言后重跑成功——此教训记录在案供后续行手术参考 |
| RF-006 | 2026-11-15 | 2026-11-15 | `npx vitest run`（siyuan-block/batch-verify 2 文件 28 例，+3 例 kramdown 兜底）；`pnpm test`；`npx tsc --noEmit` | pass（全量 56 suites / 600 tests；tsc 0 错误） | 无（RF-010 统一刷新） | replaceAssetInBlocks 拆为 replaceSingleBlockRef（单块：重查→kramdown 兜底→快照→正文+IAL 替换）与 syncReEditMetadataAfterReplace（元数据维护），主函数 141→约 45 行，两处隐性契约（!blocks 强制属性清理、快照仅非空记录）随迁并加注释；flushQuietly(label) 收敛 4 处 flushTransaction try/catch（verify 重试处的裸 catch 显式化为告警——仅日志可观察变化）；计划项④"396 行条件冗余"核对结论：removeAssetFromBlocks 的 `hasAssetIn(currentIal) || currentMarkdown` 不能收窄——kramdown 兜底命中时 SQL 行可能缺失（currentIal 为空），收窄会漏改仅存于 IAL 的引用，属真实行为变更，按计划预案保留现状并记录 |
| RF-007 | 2026-11-15 | 2026-11-15 | `npx vitest run`（deduplicate/dedup-batch-confirm 2 文件 45 例，+4 例聚类直测）；`pnpm test`；`npx tsc --noEmit` | pass（全量 56 suites / 604 tests；tsc 0 错误） | 无（RF-010 统一刷新） | 导出 IImageFeature / clusterBySimilarity / dHashPairKey；并查集聚类成为可直测纯函数（返回聚类 + 成对相似度缓存）；组内平均阶段查缓存复用（同 dHash 对共享缓存键，异同对仅一次感知比对）；buildDuplicateGroup 收敛 exact/similar 装配尾部（exactMatchedAssetNames 标记保留在 exact 调用侧）；createThrottledProgress 收敛 ×2 进度节流；三档中止语义未触碰（中止检查点全部保留在 scanDuplicates 原位）；实施中依据相似度公式（1 - dist/64 按字符计）修正测试阈值假设（4 字符哈希最大 0.9375，改用 8 字符制造 <0.9 距离） |
| RF-008 | 2026-11-15 | 2026-11-15 | `npx vitest run`（reedit-data/deletion-logger +7 例，组件测试 13 例）；`pnpm test`；`npx tsc --noEmit` | pass（全量 56 suites / 611 tests；tsc 0 错误） | 无（RF-010 统一刷新） | formatTime ×2（逐字符重复的 formatAssetTime 重实现）与 formatSize 一行包装 ×2 收敛为别名引用；collectAffectedDocIds 抽入 deletion-logger（4 处同型/变体 → 单一实现，dialog 的 getItemDocIds 保留 1 行委托壳使 3 个调用点零改动，handleJumpToItemDoc 两段相同提示守卫合并）；resolveReEditMetadata 以 deps 注入式落入 reedit-data（规避 reedit-data→siyuan-block 循环导入——siyuan-block 本就依赖 reedit-data 的序列化函数；编排与告警文案逐字搬移）；teardownEditorChrome 收敛 3 处拆卸块；buildSaveEditedPayload 收敛 save() 双份 payload；ImageEditorDialog 805→772 行 |

## 5. 决策与确认

- 用户批准的条目：全部批准（RF-001 ~ RF-010），2026-11-15
- 延后的条目：见第 7 节延后/观察项
- 阻塞条目及原因：无
- 实施中的计划修正（均有日志记录）：
  - RF-009：R3 全目录通用禁令降级为显式清单 + 文档化（门面消费是预期架构，详见执行日志）
  - RF-001：外链排除改由共享匹配器 `buildAssetPathRegex` 负向环视统一实现（覆盖 replace/count/limited/remove/AV 替换六路），hasAssetIn 保留保守包含语义 + 落盘前"改写未生效"守卫替代检测收窄；顺带修复实施中发现的第 3 个真 bug（imgRegex/linkRegex 跨链接吞并）

## 6. 文档刷新

- [x] `docs/project-structure.md`：日期/测试计数（56 套件 / 612 测试）、8 个模块职责补注本轮新函数、依赖方向约定对齐 R1-R4 边界规则、测试索引新增 api.test.ts 并更新 8 条覆盖描述
- [x] `README.md` / `README.zh_CN.md`：核对后无需改动（纯功能介绍文档，本轮为缺陷修复，无新增用户可见能力）
- [x] 最终同步检查：`pnpm test` 56 套件 / 612 测试全绿 + `pnpm run build` 产物校验通过

## 8. 交付成果总结（2026-11-15 轮，RF-001~010 全部闭环）

1. **RF-001（P0）**：修复 3 个真 bug——① removeAssetFromMarkdown 无终止符守卫（删除 `pic.png` 连带损坏 `pic.png.bak`/`pic.png_thumb.jpg` 引用）；② 外链 URL 误清理链（删除/重命名会把 `https://cdn.example.com/assets/foo.png` 改坏为 `https://cdn.example.com/`，AV url 列同理，垃圾名污染引用明细——上轮遗留 9.4 正式闭环）；③ 实施中新发现：imgRegex/linkRegex 懒惰回溯跨链接吞并无关引用（思源相邻图片导出形态高发）。根治方式：外链上下文负向环视并入共享匹配器 `buildAssetPathRegex`（replace/count/limited/remove/AV 替换六路共用），hasAssetIn 10 处收敛为 `makeAssetInChecker`，"检测 ⊇ 计数、改写不越界、未生效不落盘"三段口径闭合。
2. **RF-002（P0）**：cleanup-workflow 6 组重复块收敛为 6 个共享助手，重复逻辑净减约 130 行。
3. **RF-003（P1）**：image-editor 三段异步 Promise 骨架收敛为 `loadImageWithTimeout`，`computeThumbnailSize`/`computeTrimTargetSize`/`extractDataUrlMime` 纯函数化，三个导出函数降级链补测。
4. **RF-004（P1）**：api.ts（整文件 mock-only 终结）/ file-system 删除重命名真实路径 / storage 探测与门面回退 / dedup-normalize 降级分支，共 +36 例。
5. **RF-005（P1）**：组件死代码约 300 行清除（含 271 行不可达 CSS）+ 唯一一处组件→应用根导入修正。
6. **RF-006（P1）**：replaceAssetInBlocks 141→约 45 行（拆出 replaceSingleBlockRef / syncReEditMetadataAfterReplace），flushQuietly 收敛 4 处，replace 侧 kramdown 兜底补测 3 例。
7. **RF-007（P2）**：`clusterBySimilarity` 并查集聚类可直测 + 相似度记忆化（O(n²) 感知比对减半）+ buildDuplicateGroup 装配收敛。
8. **RF-008（P2）**：formatTime/collectAffectedDocIds/resolveReEditMetadata/teardownEditorChrome/payload builder 五组组件级重复收敛，ImageEditorDialog 等三组件合计瘦身 83 行。
9. **RF-009（P2）**：module-boundaries 补强（R4 components 禁应用根、R1 补 index/后缀变体、R3 文档化）；计划修正：R3 全目录通用禁令不可行（门面消费是预期架构）降级为显式清单。
10. **RF-010（P2）**：project-structure.md 刷新对齐；双语 README 核对无需改动。

净效果：修复 3 个数据损坏类真 bug；测试 55 套件 / 526 → **56 套件 / 612**（+86，其中红转绿锁定 18 例）；删除约 430 行死代码与重复；tsc 全程 0 错误；`pnpm run build` 产物校验通过。
## 7. 延后/观察项（本轮不实施）

1. **asset-list.ts "未引用资产"口径漂移**（行为疑点，需产品决策）：`filterAssets('unreferenced')`（:288）放行 `docCount=0` 的原始底图（isOriginal），而两个 cleanup 计算器（:316、:337）都排除底图——用户在未引用列表能看到底图，点"综合清理"却被静默跳过。可能是故意让用户看见底图，也可能是漂移。**不在本轮改动**，仅记录待议。
2. **悬浮预览状态机 composable**（C5）：AssetsManager（~170 行，show 250ms/hide 桥接 200ms/容器相对定位）与 DeletionHistoryDialog（简化版，120ms/fixed 定位）两套实现。收益中等但时序敏感（音视频桥接延时、切换前 cleanup 顺序），且 DeletionHistoryDialog 侧悬浮预览无测试——建议在为其补挂载测试后单独做一轮。
3. **doc-jump i18n 选项工厂**（C4）、**localStorage 持久化微模式**（C6）、**AssetMediaPreview 三对小函数**（F5）、**DeletionHistoryDialog filter chips 双写**（F4）、**loadDocTitles 数据访问下沉**（F3）：均为低价值整理项，随后续迭代顺带处理。
4. **VirtualAssetList / DocumentAssetGroupList 表现层重复**（行模板 ~90 行 + 样式 ~180 行）：核心逻辑已收敛干净，剩余为接线与表现层；若后续做 `AssetRow.vue` 子组件可一并收敛，需注意虚拟行高机制差异，单独立项评估。
5. **canvas ref id 编解码契约**（`canvas:<path>:<id>` 分散在 canvas-asset/doc-jump 两模块无共享常量）：价值中等，可在下次触碰这两个模块时顺带抽 `makeCanvasRefId/parseCanvasRefId`。
6. **次要零引用纯函数**（asset-list isImageAsset、asset-markdown escapeRegExp 等）：均有内部调用方，不处理。

## 8. 2026-11-15 全库健诊后新增延后专项

1. **sidecar 元数据按 basename 落盘的子目录冲突**（数据一致性，已拍板专项设计迁移）：storage/index.ts 的 normalizeMetadataFileName 用 `split('/').pop()` 只取 basename，`sub/a.png` 与 `other/a.png` 的二次编辑元数据会互相覆盖（normalizeOriginalStoragePath 与 saveOriginal 同样折叠）。v1.2.3 起支持多级路径，存量数据可能已受影响。专项内容：新命名方案（保留子目录路径摘要）+ 存量 sidecar 迁移 + 兼容测试。
2. **逐引用串行写内核的并发化**（性能，已拍板留专项评估内核语义）：replaceAssetInBlocks / removeAssetFromBlocks 逐引用串行（每 ref 最多 4 次串行往返）、collectRefSnapshots 逐引用单查可合并 IN、AV/画布 JSON 扫描与 listAssetMetadata 可并发化。约束：同文档多块并发写内核的顺序语义与空块删除竞态需先评估；readDir 因内核按路径互斥并行收益有限。
