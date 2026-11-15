import type { IAssetReEditMetadata } from "../types/reedit"
import { t } from "@/i18n"
import {
  deleteBlock,
  flushTransaction,
  getBlockAttrs,
  getBlockKramdown,
  setBlockAttrs,
  sql,
  sqlGuarded,
  updateBlock,
} from "../api"
import {
  extractAssetNamesFromMarkdown,
  makeAssetInChecker,
  removeAssetFromMarkdown,
  replaceAssetInMarkdown,
} from "./asset-markdown"
import { BlockRef } from "./asset-model"
import {
  removeAssetFromAttributeViews,
  replaceAssetInAttributeViews,
} from "./attribute-view"
import { mapWithConcurrency } from "./concurrency"
import {
  error,
  log,
  warn,
} from "./logger"
import {
  decodeHtmlEntities,
  deserializeReEditMetadata,
  serializeReEditMetadata,
} from "./reedit-data"

/** 思源图像块二次编辑自定义属性名称 */
export const CUSTOM_ATTR_REEDIT = "custom-asset-reedit"

export interface ReplaceAssetOptions {
  /** 是否自动同步更新相关块 custom-asset-reedit 属性中的 renderedAssetName（适用于重命名场景） */
  updateReEditMeta?: boolean
  /** 如果提供全新的二次编辑元数据，将原子写入到所有受影响的块（适用于保存新编辑或去重合并） */
  newReEditMetadata?: IAssetReEditMetadata
  /** 额外的目标块 ID 集合（例如当前正在编辑但可能尚未建立 Markdown 引用的块 ID） */
  additionalBlockIds?: string[]
  /**
   * 采集替换前的原始快照（供逆向回退精确还原）。
   * 复用本函数已有的实时读取，不额外查库。
   */
  captureSnapshots?: {
    /** blockId -> 替换前的原始 markdown */
    markdown?: Record<string, string>
    /** blockId -> 替换前的原始属性值（仅记录会被改写的属性） */
    attrs?: Record<string, Record<string, string>>
  }
}

/**
 * 实时从思源 SQLite 数据库中查询当前所有引用指定资产的文档块与根块
 * 支持原始名称与 URI 编码名称，防止读取到过期的持久化缓存导致漏替
 */
export async function queryCurrentAssetBlockReferences(assetName: string): Promise<BlockRef[]> {
  if (!assetName) return []
  const refs: BlockRef[] = []
  const encodedName = encodeURIComponent(assetName)

  try {
    const safeOld = assetName.replace(/'/g, "''")
    const safeEnc = encodedName.replace(/'/g, "''")

    const query = `
      SELECT id, root_id, box, content, markdown, path, hpath, ial 
      FROM blocks 
      WHERE markdown LIKE '%assets/${safeOld}%' 
         OR markdown LIKE '%assets/${safeEnc}%' 
         OR ial LIKE '%assets/${safeOld}%' 
         OR ial LIKE '%assets/${safeEnc}%'
      LIMIT 100000
    `
    const rows = await sql(query)
    if (Array.isArray(rows)) {
      for (const row of rows) {
        refs.push({
          id: row.id,
          root_id: row.root_id,
          box: row.box,
          content: row.content,
          markdown: row.markdown,
          path: row.path,
          hpath: row.hpath,
          readablePath: row.hpath || row.path,
        })
      }
    }
  } catch (err) {
    warn(`[siyuan-block] 实时查询资产 [${assetName}] 引用块失败:`, err)
  }

  return refs
}

/** 静默触发内核事务落盘：失败只告警不中断（flush 失败不应影响替换/删除主流程与复核结论） */
async function flushQuietly(label: string): Promise<void> {
  try {
    await flushTransaction()
  } catch (flushErr) {
    warn(`[siyuan-block] ${label} flushTransaction 失败:`, flushErr)
  }
}

/**
 * 单块引用替换：重查最新内容 → kramdown 实时兜底 → 快照采集 → 正文与 IAL 替换。
 * 从 replaceAssetInBlocks 拆出的单块处理单元（两处隐性契约：
 * 块查不到时强制走属性清理的非常规条件、快照仅在内容非空时记录——原样保留）。
 */
async function replaceSingleBlockRef(
  ref: BlockRef,
  oldAssetName: string,
  newAssetName: string,
  hasAssetIn: (text: string) => boolean,
  options?: ReplaceAssetOptions,
): Promise<void> {
  // 重新获取最新的 markdown 与 ial，防止并发修改导致丢失
  const blocks = await sql(`SELECT id, markdown, ial FROM blocks WHERE id = '${escapeSqlString(ref.id)}'`)
  let currentMarkdown = blocks && blocks.length > 0 ? (blocks[0].markdown || "") : ""
  const currentIal = blocks && blocks.length > 0 ? (blocks[0].ial || "") : ""

  // 关键保底机制：若 SQLite blocks 表中未查到该块，或 markdown 中未包含旧资源名（可能是内核异步索引时延），
  // 穿透调用内核实时内存 AST 接口 getBlockKramdown 获取真实的最新内容
  if (!hasAssetIn(currentMarkdown)) {
    try {
      const kramdownRes = await getBlockKramdown(ref.id)
      if (kramdownRes?.kramdown && hasAssetIn(kramdownRes.kramdown)) {
        currentMarkdown = kramdownRes.kramdown
      }
    } catch (kramErr) {
      warn(`[siyuan-block] 获取块 ${ref.id} 实时 kramdown 失败:`, kramErr)
    }
  }

  if (!(currentMarkdown || currentIal || !blocks || blocks.length === 0)) {
    return
  }

  // 0. 采集替换前的原始快照：逆向回退要区分"合并确实改过的引用"与"本来就在的同名引用"，
  //    没有快照就只能按名全局反替换，会误伤后者
  if (options?.captureSnapshots?.markdown && ref.id && currentMarkdown) {
    options.captureSnapshots.markdown[ref.id] = currentMarkdown
  }

  // 1. 替换正文 Markdown 中的引用（兼容普通与 URI 编码路径）
  if (hasAssetIn(currentMarkdown)) {
    const newMarkdown = replaceAssetInMarkdown(currentMarkdown, oldAssetName, newAssetName)
    const updateRes = await updateBlock("markdown", newMarkdown, ref.id)
    if (updateRes === null) {
      throw new Error(t('errors.replaceMarkdownFailed', { id: ref.id }))
    }
    log(`[siyuan-block] 成功更新块 ${ref.id} 正文中的资源引用: ${oldAssetName} -> ${newAssetName}`)
  }

  // 2. 检查并替换块属性 IAL 中的引用（如文档题头图 title-img、custom-data-assets 等）。
  //    块在 SQLite 中查不到时强制进入属性清理（!blocks 兜底条件），防止漏改仅在 IAL 中存在的引用
  const hasIalOld = hasAssetIn(currentIal)
  if (hasIalOld || (!hasAssetIn(currentMarkdown) && !currentMarkdown)) {
    try {
      const attrs = await getBlockAttrs(ref.id)
      if (attrs && typeof attrs === 'object') {
        let attrChanged = false
        const updatedAttrs: { [key: string]: string } = {}

        for (const [k, v] of Object.entries(attrs)) {
          if (typeof v === 'string' && hasAssetIn(v)) {
            updatedAttrs[k] = replaceAssetInMarkdown(v, oldAssetName, newAssetName)
            attrChanged = true
          }
        }

        if (attrChanged) {
          // 采集属性快照（仅记录会被改写的属性）
          if (options?.captureSnapshots?.attrs && ref.id) {
            const snapshot: Record<string, string> = {}
            for (const key of Object.keys(updatedAttrs)) {
              snapshot[key] = attrs[key]
            }
            options.captureSnapshots.attrs[ref.id] = snapshot
          }

          const setRes = await setBlockAttrs(ref.id, updatedAttrs)
          if (setRes === null) {
            throw new Error(t('errors.updateAttrsFailed', { id: ref.id }))
          }
          log(`[siyuan-block] 成功更新块 ${ref.id} 属性中的资源引用: ${oldAssetName} -> ${newAssetName}`)
        }
      }
    } catch (attrErr) {
      error(`[siyuan-block] 获取或更新块 ${ref.id} 属性失败:`, attrErr)
      throw attrErr
    }
  }
}

/**
 * 重命名后原子维护受影响块的二次编辑元数据（从 replaceAssetInBlocks 拆出）。
 * 传入全新元数据时整体写入；否则仅改写 renderedAssetName 匹配旧名的存量元数据。
 */
async function syncReEditMetadataAfterReplace(
  affectedBlockIds: Set<string>,
  oldAssetName: string,
  newAssetName: string,
  options?: ReplaceAssetOptions,
): Promise<void> {
  if (affectedBlockIds.size === 0) return

  if (options?.newReEditMetadata) {
    for (const bId of affectedBlockIds) {
      await setImageBlockReEditData(bId, options.newReEditMetadata)
    }
  } else if (options?.updateReEditMeta) {
    for (const bId of affectedBlockIds) {
      try {
        const meta = await getImageBlockReEditData(bId)
        if (meta && (meta.renderedAssetName === oldAssetName || !meta.renderedAssetName)) {
          meta.renderedAssetName = newAssetName
          meta.updatedAt = Date.now()
          await setImageBlockReEditData(bId, meta)
        }
      } catch (attrErr) {
        warn(`[siyuan-block] 重命名更新块 ${bId} 二次编辑属性失败:`, attrErr)
      }
    }
  }
}

/**
 * 替换给定 Block 集合中的资源引用，并原子同步维护二次编辑元数据与块属性（如封面图 title-img）
 * @param references 涉及该资源的所有 Block 引用信息
 * @param oldAssetName 旧资源名称（如 123.png）
 * @param newAssetName 新资源名称（如 123_edited.png）
 * @param options 可选原子同步配置
 */
export async function replaceAssetInBlocks(
  references: BlockRef[],
  oldAssetName: string,
  newAssetName: string,
  options?: ReplaceAssetOptions,
): Promise<void> {
  const affectedBlockIds = new Set<string>()
  const hasAssetIn = makeAssetInChecker(oldAssetName)

  for (const ref of references) {
    if (ref.id) {
      affectedBlockIds.add(ref.id)
    }
    await replaceSingleBlockRef(ref, oldAssetName, newAssetName, hasAssetIn, options)
  }

  if (options?.additionalBlockIds) {
    for (const bId of options.additionalBlockIds) {
      if (bId) affectedBlockIds.add(bId)
    }
  }

  // 原子维护二次编辑元数据
  await syncReEditMetadataAfterReplace(affectedBlockIds, oldAssetName, newAssetName, options)

  // 同步原子更新属性视图 (Attribute View) 中的资源引用
  try {
    await replaceAssetInAttributeViews(oldAssetName, newAssetName)
  } catch (avErr) {
    warn(`[siyuan-block] 同步更新属性视图资源 ${oldAssetName} -> ${newAssetName} 失败:`, avErr)
    throw avErr
  }

  // 主动触发思源内核将待落盘内存事务与 SQLite 异步队列同步写入数据库
  await flushQuietly('replaceAssetInBlocks')
}

/** 块 ID 分片 IN 查询单批数量（ID 均为内核安全字符集；asset-catalog 的存在性核查共用此值） */
export const BLOCK_EXISTENCE_CHUNK = 900

/**
 * 批量核查块 ID 在内核 blocks 表中的存在性，返回实际存在的 id 集合。
 * 用于跳转前校验：引用是扫描时刻的缓存，块可能已被删除或属于伪引用，
 * openTab 本身不校验目标存在性，直接打开会得到"已在后台打开"的假成功提示。
 */
export async function filterExistingBlockIds(ids: Array<string | undefined | null>): Promise<Set<string>> {
  const candidates = Array.from(new Set((ids || []).filter((id): id is string => Boolean(id))))
  const found = new Set<string>()
  if (candidates.length === 0) return found

  const chunks: string[][] = []
  for (let i = 0; i < candidates.length; i += BLOCK_EXISTENCE_CHUNK) {
    chunks.push(candidates.slice(i, i + BLOCK_EXISTENCE_CHUNK))
  }
  await mapWithConcurrency(chunks, 4, async (chunk) => {
    const quoted = chunk.map((id) => `'${escapeSqlString(id)}'`).join(',')
    try {
      const rows = await sql(`SELECT id FROM blocks WHERE id IN (${quoted})`)
      for (const row of Array.isArray(rows) ? rows : []) {
        if (row && row.id) found.add(String(row.id))
      }
    } catch (err) {
      warn(`[siyuan-block] 核查块存在性失败（按不存在处理）:`, err)
    }
  })
  return found
}

/**
 * 判断引用是否为"非普通文档块"的伪引用（画布 / 独立数据库占位）。
 * 这类 id 不存在于 blocks 表，无法按块清理：画布引用由确认弹窗如实提示，
 * 独立数据库引用由 removeAssetFromAttributeViews 清理。
 */
/**
 * SQL 字符串字面量转义（单引号翻倍）。全库口径统一：
 * 此前只有 LIKE 查询处转义、块 id 直接插值——同一文件两套口径并存。
 * 块 id 虽由内核生成（现实中不含引号），但防御性转义成本为零。
 */
export function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''")
}

function isPseudoReference(ref: BlockRef): boolean {
  if (!ref || !ref.id) return false
  if (ref.id.startsWith('canvas:')) return true
  return ref.id.startsWith('av-') && ref.id === ref.root_id
}

/**
 * 采集删除前各引用块上携带该资源引用的属性（IAL）快照，供删除回退整值还原。
 * 仅记录会被 removeAssetFromBlocks 清理的属性，其余属性不进快照。
 */
export async function captureAssetAttrSnapshots(
  references: BlockRef[],
  assetName: string,
): Promise<Record<string, Record<string, string>>> {
  const snapshots: Record<string, Record<string, string>> = {}
  const hasAssetIn = makeAssetInChecker(assetName)

  for (const ref of references || []) {
    if (!ref?.id || isPseudoReference(ref)) continue
    try {
      const attrs = await getBlockAttrs(ref.id)
      if (!attrs || typeof attrs !== 'object') continue
      const hit: Record<string, string> = {}
      for (const [k, v] of Object.entries(attrs)) {
        if (typeof v === 'string' && hasAssetIn(v)) {
          hit[k] = v
        }
      }
      if (Object.keys(hit).length > 0) {
        snapshots[ref.id] = hit
      }
    } catch (e) {
      warn(`[siyuan-block] 采集块 ${ref.id} 属性快照失败:`, e)
    }
  }

  return snapshots
}

/**
 * 清理单个块属性（IAL）中残留的资源引用（题头图、custom-data-assets 等自定义属性）。
 * 属性值清理后为空串时，内核 setBlockAttrs 会直接删除该属性（见 kernel/model/blockial.go setNodeAttrsData）。
 */
async function removeAssetFromBlockAttrs(blockId: string, assetName: string): Promise<void> {
  if (!blockId) return
  try {
    const attrs = await getBlockAttrs(blockId)
    if (!attrs || typeof attrs !== 'object') return

    const hasAssetIn = makeAssetInChecker(assetName)

    const updatedAttrs: { [key: string]: string } = {}
    for (const [k, v] of Object.entries(attrs)) {
      if (typeof v !== 'string' || !hasAssetIn(v)) continue
      updatedAttrs[k] = removeAssetFromMarkdown(v, assetName).trim()
    }

    if (Object.keys(updatedAttrs).length > 0) {
      const setRes = await setBlockAttrs(blockId, updatedAttrs)
      if (setRes === null) {
        throw new Error(t('errors.cleanAttrsFailed', { id: blockId }))
      }
      log(`[siyuan-block] 成功清理块 ${blockId} 属性中的资源引用: ${assetName}`)
    }
  } catch (attrErr) {
    warn(`[siyuan-block] 清理块 ${blockId} 属性中的资源引用失败:`, attrErr)
  }
}

/**
 * 从所有引用位置彻底移除指定资产的引用：
 * 1. 文档块正文 Markdown（含 SQL 未命中时的 kramdown 实时兜底）；
 * 2. 块属性 IAL（题头图 / custom-data-assets 等，正文替换覆盖不到的位置）；
 * 3. 属性视图（数据库）文件中的资源单元格。
 * 如果块移除引用后变为空白，则删除该块。画布伪引用不在此处理（由确认弹窗提示手动清理）。
 * @param references 涉及该资源的所有 Block 引用信息
 * @param assetName 被删除的资源名称
 */
export async function removeAssetFromBlocks(
  references: BlockRef[],
  assetName: string,
): Promise<void> {
  const hasAssetIn = makeAssetInChecker(assetName)

  for (const ref of references) {
    // 伪引用（画布 / 独立数据库）不在 blocks 表中，按块清理必然空转，直接跳过
    if (isPseudoReference(ref)) continue

    const blocks = await sql(`SELECT id, markdown, ial FROM blocks WHERE id = '${escapeSqlString(ref.id)}'`)
    let currentMarkdown = blocks && blocks.length > 0 ? (blocks[0].markdown || "") : ""

    // 保底机制（与 replaceAssetInBlocks 一致）：SQLite 未命中或未见旧资源名时，
    // 穿透调用内核实时内存 AST 接口，防止内核异步索引时延导致漏清
    if (!currentMarkdown || !hasAssetIn(currentMarkdown)) {
      try {
        const kramdownRes = await getBlockKramdown(ref.id)
        if (kramdownRes?.kramdown && hasAssetIn(kramdownRes.kramdown)) {
          currentMarkdown = kramdownRes.kramdown
        }
      } catch (kramErr) {
        warn(`[siyuan-block] 获取块 ${ref.id} 实时 kramdown 失败:`, kramErr)
      }
    }

    if (currentMarkdown && hasAssetIn(currentMarkdown)) {
      const newMarkdown = removeAssetFromMarkdown(currentMarkdown, assetName)

      // 若该块上绑定了此二次编辑图片的元数据，同步清除块属性
      try {
        const meta = await getImageBlockReEditData(ref.id)
        if (meta && meta.renderedAssetName === assetName) {
          await removeImageBlockReEditData(ref.id)
        }
      } catch (e) {}

      // 检测命中但改写未生效（如仅外链 URL 中段命中）：内容无变化，不产生空写
      if (newMarkdown !== currentMarkdown) {
        // 清理前后的空格，若为空白块则直接删除
        if (newMarkdown.trim() === "") {
          await deleteBlock(ref.id)
        } else {
          await updateBlock("markdown", newMarkdown, ref.id)
        }
      }
    }

    // 块属性 IAL 中的引用（正文列不含路径时唯一的存在形式）。
    // 与 replaceSingleBlockRef 的 !blocks 兜底契约一致：块在 SQLite 中查不到
    // （如瞬时 SQL 失败）时也强制进入属性清理，防止留下指向已删除文件的悬挂属性引用
    const currentIal = blocks && blocks.length > 0 ? (blocks[0].ial || "") : ""
    if (hasAssetIn(currentIal) || currentMarkdown || !blocks || blocks.length === 0) {
      await removeAssetFromBlockAttrs(ref.id, assetName)
    }
  }

  // 属性视图（数据库）单元格中的引用
  try {
    await removeAssetFromAttributeViews(assetName)
  } catch (avErr) {
    warn(`[siyuan-block] 清理属性视图中的资源引用失败:`, avErr)
  }

  // 主动触发思源内核同步落库
  await flushQuietly('removeAssetFromBlocks')
}

/**
 * 高可靠二次复核：确认指定资产在全库中的引用数确已为 0
 * 融合主动内核事务同步、异步时延重试与内存 AST 树穿透核查（Deep Truth Check），
 * 杜绝因 SQLite 批处理队列时延导致的虚假残留误拦截，同时确保真实未替换块 100% 坚决拦截。
 */
export async function verifyAssetZeroReferences(
  assetName: string,
): Promise<{ isClean: boolean, remainingBlocks: BlockRef[] }> {
  if (!assetName) {
    return {
      isClean: true,
      remainingBlocks: [],
    }
  }

  // 1. 主动触发思源内核事务落库，刷新 SQLite blocks 表
  await flushQuietly('verifyAssetZeroReferences 触发')

  // 2. 首次实时查库
  let remainingBlocks = await queryCurrentAssetBlockReferences(assetName)

  // 3. 若查出残留，进行短暂重试等待内核异步队列 flush（最多重试 3 次，间隔 150ms）
  if (remainingBlocks.length > 0) {
    for (let retry = 0; retry < 3 && remainingBlocks.length > 0; retry++) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      await flushQuietly('verifyAssetZeroReferences 重试')
      remainingBlocks = await queryCurrentAssetBlockReferences(assetName)
    }
  }

  // 4. 若重试后依然查到残留块，启动深度真相核查 (Deep Truth Check)：穿透向内存 AST 树核验
  if (remainingBlocks.length > 0) {
    const realRemainingBlocks: BlockRef[] = []
    const hasAssetIn = makeAssetInChecker(assetName)

    for (const block of remainingBlocks) {
      let isRealReference = false
      try {
        // 直接获取内核内存 AST 树上的实时最新 Kramdown
        const kramdownRes = await getBlockKramdown(block.id)
        const currentKramdown = kramdownRes?.kramdown || ''
        if (hasAssetIn(currentKramdown)) {
          isRealReference = true
        } else {
          // 检查当前块属性 attrs
          const attrs = await getBlockAttrs(block.id)
          if (attrs && typeof attrs === 'object') {
            for (const v of Object.values(attrs)) {
              if (typeof v === 'string' && hasAssetIn(v)) {
                isRealReference = true
                break
              }
            }
          }
        }
      } catch (checkErr) {
        // 若读取内存 AST 异常，秉持安全第一原则，保守判定为真实引用
        warn(`[siyuan-block] 获取块 ${block.id} 实时 Kramdown/attrs 失败，保守视为真实引用:`, checkErr)
        isRealReference = true
      }

      if (isRealReference) {
        realRemainingBlocks.push(block)
      } else {
        log(`[siyuan-block] 块 ${block.id} 在 SQLite 中显示有残留，但真实 AST 已无引用，排除虚假残留`)
      }
    }

    remainingBlocks = realRemainingBlocks
  }

  return {
    isClean: remainingBlocks.length === 0,
    remainingBlocks,
  }
}


/**
 * 获取指定图像块的二次编辑元数据
 * @param blockId 思源块 ID
 */
export async function getImageBlockReEditData(blockId: string): Promise<IAssetReEditMetadata | null> {
  if (!blockId) return null
  try {
    const attrs = await getBlockAttrs(blockId)
    if (!attrs || !attrs[CUSTOM_ATTR_REEDIT]) {
      return null
    }
    return deserializeReEditMetadata(attrs[CUSTOM_ATTR_REEDIT])
  } catch (err) {
    warn(`[siyuan-block] 获取块 ${blockId} 二次编辑属性失败:`, err)
    return null
  }
}

/**
 * 设置指定图像块的二次编辑元数据
 * @param blockId 思源块 ID
 * @param metadata 二次编辑元数据对象
 */
export async function setImageBlockReEditData(
  blockId: string,
  metadata: IAssetReEditMetadata,
): Promise<boolean> {
  if (!blockId || !metadata) return false
  try {
    const serialized = serializeReEditMetadata(metadata)
    await setBlockAttrs(blockId, {
      [CUSTOM_ATTR_REEDIT]: serialized,
    })
    log(`[siyuan-block] 成功写入块 ${blockId} 二次编辑属性 (长度: ${serialized.length})`)
    return true
  } catch (err) {
    error(`[siyuan-block] 写入块 ${blockId} 二次编辑属性失败:`, err)
    return false
  }
}

/**
 * 移除指定图像块的二次编辑元数据（合并固化为普通图片时调用）
 * @param blockId 思源块 ID
 */
export async function removeImageBlockReEditData(blockId: string): Promise<boolean> {
  if (!blockId) return false
  try {
    await setBlockAttrs(blockId, {
      [CUSTOM_ATTR_REEDIT]: "",
    })
    log(`[siyuan-block] 成功清除块 ${blockId} 二次编辑属性`)
    return true
  } catch (err) {
    error(`[siyuan-block] 清除块 ${blockId} 二次编辑属性失败:`, err)
    return false
  }
}

/**
 * 从 IAL 字符串中健壮地提取指定自定义属性值
 */
// attrName 在生产中是固定常量，但本函数在 queryAllReEditableBlocks 里逐行调用，
// 按属性名缓存正则，避免每行两次 new RegExp
const IAL_ATTR_REGEX_CACHE = new Map<string, { regex: RegExp, entityRegex: RegExp }>()

function getIalAttrRegexes(attrName: string): { regex: RegExp, entityRegex: RegExp } {
  let cached = IAL_ATTR_REGEX_CACHE.get(attrName)
  if (!cached) {
    cached = {
      // 1. 标准转义匹配 attr="((?:\\.|[^"\\])*)"
      regex: new RegExp(`${attrName}="((?:\\\\.|[^"\\\\])*)"`),
      // 2. HTML 实体转义格式匹配 (支持 &quot;, &#123;, &#34; 等形式)
      entityRegex: new RegExp(`${attrName}="?((?:&quot;|&#123;|&amp;|&#34;).*?(?:&quot;|&#125;|&#34;))"?`),
    }
    IAL_ATTR_REGEX_CACHE.set(attrName, cached)
  }
  return cached
}

export function extractCustomAttrFromIal(ial: string, attrName: string): string | null {
  if (!ial) return null

  const {
    regex,
    entityRegex,
  } = getIalAttrRegexes(attrName)
  const match = ial.match(regex)
  if (match && match[1]) {
    let val = match[1]
    val = val.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    return decodeHtmlEntities(val)
  }

  // 2. HTML 实体转义格式匹配 (支持 &quot;, &#123;, &#34; 等形式)
  const entityMatch = ial.match(entityRegex)
  if (entityMatch && entityMatch[1]) {
    let val = entityMatch[1]
    if (val.startsWith('&quot;') && val.endsWith('&quot;')) {
      val = val.substring(6, val.length - 6)
    }
    return decodeHtmlEntities(val)
  }

  return null
}

/**
 * 查询所有包含二次编辑属性的文档块及其元数据
 */
export async function queryAllReEditableBlocks(): Promise<Array<{ blockId: string, rootId: string, metadata: IAssetReEditMetadata }>> {
  try {
    const rows = await sql(
      `SELECT id, root_id, ial FROM blocks WHERE ial LIKE '%custom-asset-reedit%' LIMIT 100000`,
    )
    if (!rows || !Array.isArray(rows)) return []

    const results: Array<{ blockId: string, rootId: string, metadata: IAssetReEditMetadata }> = []

    for (const row of rows) {
      if (row.ial) {
        const rawVal = extractCustomAttrFromIal(row.ial, CUSTOM_ATTR_REEDIT)
        if (rawVal) {
          const metadata = deserializeReEditMetadata(rawVal)
          if (metadata) {
            results.push({
              blockId: row.id,
              rootId: row.root_id,
              metadata,
            })
          }
        }
      }
    }

    return results
  } catch (err) {
    error("[siyuan-block] 查询可二次编辑块失败:", err)
    return []
  }
}

/** 批量核查的单查询候选名数量（OR 条件数 = 名数 × 2~4，控制语句体积） */
export const BATCH_VERIFY_CHUNK = 25

/**
 * 批量实时核查一组资源名当前的文档引用块数（清理前的最后防线）。
 *
 * 用一个合并的 OR-LIKE 查询同时核查多个名字——每个名字单查都是一次内核全表
 * 扫描，N 个候选逐个核查不可接受；合并后每批只付一次扫描成本。
 * LIKE 的子串误匹配由结果侧的精确资源名提取过滤。
 *
 * 任一批查询失败直接抛出：清理前置核查不容许静默放行。
 */
export async function batchQueryAssetsReferenceCounts(names: string[]): Promise<Map<string, number>> {
  const targets = Array.from(new Set((names || []).filter(Boolean)))
  const counts = new Map<string, number>(targets.map((n) => [n, 0]))
  if (targets.length === 0) return counts

  // 规范化映射：原始名与 URI 解码名都指向计数的原始名
  const canonicalToTarget = new Map<string, string>()
  for (const n of targets) {
    canonicalToTarget.set(n, n)
    try {
      const decoded = decodeURIComponent(n)
      if (decoded && decoded !== n && !canonicalToTarget.has(decoded)) {
        canonicalToTarget.set(decoded, n)
      }
    } catch {}
  }

  const escapeSqlLiteral = escapeSqlString
  const conditionsFor = (name: string): string[] => {
    const conds = [
      `markdown LIKE '%assets/${escapeSqlLiteral(name)}%'`,
      `ial LIKE '%assets/${escapeSqlLiteral(name)}%'`,
    ]
    let encoded = ""
    try {
      encoded = encodeURIComponent(name)
    } catch {}
    if (encoded && encoded !== name) {
      conds.push(
        `markdown LIKE '%assets/${escapeSqlLiteral(encoded)}%'`,
        `ial LIKE '%assets/${escapeSqlLiteral(encoded)}%'`,
      )
    }
    return conds
  }

  for (let i = 0; i < targets.length; i += BATCH_VERIFY_CHUNK) {
    const chunk = targets.slice(i, i + BATCH_VERIFY_CHUNK)
    const where = chunk.flatMap(conditionsFor).join(" OR ")
    const rows = await sqlGuarded(
      `SELECT id, markdown, ial FROM blocks WHERE ${where} LIMIT 100000`,
    )
    if (!Array.isArray(rows)) {
      // 内核返回非 0（非超时路径）：与上方契约一致，直接抛出中止清理，
      // 静默当作 0 行会把"仍被引用"的候选误判为可删除
      throw new TypeError(t('errors.batchVerifySqlFailed'))
    }
    for (const row of rows) {
      const rawNames = [
        ...extractAssetNamesFromMarkdown(row.markdown || ""),
        ...(row.ial ? extractAssetNamesFromMarkdown(row.ial) : []),
      ]
      const seen = new Set<string>()
      for (const raw of rawNames) {
        let canonical = raw
        try {
          const decoded = decodeURIComponent(raw)
          if (decoded) canonical = decoded
        } catch {}
        if (seen.has(canonical)) continue
        seen.add(canonical)
        const target = canonicalToTarget.get(canonical)
        if (target) {
          counts.set(target, (counts.get(target) || 0) + 1)
        }
      }
    }
  }

  return counts
}
