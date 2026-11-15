import type { AssetInfo } from './asset-model'
import { ref } from 'vue'
import { readOriginalImage } from './file-system'
import { defaultStorage } from './storage'

/**
 * 资源缩略图 Blob URL 缓存（从 VirtualAssetList.vue / DocumentAssetGroupList.vue
 * 逐行等价的重复实现收敛而来）。
 *
 * 行为契约：
 * - 普通资产直接返回 `/assets/<name>?t=<updated>` 内核直链；
 * - 隔离存储的原始底图（isOriginal）与画布专属资产（isCanvasAsset）按需异步加载
 *   Blob 并生成 ObjectURL，加载完成前返回 ''（模板渲染占位）；
 * - 同一资产并发去重（loading 集合）；加载失败写负缓存（按 name@updated 版本键），
 *   同版本不再反复读盘（虚拟列表滚动复用不再引发 I/O 风暴），版本变化后自动重试；
 * - 缓存键携带 updated 版本：画布专属资产被画布应用同路径覆写后，旧 Blob URL
 *   自动作废重建（普通资产的直链有 ?t= 失效机制，Blob 路径此前没有）；
 * - invalidate 递增失效代次：在途加载的异步续体凭代次判定自己是否仍然有效，
 *   不再为已删除/已改名的资产复活 ObjectURL 条目（泄漏到组件卸载）；
 * - dispose 释放全部；由调用方组件 onUnmounted 兜底。
 */

export interface ThumbnailCacheDeps {
  /** 读取隔离存储的原始底图 Blob（默认 readOriginalImage） */
  readOriginalImage?: (name: string) => Promise<Blob | null>
  /** 读取画布专属资产 Blob（默认 defaultStorage.read） */
  readCanvasAsset?: (path: string) => Promise<Blob | null>
}

export interface ThumbnailCache {
  getThumbnailSrc: (asset: AssetInfo) => string
  invalidate: (assetName: string) => void
  dispose: () => void
}

interface ThumbnailEntry {
  url: string
  /** 创建该 ObjectURL 时的资产 updated 版本（0 = 未知） */
  updated: number
}

export function createThumbnailCache(deps: ThumbnailCacheDeps = {}): ThumbnailCache {
  const readOriginal = deps.readOriginalImage ?? readOriginalImage
  const readCanvas = deps.readCanvasAsset ?? ((path: string) => defaultStorage.read(path))

  const blobUrlMap = ref<Record<string, ThumbnailEntry>>({})
  const loading = new Set<string>()
  // 负缓存：`${name}@${updated}` 读取失败的版本，同版本不再重试
  const failedVersions = new Set<string>()
  // 失效代次：invalidate 递增，在途加载续体凭代次判断是否还能写回
  const invalidationEpoch = new Map<string, number>()

  function epochOf(name: string): number {
    return invalidationEpoch.get(name) || 0
  }

  async function loadBlobUrl(asset: AssetInfo, reader: () => Promise<Blob | null>) {
    const version = asset.updated || 0
    const versionKey = `${asset.name}@${version}`
    if (
      blobUrlMap.value[asset.name]?.updated === version
      || loading.has(asset.name)
      || failedVersions.has(versionKey)
    ) {
      return
    }
    loading.add(asset.name)
    const epoch = epochOf(asset.name)
    try {
      const blob = await reader()
      if (!blob) {
        // 读不到（已删除/不可读）：负缓存同版本，避免每次滚动重读盘
        failedVersions.add(versionKey)
        return
      }
      // await 期间发生了 invalidate（删除/改名/换版本）：本续体已作废，
      // 不得写回复活条目，也不再创建 ObjectURL（避免泄漏到组件卸载）
      if (epoch !== epochOf(asset.name)) return
      blobUrlMap.value[asset.name] = {
        url: URL.createObjectURL(blob),
        updated: version,
      }
    } catch {
      failedVersions.add(versionKey)
    } finally {
      loading.delete(asset.name)
    }
  }

  function getThumbnailSrc(asset: AssetInfo): string {
    if (asset.isOriginal || asset.isCanvasAsset) {
      const version = asset.updated || 0
      const entry = blobUrlMap.value[asset.name]
      if (entry && entry.updated === version) {
        return entry.url
      }
      if (entry) {
        // 版本已变化（画布资产被覆写）：旧 ObjectURL 作废重建
        invalidate(asset.name)
      }
      if (asset.isOriginal) {
        loadBlobUrl(asset, () => readOriginal(asset.originalStoragePath || asset.name))
      } else {
        loadBlobUrl(asset, () => readCanvas(asset.canvasAssetStoragePath || asset.name))
      }
      return ''
    }
    const versionQuery = asset.updated ? `?t=${asset.updated}` : ''
    return `/assets/${asset.name}${versionQuery}`
  }

  function invalidate(assetName: string) {
    invalidationEpoch.set(assetName, epochOf(assetName) + 1)
    const entry = blobUrlMap.value[assetName]
    if (entry) {
      try {
        URL.revokeObjectURL(entry.url)
      } catch (e) {}
      delete blobUrlMap.value[assetName]
    }
    // 清掉该资产全部版本的失败记录：显式失效意味着资产状态已变化，允许重试
    for (const key of Array.from(failedVersions)) {
      if (key.startsWith(`${assetName}@`)) {
        failedVersions.delete(key)
      }
    }
  }

  function dispose() {
    for (const entry of Object.values(blobUrlMap.value)) {
      try {
        URL.revokeObjectURL(entry.url)
      } catch (e) {}
    }
    blobUrlMap.value = {}
    loading.clear()
    failedVersions.clear()
    invalidationEpoch.clear()
  }

  return {
    getThumbnailSrc,
    invalidate,
    dispose,
  }
}
