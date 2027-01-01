import type { IAssetReEditMetadata } from '../types/reedit'
import type {
  AssetInfo,
  BlockRef,
} from './siyuan-db'
import { insertBlock as defaultInsertBlock } from '../api'
import {
  buildEditedAssetName,
  resolveRenameAssetName,
} from './asset-actions'
import { invalidateCatalogCache } from './asset-catalog'
import {
  dataURLToBlob,
  deleteAssetFileRaw as defaultDeleteAssetFile,
  deleteAssetMetadataFile as defaultDeleteAssetMetadataFile,
  readAssetFile as defaultReadAssetFile,
  readAssetMetadataFile as defaultReadAssetMetadataFile,
  renameAssetFile as defaultRenameAssetFile,
  saveAssetFile as defaultSaveAssetFile,
  saveAssetMetadataFile as defaultSaveAssetMetadataFile,
  saveOriginalImage as defaultSaveOriginalImage,
} from './file-system'
import {
  error,
  warn,
} from './logger'
import {
  getImageBlockReEditData as defaultGetImageBlockReEditData,
  replaceAssetInBlocks as defaultReplaceAssetInBlocks,
  setImageBlockReEditData as defaultSetImageBlockReEditData,
} from './siyuan-block'
import {
  getAssetInfoByName as defaultGetAssetInfoByName,
} from './siyuan-db'

export interface SaveEditedAssetParams {
  oldName: string
  dataUrl: string
  blockId?: string
  vectorData?: any
  isReEditMode?: boolean
  originalStoragePath?: string
  originalSize?: { width: number, height: number }
  promptOnDeleteOriginal?: boolean
  onConfirmDelete?: (oldName: string, newName: string) => Promise<boolean>
  /** 超级块多图编辑模式：保存为新资产并插入到该超级块下方，保留原超级块 */
  superBlockId?: string
}

export interface SaveEditedAssetResult {
  success: boolean
  newName: string
  targetBlockCount: number
  originalPathSaved: string
  deletedOld: boolean
  references: BlockRef[]
  size: number
  updated: number
  isReEditable: boolean
  reEditBlockId?: string
  insertedBlockId?: string
  superBlockId?: string
}

export interface SaveEditedWorkflowDeps {
  saveAssetFile?: typeof defaultSaveAssetFile
  getAssetInfoByName?: typeof defaultGetAssetInfoByName
  replaceAssetInBlocks?: typeof defaultReplaceAssetInBlocks
  readAssetFile?: typeof defaultReadAssetFile
  saveOriginalImage?: typeof defaultSaveOriginalImage
  setImageBlockReEditData?: typeof defaultSetImageBlockReEditData
  deleteAssetFile?: typeof defaultDeleteAssetFile
  saveAssetMetadata?: typeof defaultSaveAssetMetadataFile
  deleteAssetMetadata?: typeof defaultDeleteAssetMetadataFile
  insertBlock?: typeof defaultInsertBlock
}

/**
 * 执行图片保存编辑完整工作流：
 * 1. 生成新文件名并物理写入 data/assets/
 * 2. 联动更新思源文档块中的资源引用
 * 3. 归档隔离原始底图（首次编辑）或复用现有底图
 * 4. 写入所有关联块的 custom-asset-reedit 自定义属性
 * 5. 根据设置提示并删除旧资源文件
 */
export async function executeSaveEditedAssetWorkflow(
  params: SaveEditedAssetParams,
  deps: SaveEditedWorkflowDeps = {},
): Promise<SaveEditedAssetResult> {
  const {
    oldName,
    dataUrl,
    blockId,
    vectorData,
    originalStoragePath,
    originalSize,
    promptOnDeleteOriginal = false,
    onConfirmDelete,
    superBlockId,
  } = params

  const saveAssetFile = deps.saveAssetFile || defaultSaveAssetFile
  const getAssetInfoByName = deps.getAssetInfoByName || defaultGetAssetInfoByName
  const replaceAssetInBlocks = deps.replaceAssetInBlocks || defaultReplaceAssetInBlocks
  const readAssetFile = deps.readAssetFile || defaultReadAssetFile
  const saveOriginalImage = deps.saveOriginalImage || defaultSaveOriginalImage
  const deleteAssetFile = deps.deleteAssetFile || defaultDeleteAssetFile
  const saveAssetMetadata = deps.saveAssetMetadata || defaultSaveAssetMetadataFile
  const deleteAssetMetadata = deps.deleteAssetMetadata || defaultDeleteAssetMetadataFile
  const insertBlock = deps.insertBlock || defaultInsertBlock

  const baseSeed = oldName && !/^https?:\/\//i.test(oldName) ? oldName : 'superblock-merged.png'
  const newName = buildEditedAssetName(baseSeed)
  const blob = dataURLToBlob(dataUrl)

  // 1. 保存物理位图文件
  await saveAssetFile(blob, newName)
  // 新文件落盘即改变库存：目录缓存作废（缓存失效下沉到工作流层，UI 层约定不可靠）
  invalidateCatalogCache()

  // 超级块多图模式分支：保留原超级块与原图片，将新合成图作为独立图片块插入到超级块紧邻下方
  if (superBlockId) {
    let insertedBlockId: string | undefined
    let inserted = false
    try {
      const insertRes = await insertBlock(
        'markdown',
        `![${newName}](assets/${newName})`,
        { previousID: superBlockId },
      )
      inserted = true
      const opId = Array.isArray(insertRes)
        ? insertRes?.[0]?.doOperations?.[0]?.id
        : insertRes?.doOperations?.[0]?.id
      if (typeof opId === 'string' && opId) {
        insertedBlockId = opId
      }

      const hasMultiLayerVector = Array.isArray(vectorData?.imageLayers) && vectorData.imageLayers.length > 0
      const hasObjects = Array.isArray(vectorData?.objects) && vectorData.objects.length > 0
      if (hasMultiLayerVector || hasObjects) {
        const metadata: IAssetReEditMetadata = {
          version: 1,
          originalStoragePath: '',
          renderedAssetName: newName,
          canvasSize: {
            width: originalSize?.width || 800,
            height: originalSize?.height || 600,
          },
          compressed: false,
          vectorData: vectorData || { objects: [] },
          updatedAt: Date.now(),
        }
        try {
          await saveAssetMetadata(newName, metadata)
        } catch (sidecarErr) {
          error('[asset-workflow] 保存多图模式 Sidecar 元数据失败:', sidecarErr)
        }
      }
    } catch (err) {
      if (!inserted) {
        try {
          await deleteAssetFile(newName)
          warn(`[asset-workflow] 插入超级块下方失败，已清理孤儿新文件: ${newName}`)
        } catch (cleanupErr) {
          error(`[asset-workflow] 孤儿新文件清理失败，磁盘残留: ${newName}`, cleanupErr)
        }
      }
      throw err
    }

    return {
      success: true,
      newName,
      targetBlockCount: insertedBlockId ? 1 : 0,
      originalPathSaved: '',
      deletedOld: false,
      references: [],
      size: blob.size,
      updated: Date.now(),
      isReEditable: Array.isArray(vectorData?.imageLayers) && vectorData.imageLayers.length > 0,
      reEditBlockId: insertedBlockId,
      insertedBlockId,
      superBlockId,
    }
  }

  // refsReplaced：引用是否已切换到新文件名。切换前任何一步失败都必须清理
  // 孤儿新文件——重试会生成新时间戳文件名，残留文件将永久失联
  let refsReplaced = false
  // 后续步骤（删除旧文件提示、结果组装）需要的工作变量在 try 外声明
  let targetReferences: BlockRef[] = []
  let targetBlockIds = new Set<string>()
  let finalOriginalPath = originalStoragePath || ''
  try {
    // 2. 异步获取旧图片的 AssetInfo 并联动更新引用
    // 融合数据库扫描到的引用与当前操作的目标 blockId（规避内核 SQLite 异步索引延迟导致漏更新当前编辑块）
    const assetRecord = await getAssetInfoByName(oldName)
    targetReferences = assetRecord?.references ? [...assetRecord.references] : []
    // 保底：若数据库未检索出任何引用（如内核 SQLite 异步索引落库延迟），但明确传入了当前编辑块 blockId，则补充此块为目标引用
    if (targetReferences.length === 0 && blockId) {
      targetReferences.push({
        id: blockId,
        root_id: '',
        box: '',
        content: '',
        markdown: '',
        path: '',
      })
    }
    if (targetReferences.length > 0) {
      await replaceAssetInBlocks(targetReferences, oldName, newName)
      refsReplaced = true
    }

    // 3. 收集所有目标 Block ID
    targetBlockIds = new Set<string>()
    if (blockId) {
      targetBlockIds.add(blockId)
    }
    for (const ref of targetReferences) {
      if (ref.id) {
        targetBlockIds.add(ref.id)
      }
    }

    // 4. 处理原始底图持久化与块自定义属性 custom-asset-reedit
    finalOriginalPath = originalStoragePath || ''
    const hasMultiLayerVector = Array.isArray(vectorData?.imageLayers) && vectorData.imageLayers.length > 0
    if (targetBlockIds.size > 0) {
      if (!finalOriginalPath && !hasMultiLayerVector) {
        try {
          const originalBlob = await readAssetFile(oldName)
          if (originalBlob) {
            finalOriginalPath = await saveOriginalImage(originalBlob, oldName)
          }
        } catch (origErr) {
          error('[asset-workflow] 归档原始底图失败:', origErr)
        }
      }

      if (finalOriginalPath || hasMultiLayerVector) {
        const metadata: IAssetReEditMetadata = {
          version: 1,
          originalStoragePath: finalOriginalPath,
          renderedAssetName: newName,
          canvasSize: {
            width: originalSize?.width || 800,
            height: originalSize?.height || 600,
          },
          compressed: false,
          vectorData: vectorData || { objects: [] },
          updatedAt: Date.now(),
        }

        // 4.1 持久化到资产级 Sidecar 元数据（全局真理源，零块属性污染）
        try {
          await saveAssetMetadata(newName, metadata)
        } catch (sidecarErr) {
          error('[asset-workflow] 保存 Sidecar 元数据失败:', sidecarErr)
        }
      }
    }
  } catch (err) {
    if (!refsReplaced) {
      // 引用尚未切换：新文件是孤儿，清理之（引用已切换则文件在使用中，绝不清理）
      try {
        await deleteAssetFile(newName)
        warn(`[asset-workflow] 保存编辑后续步骤失败，已清理孤儿新文件: ${newName}`)
      } catch (cleanupErr) {
        error(`[asset-workflow] 孤儿新文件清理失败，磁盘残留: ${newName}`, cleanupErr)
      }
    }
    throw err
  }

  // 5. 询问是否删除旧图片
  let delOld = true
  if (promptOnDeleteOriginal && onConfirmDelete) {
    delOld = await onConfirmDelete(oldName, newName)
  }
  if (delOld) {
    await deleteAssetFile(oldName)
    try {
      await deleteAssetMetadata(oldName)
    } catch (e) {}
  }

  const updatedReferences: BlockRef[] = targetReferences.map((r) => ({ ...r }))
  const firstBlockId = targetBlockIds.size > 0 ? Array.from(targetBlockIds)[0] : undefined

  return {
    success: true,
    newName,
    targetBlockCount: targetBlockIds.size,
    originalPathSaved: finalOriginalPath,
    deletedOld: delOld,
    references: updatedReferences,
    size: blob.size,
    updated: Date.now(),
    isReEditable: Boolean(finalOriginalPath) || (Array.isArray(vectorData?.imageLayers) && vectorData.imageLayers.length > 0),
    reEditBlockId: firstBlockId,
  }
}

export interface RenameAssetWorkflowParams {
  asset: AssetInfo
  newNameInput: string
  promptOnDeleteOriginal?: boolean
  onConfirmExtChange?: (oldExt: string, newExt: string) => Promise<boolean>
  onConfirmDelete?: (oldName: string, newName: string) => Promise<boolean>
}

export interface RenameAssetWorkflowResult {
  ok: boolean
  reason?: string
  changed?: boolean
  newName?: string
  updatedBlockCount?: number
  deletedOld?: boolean
  references?: BlockRef[]
  updated?: number
  size?: number
  isReEditable?: boolean
  reEditBlockId?: string
  originalStoragePath?: string
}

export interface RenameWorkflowDeps {
  renameAssetFile?: typeof defaultRenameAssetFile
  replaceAssetInBlocks?: typeof defaultReplaceAssetInBlocks
  getImageBlockReEditData?: typeof defaultGetImageBlockReEditData
  setImageBlockReEditData?: typeof defaultSetImageBlockReEditData
  readAssetMetadata?: typeof defaultReadAssetMetadataFile
  saveAssetMetadata?: typeof defaultSaveAssetMetadataFile
  deleteAssetMetadata?: typeof defaultDeleteAssetMetadataFile
}

/**
 * 执行资源重命名完整工作流：
 * 1. 校验新文件名与扩展名合法性
 * 2. 物理重命名文件
 * 3. 联动更新文档中所有引用该资源的块
 * 4. 同步更新关联块 custom-asset-reedit 自定义属性中的 renderedAssetName
 * 5. 同步迁移/更新 Sidecar 元数据文件
 */
export async function executeRenameAssetWorkflow(
  params: RenameAssetWorkflowParams,
  deps: RenameWorkflowDeps = {},
): Promise<RenameAssetWorkflowResult> {
  const {
    asset,
    newNameInput,
    promptOnDeleteOriginal = false,
    onConfirmExtChange,
    onConfirmDelete,
  } = params

  const renameAssetFile = deps.renameAssetFile || defaultRenameAssetFile
  const replaceAssetInBlocks = deps.replaceAssetInBlocks || defaultReplaceAssetInBlocks
  const getImageBlockReEditData = deps.getImageBlockReEditData || defaultGetImageBlockReEditData
  const setImageBlockReEditData = deps.setImageBlockReEditData || defaultSetImageBlockReEditData
  const readAssetMetadata = deps.readAssetMetadata || defaultReadAssetMetadataFile
  const saveAssetMetadata = deps.saveAssetMetadata || defaultSaveAssetMetadataFile
  const deleteAssetMetadata = deps.deleteAssetMetadata || defaultDeleteAssetMetadataFile

  const oldName = asset.name
  const renameResult = await resolveRenameAssetName(
    oldName,
    newNameInput,
    onConfirmExtChange || (async () => true),
  )

  // 非 strict 模式下布尔字面量判别式收窄失效，用 in 判别两种结果形态
  if ("reason" in renameResult) {
    return {
      ok: false,
      reason: renameResult.reason,
    }
  }

  if (!renameResult.changed) {
    return {
      ok: true,
      changed: false,
      newName: oldName,
      updatedBlockCount: 0,
      references: asset.references || [],
      updated: asset.updated,
      size: asset.size,
      isReEditable: asset.isReEditable,
      reEditBlockId: asset.reEditBlockId,
      originalStoragePath: asset.originalStoragePath,
    }
  }

  const newName = renameResult.name

  let deleteOld = true
  if (promptOnDeleteOriginal && onConfirmDelete) {
    deleteOld = await onConfirmDelete(oldName, newName)
  }

  const success = await renameAssetFile(oldName, newName, deleteOld)
  if (!success) {
    return {
      ok: false,
      reason: 'fileSystemError',
    }
  }
  // 文件名已变：目录缓存作废（缓存失效下沉到工作流层）
  invalidateCatalogCache()

  if (asset.references && asset.references.length > 0) {
    // 物理改名成功后引用替换失败 = 旧名 missing 幻影 + 新名 0 引用孤儿的半完成态。
    // 必须补偿：把文件名改回去（deleteOld=false，不重复删除），让整次重命名
    // 回到"未发生"的可重试状态，而不是留下两份互相失联的文件
    try {
      await replaceAssetInBlocks(asset.references, oldName, newName)
    } catch (replaceErr) {
      let compensated = false
      try {
        compensated = await renameAssetFile(newName, oldName, false)
      } catch (rollbackErr) {
        warn(`[asset-workflow] 引用替换失败的文件名补偿也失败:`, rollbackErr)
      }
      if (!compensated) {
        error(`[asset-workflow] 引用替换失败且文件名补偿失败，存在旧名 missing / 新名孤儿的半完成态: ${oldName} -> ${newName}`)
      } else {
        warn(`[asset-workflow] 引用替换失败，已把文件名补偿改回: ${newName} -> ${oldName}`)
      }
      throw replaceErr
    }

    // 同步更新关联块 custom-asset-reedit 自定义属性中的 renderedAssetName
    for (const ref of asset.references) {
      if (!ref.id) continue
      try {
        const meta = await getImageBlockReEditData(ref.id)
        if (meta && (meta.renderedAssetName === oldName || !meta.renderedAssetName)) {
          meta.renderedAssetName = newName
          meta.updatedAt = Date.now()
          await setImageBlockReEditData(ref.id, meta)
        }
      } catch (attrErr) {
        warn(`[asset-workflow] 重命名更新块 ${ref.id} 二次编辑属性失败:`, attrErr)
      }
    }
  }

  // 5. 同步迁移/更新 Sidecar 元数据
  try {
    const sidecar = await readAssetMetadata(oldName)
    if (sidecar) {
      sidecar.renderedAssetName = newName
      sidecar.updatedAt = Date.now()
      await saveAssetMetadata(newName, sidecar)
      if (deleteOld) {
        await deleteAssetMetadata(oldName)
      }
    }
  } catch (sidecarErr) {
    warn(`[asset-workflow] 重命名更新 Sidecar 元数据失败:`, sidecarErr)
  }

  return {
    ok: true,
    changed: true,
    newName,
    updatedBlockCount: asset.references?.length || 0,
    deletedOld: deleteOld,
    references: asset.references || [],
    updated: Date.now(),
    size: asset.size,
    isReEditable: asset.isReEditable,
    reEditBlockId: asset.reEditBlockId,
    originalStoragePath: asset.originalStoragePath,
  }
}
