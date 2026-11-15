import type {
  AssetInfo,
  BlockRef,
  PreExtractedBlockEntry,
} from './asset-model'
import type {
  CatalogFilesResult,
  CatalogInventory,
  CatalogReferenceData,
  CatalogSupportDataWithAnnotations,
  ScanPhaseReporter,
} from './catalog-resolve'
import { t } from '@/i18n'
import {
  readDirGuarded,
  sql,
  sqlGuarded,
} from '../api'
import { isImageAsset } from './asset-list'
import {
  extractAssetNamesFromMarkdown,
  markdownExcerpt,
} from './asset-markdown'
import {
  getNotebookMap,
  isIgnoredSystemAsset,
  SYSTEM_PROTECTED_ASSETS,
  toPreExtractedEntry,
} from './asset-model'
import { resolveAttributeViewReferences } from './attribute-view'
import {
  resolveCanvasAssetTimestamp,
  scanCanvasAssetsInventory,
} from './canvas-asset'
import { resolveCatalogInventory } from './catalog-resolve'
import { mapWithConcurrency } from './concurrency'
import {
  listAllAssetMetadataFiles,
  listOriginalImages,
  saveAssetMetadataFile,
} from './file-system'
import {
  log,
  warn,
} from './logger'
import {
  BLOCK_EXISTENCE_CHUNK,
  escapeSqlString,
  queryAllReEditableBlocks,
} from './siyuan-block'
import {
  blobToText,
  defaultStorage,
} from './storage'

/**
 * 纯装配层（类型与模型融合流水线）现居 catalog-resolve.ts，
 * 此处作门面 re-export，对外接口保持 100% 兼容。
 */
export {
  emptyReferenceData,
  mergeAssetStatsInto,
  resolveCatalogInventory,
  resolveCatalogInventoryFromSources,
  resolveCatalogPipeline,
  resolveCatalogPipelineFromEntries,
} from './catalog-resolve'
export type {
  CatalogFilesResult,
  CatalogInventory,
  CatalogReferenceData,
  CatalogScanPhase,
  CatalogSupportData,
  CatalogSupportDataWithAnnotations,
  ScanPhaseReporter,
} from './catalog-resolve'

export {
  isIgnoredSystemAsset,
  SYSTEM_PROTECTED_ASSETS,
}

/** 思源 AI Agent 会话历史存储目录 */
export const AGENT_SESSIONS_STORAGE_DIR = '/data/storage/ai/agent/sessions'

/**
 * 递归扫描 /data/assets 目录下的所有资源文件（含嵌套子目录），
 * 对齐思源官方 UnusedAssets / allAssetAbsPaths 递归发现所有嵌套资源。
 * 内核 readDir 受超时守卫保护，不再可能无限挂起。
 */
export async function listDataAssetsRecursively(
  baseDir: string = '/data/assets',
  relativePrefix: string = '',
): Promise<Array<{ name: string, size: number, updated: number, isDir: boolean }>> {
  const result: Array<{ name: string, size: number, updated: number, isDir: boolean }> = []
  try {
    const raw = await readDirGuarded(baseDir).catch(() => null)
    if (!raw || !Array.isArray(raw)) return result

    for (const entry of raw) {
      if (!entry || !entry.name || isIgnoredSystemAsset(entry.name)) {
        continue
      }
      const relPath = relativePrefix ? `${relativePrefix}${entry.name}` : entry.name
      if (entry.isDir) {
        const subEntries = await listDataAssetsRecursively(`${baseDir}/${entry.name}`, `${relPath}/`)
        result.push(...subEntries)
      } else {
        result.push({
          name: relPath,
          size: entry.size || 0,
          updated: entry.updated || 0,
          isDir: false,
        })
      }
    }
  } catch (err) {
    warn(`[asset-catalog] 递归扫描资产目录 [${baseDir}] 失败:`, err)
  }
  return result
}

/**
 * 桌面端（Electron）本地快速递归枚举 /data/assets：
 * readdir(withFileTypes) 一次性拿 name/isDir，不逐条 stat，
 * 绕开内核 /api/file/readDir 的按路径互斥串行与每条目一次 os.Stat 的开销。
 * size/updated 留空，由后台 fillMissingAssetStats 并发补全。
 * 目录不存在时抛出异常，由调用方降级判定。
 */
async function listDataAssetsFast(
  baseDir: string,
  relativePrefix: string = '',
): Promise<Array<{ name: string, size: number, updated: number, isDir: boolean }>> {
  const adapter = defaultStorage.adapter as any
  const result: Array<{ name: string, size: number, updated: number, isDir: boolean }> = []
  const entries = await adapter.listDirEntries(baseDir)
  for (const entry of entries) {
    if (!entry || !entry.name || isIgnoredSystemAsset(entry.name)) {
      continue
    }
    const relPath = relativePrefix ? `${relativePrefix}${entry.name}` : entry.name
    if (entry.isDir) {
      const subEntries = await listDataAssetsFast(`${baseDir}/${entry.name}`, `${relPath}/`)
      result.push(...subEntries)
    } else {
      result.push({
        name: relPath,
        size: 0,
        updated: 0,
        isDir: false,
      })
    }
  }
  return result
}

/**
 * 扫描思源内置 AI Agent 的会话存储目录，提取对话上下文中引用的图片资产
 * 对齐思源官方 UnusedAssets 中的 agentSessionImageAssetDests
 */
export async function scanAgentSessionAssets(): Promise<Set<string>> {
  const agentAssets = new Set<string>()
  try {
    const entries = await defaultStorage.list(AGENT_SESSIONS_STORAGE_DIR).catch(() => [])
    const sessionDirs = entries.filter((e) => e.isDir)
    for (const sDir of sessionDirs) {
      for (const jsonName of ['session.json', 'runtime.json']) {
        try {
          const filePath = `${AGENT_SESSIONS_STORAGE_DIR}/${sDir.name}/${jsonName}`
          const blob = await defaultStorage.read(filePath)
          if (blob) {
            const text = await blobToText(blob)
            if (text) {
              const names = extractAssetNamesFromMarkdown(text)
              for (const name of names) {
                agentAssets.add(name)
              }
            }
          }
        } catch (e) {}
      }
    }
  } catch (e) {}
  return agentAssets
}

/**
 * 异步获取全量目录库存与装配模型（兼容入口：文件 + 引用两阶段一次性完成）。
 * 带短 TTL 内存缓存：插件重载、标签页重开等高频重复加载不再触发全量重扫。
 */
// 在途扫描去重：缓存未命中时并发调用共享同一轮扫描 Promise。
// 全量扫描 = 分钟级内核 SQL + 数万次 stat，两个并发调用方各自起扫是双倍重查询
let inventoryFetchInFlight: Promise<CatalogInventory> | null = null

export async function fetchCatalogInventory(): Promise<CatalogInventory> {
  const cached = getCachedCatalogInventory()
  if (cached) return cached
  if (inventoryFetchInFlight) return inventoryFetchInFlight

  inventoryFetchInFlight = (async () => {
    const filesRes = await fetchCatalogFiles()
    if (!filesRes.dirAvailable) {
      return {
        allAssets: [],
        assetsMap: new Map(),
        originalAssets: [],
        orphanOriginals: [],
        totalOrphanSize: 0,
      }
    }
    const refData = await fetchCatalogReferenceData()
    const inventory = resolveCatalogInventory(filesRes.files, refData)
    setCachedCatalogInventory(inventory)
    return inventory
  })()
  try {
    return await inventoryFetchInFlight
  } finally {
    inventoryFetchInFlight = null
  }
}

// **************************************** 两阶段扫描架构 ****************************************
// 大工作空间（10 万级资源 + 百万级块）上，一次全量扫描 = 目录枚举(内核串行) + 百万块
// LIKE 全表扫描(分钟级) + 数万次 stat。此前这些全部串在 loading 一个状态里，首屏要
// 十几分钟且无任何反馈。现拆为两个可独立汇报进度的阶段：
//   阶段一 fetchCatalogFiles：拿物理文件清单（桌面端本地枚举，秒级）→ 先渲染列表
//   阶段二 fetchCatalogReferenceData：SQL 引用关系 + 属性视图/画布/AI 会话 → 合并引用
// size/updated 补全(fillMissingAssetStats)移到渲染后后台执行，不再阻塞首屏。

/**
 * 阶段一：枚举 /data/assets 物理文件清单。
 * 桌面端优先本地 readdir（绕过内核 readDir 按路径互斥锁），否则回退带超时守卫的内核接口。
 */
export async function fetchCatalogFiles(onPhase?: ScanPhaseReporter): Promise<CatalogFilesResult> {
  onPhase?.({
    stage: 'files',
    label: t('catalog.phaseFiles'),
  })

  const adapter = defaultStorage.adapter as any
  if (typeof adapter.listDirEntries === 'function') {
    try {
      const files = await listDataAssetsFast('/data/assets')
      return {
        files,
        source: 'local-fs',
        dirAvailable: true,
      }
    } catch (err) {
      warn('[asset-catalog] 本地快速枚举资源目录失败，回退内核 readDir:', err)
    }
  }

  const rawFiles = await listDataAssetsRecursively('/data/assets').catch(() => null)
  let files: any[] = Array.isArray(rawFiles) ? rawFiles : []
  if (files.length === 0) {
    // 本地递归枚举失败或为空：回退内核 readDir 探测目录可用性，结果直接复用，
    // 不再对同一目录发起第二次内核枚举
    const fallbackFiles = await readDirGuarded('/data/assets').catch(() => null)
    if (!fallbackFiles || !Array.isArray(fallbackFiles)) {
      return {
        files: [],
        source: 'kernel',
        dirAvailable: false,
      }
    }
    files = fallbackFiles
  }

  const filtered = files.filter((f: any) => !isIgnoredSystemAsset(f.name) && !f.isDir)
  return {
    files: filtered,
    source: 'kernel',
    dirAvailable: true,
  }
}

/**
 * PDF 标注索引表行 → 预提取条目（file_path 即 markdown 语义）。
 * file_annotation_refs 表自带 root_id/box/path/content 列（见内核 sql/database.go 建表），
 * 必须一并取出：丢失 root_id 会让 docCount 恒为 1 且跳转定位失效（历史上只查了 block_id）。
 */
function annotationRowsToEntries(rows: any[]): PreExtractedBlockEntry[] {
  return (Array.isArray(rows) ? rows : [])
    .filter((r: any) => r && r.block_id)
    .map((r: any) =>
      toPreExtractedEntry({
        id: r.block_id,
        root_id: r.root_id || '',
        box: r.box || '',
        content: r.content || '',
        path: r.path || '',
        markdown: r.file_path || '',
      }),
    )
}

/**
 * 标注条目只有内核表中的 path（文档块路径），没有 hpath；
 * 分批反查 blocks 表补齐人类可读路径，让按文档分组能显示文档标题而非空串。
 */
async function enrichAnnotationDocPaths(entries: PreExtractedBlockEntry[]): Promise<void> {
  const rootIds = Array.from(new Set(entries.map((e) => e.root_id).filter(Boolean)))
  if (rootIds.length === 0) return

  const hpathById = new Map<string, string>()
  const chunks: string[][] = []
  for (let i = 0; i < rootIds.length; i += EXISTENCE_CHECK_CHUNK) {
    chunks.push(rootIds.slice(i, i + EXISTENCE_CHECK_CHUNK))
  }
  await mapWithConcurrency(chunks, 4, async (chunk) => {
    const quoted = chunk.map((id) => `'${escapeSqlString(id)}'`).join(',')
    try {
      const rows = await sqlGuarded(`SELECT id, hpath FROM blocks WHERE id IN (${quoted})`)
      for (const row of Array.isArray(rows) ? rows : []) {
        if (row && row.id && row.hpath) hpathById.set(String(row.id), String(row.hpath))
      }
    } catch (err) {
      warn('[asset-catalog] 补齐 PDF 标注引用的文档路径失败:', err)
    }
  })
  if (hpathById.size === 0) return
  for (const entry of entries) {
    const hpath = hpathById.get(entry.root_id)
    if (hpath) entry.hpath = hpath
  }
}

/** SQL 原始行 → 预提取条目（content 列已裁剪，展示文本由 markdown 摘要兜底） */
function blockRowsToEntries(rows: any[]): PreExtractedBlockEntry[] {
  return (Array.isArray(rows) ? rows : []).map((b: any) =>
    toPreExtractedEntry({
      ...b,
      content: b.content ?? markdownExcerpt(b.markdown || ''),
    }),
  )
}

/**
 * 采集支持源数据（属性视图、画布、AI 会话、二次编辑元数据、底图、PDF 标注引用）。
 * 均为轻量操作，全量扫描与增量校验共用；属性视图 / 画布任一失败置 degraded。
 * 返回值附带 annotationEntries（PDF 标注条目，交由装配阶段并入）。
 */
export async function fetchCatalogSupportData(): Promise<CatalogSupportDataWithAnnotations> {
  let degraded = false
  let avReferencesMap = new Map<string, BlockRef[]>()
  let canvasInventory: Awaited<ReturnType<typeof scanCanvasAssetsInventory>> | null = null
  const notebookMap = await getNotebookMap().catch(() => new Map<string, string>())
  const [annotationRefRows, reEditBlocks, originalFiles, sidecarMetadataList, agentAssets] = await Promise.all([
    sql(`SELECT block_id, root_id, box, path, content, file_path FROM file_annotation_refs LIMIT 100000`).catch(() => []),
    queryAllReEditableBlocks().catch(() => []),
    listOriginalImages().catch(() => []),
    listAllAssetMetadataFiles().catch(() => []),
    scanAgentSessionAssets().catch(() => new Set<string>()),
    resolveAttributeViewReferences(notebookMap)
      .then((m) => {
        avReferencesMap = m
      })
      .catch((err) => {
        warn('[asset-catalog] 属性视图引用解析失败，本轮引用数据标记为降级:', err)
        degraded = true
      }),
    scanCanvasAssetsInventory()
      .then((inv) => {
        canvasInventory = inv
      })
      .catch((err) => {
        warn('[asset-catalog] 画布资源扫描失败，本轮引用数据标记为降级:', err)
        degraded = true
      }),
  ]) as [any[], any[], any[], any[], Set<string>, void, void]

  // 自动平滑向后迁移：将存在于块 IAL 但尚未落盘 Sidecar 的元数据自动持久化到 Sidecar
  if (reEditBlocks && reEditBlocks.length > 0) {
    const existingSidecarNames = new Set(sidecarMetadataList.map((s) => s.assetName))
    for (const item of reEditBlocks) {
      const assetName = item.metadata.renderedAssetName
      if (assetName && !existingSidecarNames.has(assetName)) {
        try {
          await saveAssetMetadataFile(assetName, item.metadata)
          existingSidecarNames.add(assetName)
          sidecarMetadataList.push({
            assetName,
            metadata: item.metadata,
          })
          log(`[asset-catalog] 成功将块 ${item.blockId} 中的历史二次编辑元数据迁移至 Sidecar: ${assetName}.json`)
        } catch (migErr) {
          warn(`[asset-catalog] 迁移块 ${item.blockId} 元数据至 Sidecar 失败:`, migErr)
        }
      }
    }
  }

  const annotationEntries = annotationRowsToEntries(annotationRefRows)
  await enrichAnnotationDocPaths(annotationEntries)

  return {
    reEditBlocks,
    originalFiles,
    sidecarMetadataList,
    avReferencesMap,
    agentAssets,
    canvasInventory,
    notebookMap,
    degraded,
    annotationEntries,
  }
}

/**
 * 全量采集主引用块（大 SQL，带超时守卫）并预提取为条目。
 * 说明：主查询刻意不取 content 列 —— content 与 markdown 高度重复，裁掉后大库上
 * 传输体积近乎减半（实测 79MB → 约 50MB），展示文本由 markdownExcerpt 兜底。
 */
export async function fetchAllReferencingBlockEntries(): Promise<{ entries: PreExtractedBlockEntry[], degraded: boolean }> {
  let degraded = false
  let rows: any[] = []
  try {
    const result = await sqlGuarded(`SELECT id, root_id, box, markdown, path, hpath, ial FROM blocks WHERE markdown LIKE '%assets/%' OR ial LIKE '%assets/%' LIMIT 1000000`)
    if (result === null) {
      degraded = true
    } else {
      rows = result
    }
  } catch (err) {
    warn('[asset-catalog] 引用主 SQL 查询失败，本轮引用数据标记为降级:', err)
    degraded = true
  }
  return {
    entries: blockRowsToEntries(rows),
    degraded,
  }
}

/**
 * 阶段二：采集全部引用关系数据（SQL 块引用、属性视图、画布、AI 会话、二次编辑元数据、底图）。
 * 与阶段一并行启动时可让内核 SQL 在首屏渲染期间后台执行。
 */
export async function fetchCatalogReferenceData(onPhase?: ScanPhaseReporter): Promise<CatalogReferenceData> {
  onPhase?.({
    stage: 'refs',
    label: t('catalog.phaseRefs'),
  })

  const [support, blockResult] = await Promise.all([
    fetchCatalogSupportData(),
    fetchAllReferencingBlockEntries(),
  ])

  return {
    entries: [...blockResult.entries, ...support.annotationEntries],
    reEditBlocks: support.reEditBlocks,
    originalFiles: support.originalFiles,
    sidecarMetadataList: support.sidecarMetadataList,
    avReferencesMap: support.avReferencesMap,
    agentAssets: support.agentAssets,
    canvasInventory: support.canvasInventory,
    notebookMap: support.notebookMap,
    degraded: support.degraded || blockResult.degraded,
  }
}

// **************************************** 增量校验 ****************************************

export interface CatalogBlockDelta {
  /** 新增或内容变化的块条目（已重新提取，直接替换旧条目） */
  upserted: PreExtractedBlockEntry[]
  /** 已消失的块 ID（含被编辑为不再引用任何资源的块） */
  removedIds: string[]
}

// 块 ID 分片单批数量与 siyuan-block 的存在性核查共用同一常量，避免魔法数字两处漂移
const EXISTENCE_CHECK_CHUNK = BLOCK_EXISTENCE_CHUNK

/**
 * 增量块引用校验：三路查询补齐上次扫描后的全部引用增删。
 *
 * 1) `updated >= 水位线`（不带 LIKE）：抓回所有近期变更块的完整行——
 *    无论引用是新增还是被删掉，块 updated 都会变化，因此增删两个方向都完备；
 * 2) `ial LIKE '%assets/%'` 全量（结果集小）：思源内核 setBlockAttrs 不更新 updated
 *    （见 kernel/model/blockial.go），属性携带的引用（文档题头图等）只有这条路能抓到；
 *    该查询幂等，未变化的块重提取后替换旧条目无副作用；
 * 3) 快照内全部引用块 ID 的存在性核查（PK 索引分片查询）：块删除不留 updated 痕迹。
 *
 * 查询 1/2 内核侧仍是全表扫描（blocks 无 updated 索引），但结果集从 10 万行降到
 * 近期变更量级，序列化/传输/解析成本近乎归零。
 */
export async function fetchCatalogBlockDelta(
  snapshotEntries: Map<string, PreExtractedBlockEntry>,
  watermark: string,
): Promise<CatalogBlockDelta> {
  const changedById = new Map<string, any>()

  const [updatedRows, ialRows] = await Promise.all([
    sqlGuarded(`SELECT id, root_id, box, markdown, path, hpath, ial FROM blocks WHERE updated >= '${watermark}' LIMIT 1000000`),
    sqlGuarded(`SELECT id, root_id, box, markdown, path, hpath, ial FROM blocks WHERE ial LIKE '%assets/%' LIMIT 1000000`),
  ])

  // 与 fetchAllReferencingBlockEntries 的 degraded 口径不同：增量校验失败必须整体中止，
  // 静默当作空结果会照常推进水位线，导致这批变更永久错过
  if (!Array.isArray(updatedRows) || !Array.isArray(ialRows)) {
    throw new TypeError(t('errors.deltaMainSqlFailed'))
  }
  for (const row of updatedRows) {
    if (row && row.id) changedById.set(String(row.id), row)
  }
  for (const row of ialRows) {
    if (row && row.id) changedById.set(String(row.id), row)
  }

  const upserted: PreExtractedBlockEntry[] = []
  const removedIdSet = new Set<string>()
  for (const row of changedById.values()) {
    const entry = toPreExtractedEntry({
      ...row,
      content: row.content ?? markdownExcerpt(row.markdown || ''),
    })
    if (entry.rawAssetNames.length === 0) {
      // 块已不再引用任何资源：从条目集中移除其历史贡献
      removedIdSet.add(entry.id)
    } else {
      upserted.push(entry)
    }
  }

  // 存在性核查：仅快照中已有的条目需要检查（upserted 刚刚查到必然存在）
  const idsToCheck = Array.from(snapshotEntries.keys())
  const found = new Set<string>()
  const chunks: string[][] = []
  for (let i = 0; i < idsToCheck.length; i += EXISTENCE_CHECK_CHUNK) {
    chunks.push(idsToCheck.slice(i, i + EXISTENCE_CHECK_CHUNK))
  }
  // 任一分片查询失败都视为本轮校验失败：查询失败绝不等于"块不存在"，
  // 否则仍然存在的引用条目会被整体删除并随快照持久化，进而误开放清理/删除操作
  let chunkFailed = false
  await mapWithConcurrency(chunks, 4, async (chunk) => {
    const quoted = chunk.map((id) => `'${escapeSqlString(id)}'`).join(',')
    const rows = await sqlGuarded(`SELECT id FROM blocks WHERE id IN (${quoted})`)
    if (!Array.isArray(rows)) {
      chunkFailed = true
      return
    }
    for (const row of rows) {
      if (row && row.id) found.add(String(row.id))
    }
  }, {
    onError: () => {
      chunkFailed = true
    },
  })
  if (chunkFailed) {
    throw new Error(t('errors.deltaExistenceCheckFailed'))
  }
  for (const id of idsToCheck) {
    if (!found.has(id)) removedIdSet.add(id)
  }

  return {
    upserted,
    removedIds: Array.from(removedIdSet),
  }
}

/**
 * 将增量差异应用到条目集（就地修改并返回同一 Map）
 */
export function applyCatalogBlockDelta(
  entries: Map<string, PreExtractedBlockEntry>,
  delta: CatalogBlockDelta,
): Map<string, PreExtractedBlockEntry> {
  for (const id of delta.removedIds) {
    entries.delete(id)
  }
  for (const entry of delta.upserted) {
    entries.set(entry.id, entry)
  }
  return entries
}

// **************************************** 库存缓存 ****************************************

/** 缓存有效期：覆盖"重开标签页/刷新插件"等短间隔重复加载；所有写入路径会显式失效 */
export const CATALOG_CACHE_TTL_MS = 90_000

let catalogCache: { at: number, inventory: CatalogInventory } | null = null

export function getCachedCatalogInventory(): CatalogInventory | null {
  if (!catalogCache) return null
  if (Date.now() - catalogCache.at > CATALOG_CACHE_TTL_MS) {
    catalogCache = null
    return null
  }
  return catalogCache.inventory
}

export function setCachedCatalogInventory(inventory: CatalogInventory): void {
  catalogCache = {
    at: Date.now(),
    inventory,
  }
}

/** 任何资源写入（删除/重命名/编辑/去重合并）后必须调用，避免读到脏缓存 */
export function invalidateCatalogCache(): void {
  catalogCache = null
}

// **************************************** 渲染后 stat 补全 ****************************************

export interface StatFillHooks {
  onProgress?: (done: number, total: number) => void
  /** 每累计 batchSize 次有效更新回调一次，供 UI 分批刷新列表 */
  onBatch?: (updatedCount: number) => void
}

export interface StatFillResult {
  /** 成功补全 size/updated 的资源数 */
  updated: number
  /** true 表示环境不支持远程 stat（HTTP HEAD 404），已整体跳过避免数万次无效请求 */
  skipped: boolean
}

/**
 * 后台并发补全缺失的 size/updated。
 *
 * - 桌面端：adapter.statAsync（fs.promises.stat）+ 并发池，既不冻结渲染进程又能
 *   用并发掩盖单次 stat 的过滤驱动延迟（实测串行 98k 次约 8 分钟，并发 32 可压到分钟内）。
 * - 浏览器端：HEAD 探测一次，若内核 /assets/* 不支持 HEAD（GET-only 路由返回 404）
 *   则整体跳过——此前会白发 9.8 万次 404 请求，耗时一分钟且 size 依旧为 0。
 */
export async function fillMissingAssetStats(
  assets: AssetInfo[],
  hooks: StatFillHooks = {},
  concurrency: number = 32,
): Promise<StatFillResult> {
  const targets = assets.filter((a) => !a.isOriginal && !a.isMissing && (a.size === 0 || !a.updated))
  if (targets.length === 0) {
    return {
      updated: 0,
      skipped: false,
    }
  }

  // 体积大头优先：视频/音频/文档/压缩包等非图片资源数量极少（通常几百个）但
  // 占据绝大部分体积，先补全它们能让分类体积统计在数秒内逼近真值；
  // 数万张图片随后批量补齐。Array.sort 稳定，组内保持原序。
  targets.sort((a, b) => {
    const aIsBulk = isImageAsset(a.name) ? 1 : 0
    const bIsBulk = isImageAsset(b.name) ? 1 : 0
    return aIsBulk - bIsBulk
  })

  const adapter = defaultStorage.adapter as any
  const statOne = async (asset: AssetInfo) => {
    const path = asset.isCanvasAsset && asset.canvasAssetStoragePath
      ? asset.canvasAssetStoragePath
      : `/data/assets/${asset.name}`
    if (typeof adapter.statAsync === 'function') {
      return adapter.statAsync(path)
    }
    return defaultStorage.statAsset(asset.name)
  }

  // HTTP 模式探测：HEAD 是否被内核支持
  if (typeof adapter.statAsync !== 'function') {
    const probe = await defaultStorage.statAsset(targets[0].name).catch(() => null)
    if (!probe) {
      warn(`[asset-catalog] 当前环境 stat 不可用（HEAD 未支持），跳过 ${targets.length} 个资源的 size 补全`)
      return {
        updated: 0,
        skipped: true,
      }
    }
  }

  let updated = 0
  // UI 刷新按时间节流而非按条数：98k 资源若每 400 条刷一次列表（245 次 × 全量
  // 重算），数万毫秒级的主线程占用会把界面彻底冻结并饿死 stat 回调本身。
  const BATCH_MIN_INTERVAL_MS = 1200
  const PROGRESS_MIN_INTERVAL_MS = 500
  let lastBatchAt = 0
  let lastProgressAt = 0
  await mapWithConcurrency(targets, concurrency, async (asset) => {
    try {
      const st = await statOne(asset)
      if (st) {
        let changed = false
        if (asset.size === 0 && st.size > 0) {
          asset.size = st.size
          changed = true
        }
        if (!asset.updated && st.updated) {
          asset.updated = asset.isCanvasAsset
            ? resolveCanvasAssetTimestamp(asset.name, st.updated)
            : st.updated
          changed = true
        }
        if (changed) {
          updated++
          const now = Date.now()
          if (now - lastBatchAt >= BATCH_MIN_INTERVAL_MS) {
            lastBatchAt = now
            hooks.onBatch?.(updated)
          }
        }
      }
    } catch (e) {}
  }, {
    onProgress: (done, total) => {
      const now = Date.now()
      if (done === total || now - lastProgressAt >= PROGRESS_MIN_INTERVAL_MS) {
        lastProgressAt = now
        hooks.onProgress?.(done, total)
      }
    },
    onError: (err) => warn('[asset-catalog] 后台补全 stat 失败:', err),
  })

  // 收尾必发一次，保证最终状态（含最后一个不满节流间隔的批次）一定上屏。
  // onProgress 不必再显式补发：池内最后一条 done===total 已透传。
  if (updated > 0) hooks.onBatch?.(updated)
  return {
    updated,
    skipped: false,
  }
}
