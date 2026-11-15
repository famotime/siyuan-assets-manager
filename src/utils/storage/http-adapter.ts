import type {
  FileStat,
  IStorageAdapter,
  StorageEntry,
} from './types'
import {
  putFile,
  readDirGuarded,
  removeFile,
} from '../../api'
import {
  error,
  log,
} from '../logger'

export class HttpStorageAdapter implements IStorageAdapter {
  canStatArbitraryDataPaths(): boolean {
    // 内核仅对 /assets/** 提供静态路由（/data/assets 已映射），其余路径 HEAD 必然 404
    return false
  }

  async stat(absolutePath: string): Promise<FileStat | null> {
    let url = absolutePath
    if (url.startsWith('/data/assets/')) {
      url = url.replace('/data/assets/', '/assets/')
    }
    try {
      const response = await fetch(url, { method: 'HEAD' })
      if (!response.ok) return null
      const contentLength = response.headers.get('content-length')
      const lastModified = response.headers.get('last-modified')
      return {
        size: contentLength ? Number.parseInt(contentLength, 10) : 0,
        // 缺 last-modified 时返回 0（语义 = 未知），而非 Date.now()。
        // Date.now() 谎称"刚刚修改过"，会让依赖 mtime 的失效判定每次必然失配，
        // 使增量扫描静默退化为全量且无从排查。
        updated: lastModified ? Date.parse(lastModified) || 0 : 0,
        isDir: false,
      }
    } catch (e) {
      return null
    }
  }

  async read(absolutePath: string): Promise<Blob | null> {
    try {
      if (absolutePath.startsWith('/data/assets/')) {
        const assetName = absolutePath.replace('/data/assets/', '')
        // 只转义会截断 URL 语义的 # 与 ?，不做完整 encodeURIComponent：
        // 调用方传入的名称可能已含 %XX 编码序列，完整编码会二次编码导致 404
        const encoded = assetName.replace(/#/g, '%23').replace(/\?/g, '%3F')
        const response = await fetch(`/assets/${encoded}`)
        if (response.ok) return await response.blob()
      }
      const response = await fetch('/api/file/getFile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: absolutePath }),
      })
      if (response.ok) {
        return await response.blob()
      }
    } catch (e) {
      error(`[HttpStorageAdapter] read failed for ${absolutePath}:`, e)
    }
    return null
  }

  async write(absolutePath: string, content: Blob): Promise<void> {
    const fileName = absolutePath.split('/').pop() || 'file'
    const file = new File([content], fileName, { type: content.type || 'application/octet-stream' })
    const form = new FormData()
    form.append('path', absolutePath)
    form.append('isDir', 'false')
    form.append('modTime', Date.now().toString())
    form.append('file', file)

    try {
      const res = await fetch('/api/file/putFile', {
        method: 'POST',
        body: form,
      })
      const json = await res.json()
      if (json.code !== 0) {
        throw new Error(json.msg || `putFile returned code ${json.code}`)
      }
      log(`[HttpStorageAdapter] fetch putFile succeeded for ${absolutePath}`)
    } catch (apiErr) {
      error(`[HttpStorageAdapter] fetch putFile failed, fallback to putFile helper:`, apiErr)
      await putFile(absolutePath, false, file)
    }
  }

  async delete(absolutePath: string): Promise<boolean> {
    try {
      await removeFile(absolutePath)
      return true
    } catch (e) {
      error(`[HttpStorageAdapter] delete failed for ${absolutePath}:`, e)
      return false
    }
  }

  isTrashSupported(): boolean {
    return false
  }

  async deleteToTrash(absolutePath: string): Promise<boolean> {
    // Web / HTTP 模式下无操作系统回收站，直接执行底层删除
    return this.delete(absolutePath)
  }

  async list(dirPath: string): Promise<StorageEntry[]> {
    try {
      const files: any[] = await readDirGuarded(dirPath)
      if (!files || !Array.isArray(files)) return []
      return files.map((f) => ({
        name: f.name,
        isDir: Boolean(f.isDir),
        size: f.size || 0,
        updated: f.updated || 0,
      }))
    } catch (e) {
      error(`[HttpStorageAdapter] list failed for ${dirPath}:`, e)
      return []
    }
  }
}
