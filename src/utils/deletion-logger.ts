import type { IAffectedViewCell } from './attribute-view'
import type { SettingsHostPlugin } from './plugin-settings'
import type { IBlockAnchor } from './rollback-anchor'
import {
  log,
  warn,
} from './logger'

import { usePlugin } from './plugin-context'

export type DeletionActionType =
  | 'deduplicate'
  | 'orphan-cleanup'
  | 'orphan-original-cleanup'
  | 'single-delete'
  | 'batch-delete'

export type DeleteDestination = 'os-trash' | 'permanent'

export interface IDeletedItemRecord {
  fileName: string
  originalRelativePath: string
  size: number
  canonicalName?: string
  /** 受影响块及其删除前的位置锚点（真兄弟与两级序号，见 rollback-anchor） */
  affectedBlocks?: IBlockAnchor[]
  /** 去重合并：被改写的数据库单元格快照，用于按单元格精确逆向还原 */
  affectedViews?: IAffectedViewCell[]
  /** 轻量 WebP 缩略图 DataURL（供被删后悬浮预览） */
  thumbnail?: string
  /** 受影响块在删除前的原始 Markdown 片段快照，按 blockId 映射 */
  originalMarkdownSnippets?: Record<string, string>
  /** 受影响块在改写前的原始属性值快照（仅记录被改写的属性），按 blockId 映射 */
  originalIalSnapshots?: Record<string, Record<string, string>>
  /** 该条目的物理删除/安全复核未成功完成（引用可能已被改写，仍需保留回退记录） */
  partialFailure?: boolean
  /** 部分失败的原因描述，便于日志排查 */
  failureReason?: string
}

export interface IRollbackReport {
  restoredBlocksCount: number
  skippedBlocksCount: number
  failedBlocksCount: number
  /** 位置降级的块数：原相邻块已漂移，按近似位置再锚定还原（历史批次无此字段） */
  degradedPositionCount?: number
  /** 去重回退：按替换前快照整段精确还原的块数 */
  exactRestoredCount?: number
  /** 去重回退：值已被改动、按出现处数限量还原的处数（块 / 属性 / 数据库单元格合计） */
  approximateRestoredCount?: number
  /** 去重回退：还原的块属性（IAL，如题头图 title-img）引用处数 */
  restoredIalCount?: number
  /** 去重回退：还原的数据库单元格字段处数 */
  restoredViewCellsCount?: number
  /** 去重回退：跳过未改动的数据库单元格字段处数（单元格已消失或已不再引用主图） */
  skippedViewCellsCount?: number
}

export interface IDeletionBatch {
  id: string
  timestamp: number
  actionType: DeletionActionType
  destination: DeleteDestination
  items: IDeletedItemRecord[]
  freedBytes: number
  canRollback: boolean
  isRolledBack: boolean
  rolledBackAt?: number
  rollbackReport?: IRollbackReport
}

/**
 * 汇总单条删除记录关联的文档 ID（root_id 优先，缺失回退块 id，Set 去重）。
 * 删除历史弹窗与卡片的跳转、标题拉取共用同一收集口径。
 */
export function collectAffectedDocIds(blocks: IBlockAnchor[] | undefined | null): string[] {
  if (!blocks || blocks.length === 0) return []
  const docIds = new Set<string>()
  for (const ref of blocks) {
    const docId = ref.root_id || ref.id
    if (docId) docIds.add(docId)
  }
  return Array.from(docIds)
}

export const DELETION_HISTORY_FILE = 'deletion-history.json'
export const DELETION_HISTORY_STORAGE_KEY = 'siyuan_assets_deletion_history'
export const DELETION_LIMIT_STORAGE_KEY = 'siyuan_assets_deletion_history_limit'
export const DEFAULT_HISTORY_LIMIT = 10
export const MAX_HISTORY_LIMIT = 100
export const MIN_HISTORY_LIMIT = 0

/**
 * 校验并约束历史保留上限在 [0, 100] 范围内
 */
export function sanitizeHistoryLimit(limit: any): number {
  const num = Number.parseInt(limit, 10)
  if (Number.isNaN(num)) return DEFAULT_HISTORY_LIMIT
  if (num < MIN_HISTORY_LIMIT) return MIN_HISTORY_LIMIT
  if (num > MAX_HISTORY_LIMIT) return MAX_HISTORY_LIMIT
  return num
}

/** usePlugin() 返回的思源基类 Plugin 无 settings 字段；本插件配置包见 plugin-settings.ts */
type PluginWithSettings = SettingsHostPlugin & {
  loadData?: (cdPath?: string) => Promise<any>
}

/**
 * 获取历史保留上限 N（0~100，默认 10）
 */
export async function getDeletionHistoryLimit(): Promise<number> {
  try {
    const plugin = usePlugin() as unknown as PluginWithSettings | null
    if (plugin?.settings?.deletionHistoryLimit !== undefined) {
      return sanitizeHistoryLimit(plugin.settings.deletionHistoryLimit)
    }
    if (plugin && typeof plugin.loadData === 'function') {
      const savedConfig = await plugin.loadData('config.json')
      if (savedConfig) {
        const parsed = typeof savedConfig === 'string' ? JSON.parse(savedConfig) : savedConfig
        if (parsed && parsed.deletionHistoryLimit !== undefined) {
          return sanitizeHistoryLimit(parsed.deletionHistoryLimit)
        }
      }
    }
  } catch (e) {
    warn('[deletion-logger] 读取插件配置 deletionHistoryLimit 失败:', e)
  }

  if (typeof localStorage !== 'undefined') {
    const local = localStorage.getItem(DELETION_LIMIT_STORAGE_KEY)
    if (local !== null) {
      return sanitizeHistoryLimit(local)
    }
  }

  return DEFAULT_HISTORY_LIMIT
}

/**
 * 历史文件读改写串行化队列。
 *
 * recordDeletionBatch / updateBatchStatus / setDeletionHistoryLimit 的裁剪
 * 都是 getDeletionHistory → 修改 → saveHistoryList 的读改写；并发执行时
 * 后写者会整体覆盖先写者的变更（丢失新批次或丢失回滚标记）。这里用
 * promise 链把所有写入操作强制串行化（不重试、不吞调用方错误）。
 */
let historyWriteQueue: Promise<unknown> = Promise.resolve()

function serializeHistoryWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = historyWriteQueue.then(task, task)
  historyWriteQueue = run.catch(() => {})
  return run
}

/**
 * 设置历史保留上限 N
 */
export function setDeletionHistoryLimit(limit: number): Promise<number> {
  return serializeHistoryWrite(() => setDeletionHistoryLimitInternal(limit))
}

async function setDeletionHistoryLimitInternal(limit: number): Promise<number> {
  const safeLimit = sanitizeHistoryLimit(limit)
  try {
    const plugin = usePlugin() as unknown as PluginWithSettings | null
    if (plugin) {
      if (!plugin.settings) {
        // 极端兜底：settings 缺失时只写入本次要改的字段，不臆造其余默认值——
        // 此前在此硬编码的 promptOnDeleteOriginal/openInTab/imageEditorTools 等
        // 与 index.ts 的真实默认值互相矛盾（尤其 imageEditorTools: [] 会让编辑器无工具可用）
        plugin.settings = { deletionHistoryLimit: safeLimit } as PluginWithSettings['settings']
      }
      plugin.settings.deletionHistoryLimit = safeLimit
      if (typeof plugin.saveData === 'function') {
        await plugin.saveData('config.json', plugin.settings)
      }
    }
  } catch (e) {
    warn('[deletion-logger] 保存插件配置 deletionHistoryLimit 失败:', e)
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DELETION_LIMIT_STORAGE_KEY, safeLimit.toString())
    } catch (e) {}
  }

  // 立即根据新上限裁剪现有历史记录
  const history = await getDeletionHistory()
  if (safeLimit === 0) {
    if (history.length > 0) {
      await saveHistoryList([])
    }
  } else if (history.length > safeLimit) {
    await saveHistoryList(history.slice(0, safeLimit))
  }

  return safeLimit
}

/**
 * 从持久化存储中读取完整删除历史列表
 */
export async function getDeletionHistory(): Promise<IDeletionBatch[]> {
  try {
    const plugin = usePlugin()
    if (plugin && typeof plugin.loadData === 'function') {
      const data = await plugin.loadData(DELETION_HISTORY_FILE)
      if (data) {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data
        if (Array.isArray(parsed)) {
          return parsed as IDeletionBatch[]
        }
      }
    }
  } catch (e) {
    warn('[deletion-logger] plugin.loadData 读取历史失败:', e)
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const item = localStorage.getItem(DELETION_HISTORY_STORAGE_KEY)
      if (item) {
        const parsed = JSON.parse(item)
        if (Array.isArray(parsed)) {
          return parsed as IDeletionBatch[]
        }
      }
    } catch (e) {}
  }

  return []
}

/**
 * 保存删除历史记录到持久化存储
 */
async function saveHistoryList(history: IDeletionBatch[]): Promise<boolean> {
  try {
    const plugin = usePlugin()
    if (plugin && typeof plugin.saveData === 'function') {
      await plugin.saveData(DELETION_HISTORY_FILE, history)
      return true
    }
  } catch (e) {
    warn('[deletion-logger] plugin.saveData 保存历史失败:', e)
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DELETION_HISTORY_STORAGE_KEY, JSON.stringify(history))
      return true
    } catch (e) {}
  }

  return false
}

/**
 * 清空所有删除历史记录
 */
export async function clearDeletionHistory(): Promise<boolean> {
  return serializeHistoryWrite(async () => {
    try {
      const plugin = usePlugin()
      if (plugin && typeof plugin.removeData === 'function') {
        await plugin.removeData(DELETION_HISTORY_FILE)
      }
    } catch (e) {}

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(DELETION_HISTORY_STORAGE_KEY)
      } catch (e) {}
    }

    return true
  })
}

/**
 * 记录新的删除操作批次（自动维护 FIFO 与 0~100 限制）
 * @returns 若 limit=0 则返回 null；否则返回新建的批次对象
 */
export function recordDeletionBatch(
  batchData: Omit<IDeletionBatch, 'id' | 'timestamp' | 'isRolledBack'>,
): Promise<IDeletionBatch | null> {
  return serializeHistoryWrite(() => recordDeletionBatchInternal(batchData))
}

async function recordDeletionBatchInternal(
  batchData: Omit<IDeletionBatch, 'id' | 'timestamp' | 'isRolledBack'>,
): Promise<IDeletionBatch | null> {
  const limit = await getDeletionHistoryLimit()
  if (limit <= 0) {
    log('[deletion-logger] 历史保留容量为 0，跳过记录历史日志')
    return null
  }

  const newBatch: IDeletionBatch = {
    ...batchData,
    id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    isRolledBack: false,
  }

  const history = await getDeletionHistory()
  // 最新批次置于列表顶端
  const updatedHistory = [newBatch, ...history]

  // 严格裁剪至上限
  if (updatedHistory.length > limit) {
    updatedHistory.length = limit
  }

  await saveHistoryList(updatedHistory)
  log(`[deletion-logger] 成功记录批次 ${newBatch.id} (${newBatch.actionType})，当前保留条数: ${updatedHistory.length}/${limit}`)
  return newBatch
}

/**
 * 更新指定批次的状态信息（如标记已回退）
 */
export function updateBatchStatus(
  batchId: string,
  updates: Partial<IDeletionBatch>,
): Promise<boolean> {
  return serializeHistoryWrite(() => updateBatchStatusInternal(batchId, updates))
}

async function updateBatchStatusInternal(
  batchId: string,
  updates: Partial<IDeletionBatch>,
): Promise<boolean> {
  const history = await getDeletionHistory()
  const index = history.findIndex((b) => b.id === batchId)
  if (index === -1) {
    warn(`[deletion-logger] 找不到待更新的批次: ${batchId}`)
    return false
  }

  history[index] = {
    ...history[index],
    ...updates,
  }

  return saveHistoryList(history)
}
