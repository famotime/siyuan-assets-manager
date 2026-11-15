# 隐式状态机全库审计与修复跟踪

> **日期**：2026-11-15
> **范围**：`src/` 全量源码（UI 组件 / 对话框 / 核心业务 / 基础设施），内核契约以 siyuan-note 源码核实（`kernel/api/file.go` 等）。
> **方法**：四路并行深读 + 关键结论逐行亲证；本文档兼作修复跟踪表，问题逐项带状态标记。
> **状态图例**：⬜ 待修 ｜ ✅ 已修复 ｜ ⏸ 暂缓（含理由）
> **修复进度**（2026-11-15 第二轮更新）：P0 全部修复；P1 22 项中 19 项修复、3 项暂缓；P2 12 项中 11 项修复、1 项部分修复。
> 共 10 个修复提交（b8e0368 → b560995），每批附测试用例，全量 651 例测试 + typecheck + lint + build 全绿。

---

## 一、隐式状态机清单（36 项）

本项目隐式状态机几乎全部由「散落布尔标志 + 局部计数器 + 语句顺序」承载，无一处显式状态枚举。

### 插件生命周期

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 1 | 插件单例生命周期 | `plugin`/`app` 模块变量 + div 挂载 + 3 个 window 全局函数，无 `disposed` 标志 | destroy 不置空 app；window 全局不清理；onunload 不清 confirmState/host 锁 |
| 2 | 全局确认弹窗单例 | `confirmState{visible,resolve}` | 并发 showConfirm 覆盖 resolve → 悬挂/错配应答（注释自认） |
| 3 | 宿主滚动锁引用计数 | `hostScrollLockCount` + `Math.max(0,…)` | 静默吸收多余 unlock；模块状态与插件生命期脱钩 |
| 4 | 存储适配器选择 | 每次调用现探测 Electron/HTTP | 无操作级快照；write 兜底不校验；modTime 单位错 |
| 5 | i18n 延迟绑定 | 仅注释纪律 | 顶层求值静默得兜底语言，无 lint 保护 |

### 扫描与缓存

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 6 | 扫描流水线 | `loading × refsPending × refsFromSnapshot × scanError × scanSession` | catch 破坏「refsPending=false ⟹ 引用完整」不变式 → 危险操作解禁且错误不可见 |
| 7 | 库存缓存 L1 | `catalogCache{at,inventory}` 90s TTL | 无在途去重（并发全量扫描）；失效靠手工约定 |
| 8 | 快照水位线 | `watermark: string\|null` | 快照并发写无单飞；伪 mtime 污染 |
| 9 | stat 补全 | `statFillActive × statFillProgress × scanSession` | 复位带 session 守卫 → 指示器永久卡死；不可取消 |
| 10 | 缩略图 Blob 缓存 | `blobUrlMap + loading` Set | invalidate 与在途加载竞态；无版本键/负缓存/LRU |
| 11 | 装配流水线段序 | 十段按序就地改写同一批 AssetInfo | 伴生保活早于画布/AI 引用挂载 → `.pdf.sya` 误判孤儿；1.5 覆盖 1.4 |

### 删除与回滚

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 12 | 批次回滚状态 | `canRollback × isRolledBack × rolledBackAt` | 引擎无执行锁，TOCTOU 窗口 = 整个回滚过程 |
| 13 | 回滚确认-执行 UI | `rollbackConfirmBatch × isRollingBack` | Esc/遮罩绕过守卫关闭 → 并发 rollbackBatch → **重复插入块（P0）** |
| 14 | 删除执行进度 | 局部计数器 + `deletedRecords[]` | 先删文件后清引用；部分失败无审计记录；success 恒 true |
| 15 | 回退锚点缓存 | `ChildBlocksCache` Map | 跨资产共享不失效 → 锚点系统性偏移 |

### 去重

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 16 | 去重扫描状态 | `isScanning × scanProgress.phase × abortController` | 取消后立即重扫并发双写进度/指纹 |
| 17 | 重复组生命周期 | `isProcessed × isIgnored × canonicalAssetName` | 单组合并按钮无守卫 → 并发归一化 + isProcessed 降级 |
| 18 | 批量合并执行态 | `isMerging × mergeProgress` | 相似度滑块绕过门禁；合并不可取消、关窗后静默继续 |
| 19 | 指纹存储 | `IFingerprintStore{version,entries}` | 整包覆写无合并；prune 契约仅注释级 |

### 工作流

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 20 | 图片保存编辑工作流 | 五阶段语句顺序，无补偿 | 引用口径漏画布/AV；失败残留时间戳孤儿文件 |
| 21 | 重命名工作流 | 改名→切引用→属性→Sidecar | 引用替换无 try/catch → 半完成残留 |
| 22 | 定向更新变换 | `(list,selectedNames)` 纯变换 | newName 无冲突检查；isMissing 标记被继承 |
| 23 | siyuan-db 查询门面 | 读路径自愈写 + 伪 mtime | 查询触发持久化写；stat 失败回 Date.now() |
| 24 | .av 属性视图双写者 | 插件直写 vs 内核内存态 | 无版本戳无冲突检测，内核回写冲掉插件改动 |

### 编辑器与预览

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 25 | tui-image-editor 生命周期 | 模块级 `let editorInstance`，无代次 | 快速关开串味；save 无守卫；objectURL 泄漏 |
| 26 | 二次编辑标志组 | `isReEditMode × reEditMetadata × originalStoragePath` | 交错链改写 → 保存谱系错乱 |
| 27 | 悬浮预览浮层 | `previewType × previewTimeout × previewBlobUrl` | async 续体穿透 cleanup → 幽灵预览 + URL 泄漏 |
| 28 | 媒体预览播放/错误 | 视频/音频两套布尔组 | watch 只复位视频侧；videoLoadError 死状态 |

### UI 交互

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 29 | 多选状态 | `selectedNames × lastSelectedIndex × 隐式排序坐标` | lastIndex 不随数组代际重置 |
| 30 | 视图模式与分组 | `viewMode × collapsedDocIds × pinnedDocOrder` | localStorage 脏值 → 主内容区空白 |
| 31 | 全局对话框/重命名流 | `visible × globalEditor* × globalRename*` | warn 未定义；重命名提交前不复核 |
| 32 | window keydown 作用域 | `activeTag` 仅排除 input/textarea | contenteditable 未排除 → 跨标签页劫持 Ctrl+A/Delete |

### 基础设施

| # | 状态机 | 状态载体 | 主要问题 |
|---|---|---|---|
| 33 | 内核双数据源同步 | SQLite 批队列 3s + 固定重试预算 | 重试放弃无上报；块 id 插值口径不一 |
| 34 | 历史日志写队列 | `historyWriteQueue` promise 链 | 写串行、读裸读（设计内）；docInfoMap 只增不减 |
| 35 | 存储写入可靠性 | putFile 双路径 | 兜底不校验 code；modTime 秒/毫秒错；delete 假成功 |
| 36 | 请求守卫 | `withTimeoutRetry` | 超时弃单不弃请求（注释自述，设计合理，保留） |

---

## 二、问题修复跟踪表

### P0

| ID | 问题 | 位置 | 状态 |
|---|---|---|---|
| SM-P0-1 | 回滚确认框可被 Esc/遮罩绕过 `isRollingBack` 关闭 → 同批次并发 `rollbackBatch` → 删除类批次重复插入块 | DeletionHistoryDialog.vue:158/379-389 + rollback-engine.ts:181-197/333-367/433-439 | ✅ 已修复（b8e0368） |

### P1 — 数据正确性 / 破坏类

| ID | 问题 | 位置 | 状态 |
|---|---|---|---|
| SM-P1-01 | App.vue 引用未导入的 `warn` → catch 内 ReferenceError → `assets-manager-refresh` 定向刷新事件永不派发 | App.vue:365（tsc 不检查 .vue 所以漏网） | ✅ 已修复（18ebbcb） |
| SM-P1-02 | 删除执行「先删文件、后清引用」，中途失败 = 文件已删+引用残留+无审计记录，不可回退；三条路径 success 恒 true | cleanup-workflow.ts:347-369/588-649/757-805 | ✅ 已修复（fd882af） |
| SM-P1-03 | unified 清理复核依赖的 `resolveAttributeViewReferences` 内部吞异常返回空 Map → 仅被数据库引用的资产可被误删 | cleanup-workflow.ts:722-730 + attribute-view.ts | ✅ 已修复（fd882af） |
| SM-P1-04 | 装配段序：1.2 伴生保活早于 1.3/1.3.1 画布/AI 引用挂载 → `.pdf.sya` 误判孤儿可被清理；`isCompanion` 全库无消费者 | catalog-resolve.ts:182-195/330 | ✅ 已修复（a30ac56） |
| SM-P1-05 | 重命名工作流物理改名后引用替换无保护 → 旧名 missing 幻影 + 新名 0 引用孤儿，无补偿 | asset-workflow.ts:303-312 | ✅ 已修复（a30ac56） |
| SM-P1-06 | 保存编辑工作流：引用口径漏画布/AV/目录；失败残留时间戳孤儿文件且重试必换名 | asset-workflow.ts:107-125/181-182 + siyuan-db.ts:135-137 | ✅ 部分修复（a30ac56——孤儿新文件清理已修；引用双口径统一暂缓，见已知问题表） |
| SM-P1-07 | 图片编辑器无代次保护：快速关开 → A 资产底图/矢量注入 B 资产、保存谱系错乱；`save()` 无 isSaving 守卫，保存中可销毁实例 | ImageEditorDialog.vue:280-370/530-571 | ✅ 已修复（223b715） |
| SM-P1-08 | 去重：相似度滑块绕过 `isScanning/isMerging` 门禁 → 合并中重扫导致 `isProcessed` 随缓存覆盖丢失；单组「合并」按钮无守卫 → 并发归一化 | DeduplicateDialog.vue:109-125/326-334/842-845/961-963/1033-1056 | ✅ 已修复（709c48a） |
| SM-P1-09 | 回滚文件预检 `isLoadingPresence` 死状态 → 预检在飞确认按钮即可点，永久删除批次绕过阻断；`openRollbackConfirm` 无过期守卫 → 预检结果串写 | DeletionHistoryDialog.vue:260-268/605-633 | ✅ 已修复（b8e0368） |
| SM-P1-10 | Esc 三层 window 捕获监听共存，`stopPropagation` 拦不住同级 → 确认框与编辑器/历史弹窗被同时关闭 | ConfirmDialog.vue:98-104 + ImageEditorDialog.vue:225-241 + DeletionHistoryDialog.vue:379-389 | ✅ 已修复（223b715） |
| SM-P1-11 | .av 属性视图双写者无协调，内核回写冲掉插件改动（丢失更新） | attribute-view.ts:349-473/744-770 | ⏸ 暂缓（见已知问题表） |
| SM-P1-12 | 存储写入假成功：write 兜底不校验 code；api.putFile modTime 传秒（内核按毫秒解析）；delete 对 code!=0 恒返回 true | http-adapter.ts:88-91/94-102 + api.ts:81-95（内核 kernel/api/file.go:772 已核实） | ✅ 已修复（18ebbcb） |
| SM-P1-13 | 扫描 catch 路径置 refsPending=false 但引用数据是空壳 → 错误不可见、去重/清理/删除全部解禁 | AssetsManager.vue:1182/1223-1229 | ✅ 已修复（ecc5bb6） |
| SM-P1-14 | 单资产删除不失效目录缓存（90s 幽灵库存）；定向更新事件不递增 scanSession → 被在途扫描整体回滚 | AssetsManager.vue:1593-1604/1326-1336 | ✅ 已修复（ecc5bb6） |
| SM-P1-15 | confirm.ts 并发覆盖：后到者覆盖先到者 resolve（悬挂），closeConfirm 错配应答 | confirm.ts:24-39 | ✅ 已修复（223b715） |
| SM-P1-16 | 悬浮预览 async 续体穿透 cleanup → 幽灵预览 + ObjectURL 泄漏；缺失资源早退在定时器取消之前 | AssetsManager.vue:858-919 | ✅ 已修复（ecc5bb6） |
| SM-P1-17 | window keydown 无面板可见性/contenteditable 作用域 → 跨标签页劫持 Ctrl+A/Delete | AssetsManager.vue:979-982/1340 | ✅ 已修复（ecc5bb6） |
| SM-P1-18 | 批量删除/综合清理可重入（loading 无人读作闸门）；单个删除期间可再触发批量删除 | AssetsManager.vue:1593-1661 | ✅ 已修复（ecc5bb6） |
| SM-P1-19 | statFillActive 复位带 session 守卫 → 新扫描失败时旧补全结束不复位，指示器永久卡死 | AssetsManager.vue:1249-1258 | ✅ 已修复（ecc5bb6） |
| SM-P1-20 | 工作流层 `getAssetInfoByName` 与装配管线引用双口径 → 保存编辑后画布/数据库引用永久失联；列表引用数 ≠ 单查引用数 | siyuan-db.ts:135-137 + asset-workflow.ts:111-125 | ⏸ 暂缓（见已知问题表） |
| SM-P1-21 | cleanup 共享 `anchorCache` 跨资产不失效 → 删除中途文档容器已变，锚点系统性偏移，回退错位 | cleanup-workflow.ts:585/606 + rollback-anchor.ts | ✅ 已修复（fd882af） |
| SM-P1-22 | `fetchCatalogInventory` 无在途去重 → 并发调用各自跑分钟级全量扫描（重 SQL × 2） | asset-catalog.ts:190-192 | ✅ 已修复（b560995） |

### P2 — 卫生与加固（本表列本次处理的子集）

| ID | 问题 | 位置 | 状态 |
|---|---|---|---|
| SM-P2-01 | 伪 mtime 反模式：siyuan-db.ts:122、canvas-asset.ts:90 stat 失败回 `Date.now()`，违反仓库自订「未知回 0」口径，污染缩略图 `?t=` 键与指纹双判 | siyuan-db.ts:122-128 + canvas-asset.ts:90 | ✅ 已修复（21d2fde） |
| SM-P2-02 | main.ts destroy 不置空 app；App.vue onUnmounted 不删 window 全局、不冲刷 pending confirm | main.ts:28-34 + App.vue:226-229 | ✅ 已修复（21d2fde） |
| SM-P2-03 | viewMode 从 localStorage 读出未白名单校验 → 脏值致主内容区空白 | AssetsManager.vue:761 | ✅ 已修复（ecc5bb6） |
| SM-P2-04 | 缩略图缓存键无 `updated` 分量；失败无负缓存 → I/O 风暴；invalidate 与在途加载竞态复活条目 | asset-thumbnail.ts:32-115 | ✅ 已修复（21d2fde） |
| SM-P2-05 | electron `write` 无 temp+rename 原子化 → 断电半截文件；`deleteToTrash` 尾部静默退化为永久删除，违反自身契约 | electron-adapter.ts:263-273/373 | ✅ 已修复（21d2fde） |
| SM-P2-06 | 去重 `persistCurrentCache` 多处 fire-and-forget 竞写，无串行队列；快照 `saveCatalogSnapshot` 并发写无单飞 | DeduplicateDialog.vue:981-1017 + AssetsManager.vue:657-669 + catalog-snapshot.ts:208-217 | ✅ 已修复（709c48a + b560995） |
| SM-P2-07 | SQL 块 id 插值口径不一（部分处未转义单引号） | siyuan-block.ts:124/402/296 + rollback-engine.ts:227/311 | ✅ 已修复（21d2fde） |
| SM-P2-08 | host-isolation 模块状态与插件生命期脱钩，onunload 不复位（残留 body overflow:hidden 风险） | host-isolation.ts + index.ts:240-242 | ✅ 已修复（21d2fde） |
| SM-P2-09 | 去重合并不可取消、关闭弹窗后静默后台执行且 mergeProgress 残留 | DeduplicateDialog.vue:1083-1119/1148-1151 | ✅ 已修复（709c48a） |
| SM-P2-10 | 悬停预览/expandedBatchIds/collapsedDocIds/docInfoMap 只增不减或残留到重开 | DeletionHistoryDialog.vue:556-602 + AssetsManager.vue:785 | ✅ 部分修复（21d2fde——悬停预览已清；expandedBatchIds/docInfoMap/collapsedDocIds 集合修剪暂缓） |
| SM-P2-11 | `attachReEditMetadata`(1.5) 无条件覆盖 Sidecar 真理源(1.4) 字段 | catalog-resolve.ts:241-259 + asset-model.ts:355-368 | ✅ 已修复（21d2fde） |
| SM-P2-12 | 快照/目录不可用时静默清空列表无提示；`loadCatalogSnapshot` await 无 catch | AssetsManager.vue:1041/1101-1108/1173-1178 | ✅ 已修复（ecc5bb6） |

### 已知问题（本轮明确暂缓，附理由）

| 问题 | 理由 |
|---|---|
| SM-P1-11 .av 双写者 | 需要内核侧协调接口（通知内核重载 .av），超出插件单侧可修范围；本轮在文档记录风险，后续与内核改造联动 |
| SM-P1-20 引用双口径完整统一 | getAssetInfoByName 切换到装配管线口径涉及大范围行为变更（跳转、编辑入口），需要独立设计评审；SM-P1-06 的孤儿新文件清理部分已随 a30ac56 修复 |
| SM-P2-13 LIMIT 静默截断 | 需要分页/告警设计；超大库场景，先记录 |
| SM-P2-14 siyuan-db 读路径自愈写 | 迁移写是自动迁移特性的一部分，移除会影响老数据升级；保留并在文档标注 |
| SM-P2-10 集合修剪（expandedBatchIds/docInfoMap/collapsedDocIds） | 均为低危内存增长项，修剪时机需要与数据生命周期联动设计，暂缓 |
| 结构收敛（显式状态枚举/代次令牌基础设施/关闭通道统一） | 本轮已在最危险路径逐点落地等效守卫（批次 1/3/6/7），整体结构收敛建议随下次大版本重构进行 |

---

## 三、横向根因

1. **门禁散落在各按钮的 `:disabled` 上，触发器清单对不齐**——滑块、Esc、遮罩、单组按钮四条漏网路径全部由此产生。守卫应内聚在状态机入口。
2. **异步续体无代次/取消令牌**——扫描、悬浮预览、编辑器打开链、缩略图加载、回滚预检、stat 补全是同一 pattern 的六次重复。
3. **清理逻辑分裂三处**（`watch(false)`/`close()`/`onUnmounted`），而对话框组件全部常驻挂载，`onUnmounted` 恒不执行。
4. **布尔组合承载阶段**——合法状态子集全靠调用者自觉。
5. **执行层与缓存层状态脱节**——缓存失效靠手工约定。
6. **引用口径与双写者**——两套引用口径并存；插件与内核对 .av 双写无协调。

---

## 四、修复路线

- **第一批（点修）**：SM-P0-1、SM-P1-01/02/03/04/05/07/08/09/10/12/13/14/15/16/17/18/19/21/22 + P2 卫生项。
- **第二批（结构收敛，视风险渐进）**：显式状态枚举、代次令牌基础设施、关闭通道统一、写队列复用、缓存失效下沉。
- **暂缓**：见「已知问题」表。

每批修复附测试用例，`pnpm test` + `pnpm typecheck` + `pnpm lint` 通过后分步提交。
