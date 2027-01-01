import type {
  IAssetReEditMetadata,
  IVectorLayerData,
} from '../types/reedit'
import LZString from 'lz-string'
import {
  error,
  log,
  warn,
} from './logger'

/** 自适应压缩阈值（字节）：大于等于 2KB 时进行 lz-string 压缩 */
export const COMPRESSION_THRESHOLD_BYTES = 2048

/**
 * 解码 HTML 实体（支持命名实体、十进制数值实体 &#123; 与十六进制实体 &#x7B;）
 */
export function decodeHtmlEntities(text: string): string {
  if (!text || typeof text !== 'string') return ''
  if (!text.includes('&')) return text

  const decoded = text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#123;/g, '{')
    .replace(/&#125;/g, '}')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#58;/g, ':')
    .replace(/&#44;/g, ',')
    .replace(/&#92;/g, '\\')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#(\d+);/g, (m, dec) => {
      // fromCodePoint 支持增补平面（>0xFFFF，如 emoji）；fromCharCode 会截断成半个代理对
      try {
        return String.fromCodePoint(Number(dec))
      } catch {
        return m
      }
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16))
      } catch {
        return m
      }
    })
    .replace(/&amp;/g, '&')

  return decoded
}

/**
 * 校验数据是否符合二次编辑元数据基本结构
 * 多图合成模式的元数据允许 originalStoragePath 为空（由 vectorData.imageLayers 记录各源图路径）
 */
export function isValidReEditMetadata(data: any): data is IAssetReEditMetadata {
  if (!data || typeof data !== 'object') return false
  if (typeof data.version !== 'number') return false
  const hasImageLayers = Array.isArray(data.vectorData?.imageLayers) && data.vectorData.imageLayers.length > 0
  if (!hasImageLayers && (typeof data.originalStoragePath !== 'string' || !data.originalStoragePath)) {
    return false
  }
  if (typeof data.renderedAssetName !== 'string' || !data.renderedAssetName) return false
  if (!data.canvasSize || typeof data.canvasSize.width !== 'number' || typeof data.canvasSize.height !== 'number') {
    return false
  }
  return true
}

/**
 * 序列化二次编辑元数据为写入思源块属性的紧凑字符串
 * 自动根据 vectorData 体积大小进行自适应 lz-string 压缩
 */
export function serializeReEditMetadata(metadata: IAssetReEditMetadata): string {
  try {
    let vectorJsonString: string
    let vectorObj: IVectorLayerData = { objects: [] }

    if (typeof metadata.vectorData === 'string') {
      vectorJsonString = metadata.vectorData
      try {
        vectorObj = JSON.parse(metadata.vectorData)
      } catch (e) {
        vectorObj = { objects: [] }
      }
    } else if (metadata.vectorData && typeof metadata.vectorData === 'object') {
      vectorObj = metadata.vectorData
      vectorJsonString = JSON.stringify(metadata.vectorData)
    } else {
      vectorJsonString = JSON.stringify({ objects: [] })
    }

    const byteLength = new Blob([vectorJsonString]).size
    const shouldCompress = byteLength >= COMPRESSION_THRESHOLD_BYTES

    const payload: IAssetReEditMetadata = {
      version: metadata.version || 1,
      originalStoragePath: metadata.originalStoragePath,
      originalHash: metadata.originalHash,
      renderedAssetName: metadata.renderedAssetName,
      canvasSize: {
        width: Math.round(metadata.canvasSize.width),
        height: Math.round(metadata.canvasSize.height),
      },
      compressed: shouldCompress,
      vectorData: shouldCompress
        ? LZString.compressToEncodedURIComponent(vectorJsonString)
        : vectorObj,
      updatedAt: metadata.updatedAt || Date.now(),
    }

    return JSON.stringify(payload)
  } catch (err) {
    error('[reedit-data] 序列化二次编辑元数据失败:', err)
    throw err
  }
}

/**
 * 反序列化从思源块属性读取的元数据字符串
 * 自动处理 HTML 实体解码与 lz-string 解压缩并还原矢量图层对象
 */
export function deserializeReEditMetadata(rawString: string | null | undefined): IAssetReEditMetadata | null {
  if (!rawString || typeof rawString !== 'string' || rawString.trim() === '') {
    return null
  }

  let cleaned = rawString.trim()
  if (cleaned.includes('&')) {
    cleaned = decodeHtmlEntities(cleaned)
  }

  try {
    const parsed = JSON.parse(cleaned)
    if (!isValidReEditMetadata(parsed)) {
      warn('[reedit-data] 解析到的元数据结构不合法:', parsed)
      return null
    }

    // 处理矢量数据解压
    if (parsed.compressed && typeof parsed.vectorData === 'string') {
      let decompressed = LZString.decompressFromEncodedURIComponent(parsed.vectorData)
      if (!decompressed && parsed.vectorData.includes('&')) {
        decompressed = LZString.decompressFromEncodedURIComponent(decodeHtmlEntities(parsed.vectorData))
      }
      if (decompressed) {
        parsed.vectorData = JSON.parse(decompressed)
      } else {
        warn('[reedit-data] LZString 解压失败，回退为空矢量数据')
        parsed.vectorData = { objects: [] }
      }
    } else if (typeof parsed.vectorData === 'string') {
      try {
        parsed.vectorData = JSON.parse(decodeHtmlEntities(parsed.vectorData))
      } catch (e) {
        parsed.vectorData = { objects: [] }
      }
    } else if (!parsed.vectorData || typeof parsed.vectorData !== 'object') {
      parsed.vectorData = { objects: [] }
    }

    return parsed
  } catch (err) {
    warn('[reedit-data] 反序列化二次编辑元数据失败:', err)
    return null
  }
}

/**
 * 计算简易校验 Hash (用于快速对比原始底图或矢量数据是否发生变更)
 */
export function calculateSimpleHash(input: string): string {
  let hash = 5381
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33) ^ input.charCodeAt(i)
  }
  return (hash >>> 0).toString(16)
}


/** resolveReEditMetadata 的依赖注入缝隙：调用方传入真实 I/O 实现，便于单测与保持分层 */
export interface ReEditResolveDeps {
  /** 读取 Sidecar 元数据（file-system.readAssetMetadataFile） */
  readMetadataFile: (assetName: string) => Promise<IAssetReEditMetadata | null>
  /** 写入 Sidecar 元数据（file-system.saveAssetMetadataFile，用于即时自愈迁移） */
  saveMetadataFile: (assetName: string, metadata: IAssetReEditMetadata) => Promise<void>
  /** 推断块 ID（无显式 blockId 时经目录信息定位 reEditBlockId 或唯一引用） */
  findReEditBlockId?: (assetName: string) => Promise<string | undefined>
  /** 读取块属性中的二次编辑元数据（siyuan-block.getImageBlockReEditData） */
  getBlockReEditData: (blockId: string) => Promise<IAssetReEditMetadata | null>
}

/**
 * 二次编辑元数据解析编排（从 ImageEditorDialog watch(visible) 机械搬移）：
 * ① Sidecar 优先（全局真理源，不随块删除而丢失）→
 * ② 未命中时回退块属性查找（向前兼容，无显式块 ID 时经 findReEditBlockId 推断）→
 * ③ 即时自愈迁移（块属性命中后立即补写 Sidecar）。
 * 任何来源失败均降级告警不中断（与搬移前行为逐字一致）。
 */
export async function resolveReEditMetadata(
  assetName: string,
  blockId: string | undefined,
  deps: ReEditResolveDeps,
): Promise<IAssetReEditMetadata | null> {
  // 1. 优先从 Sidecar 读取元数据（全局真理源，不随块删除而丢失）
  let meta: IAssetReEditMetadata | null = null
  try {
    meta = await deps.readMetadataFile(assetName)
  } catch (sidecarErr) {
    warn('[ImageEditorDialog] 读取 Sidecar 元数据失败:', sidecarErr)
  }

  // 2. 若 Sidecar 未命中，回退到块属性查找（向前兼容）
  let targetBlockId = blockId
  if (!meta) {
    if (!targetBlockId && deps.findReEditBlockId) {
      try {
        targetBlockId = await deps.findReEditBlockId(assetName)
      } catch (e) {}
    }

    if (targetBlockId) {
      try {
        meta = await deps.getBlockReEditData(targetBlockId)
        // 即时自愈：如果从块中读到了历史元数据，立即补迁至 Sidecar
        if (meta) {
          try {
            await deps.saveMetadataFile(assetName, meta)
            log(`[ImageEditorDialog] 成功将块 ${targetBlockId} 的元数据自愈迁移至 Sidecar: ${assetName}.json`)
          } catch (migErr) {}
        }
      } catch (err) {
        warn('[ImageEditorDialog] 查询块二次编辑元数据失败:', err)
      }
    }
  }

  return meta
}
