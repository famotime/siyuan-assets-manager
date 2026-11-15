/* eslint-disable node/prefer-global/process, node/prefer-global/buffer --
   本适配器仅运行于 Electron 渲染进程：不能 import "node:process"/"node:buffer"，
   否则浏览器前端加载本模块即失败（rollup 打包同样无法解析），
   全局引用处均有 typeof 守卫 */
import type {
  FileStat,
  IStorageAdapter,
  StorageEntry,
} from './types'
import {
  error,
  log,
  warn,
} from '../logger'
import {
  blobToArrayBuffer,
} from './types'

export function getElectron(): any {
  try {
    const req =
      (typeof window !== 'undefined' && (window as any).require)
      || (typeof require !== 'undefined' ? require : null)
    if (!req) return null
    try {
      const electron = req('electron')
      if (electron?.shell) {
        return electron
      }
    } catch (e) {}
    try {
      const remote = req('@electron/remote')
      if (remote?.shell) {
        return remote
      }
    } catch (e) {}
  } catch (e) {}
  return null
}

/**
 * 跨平台打开操作系统的回收站文件夹窗口
 */
export async function openOSRecycleBin(): Promise<boolean> {
  const electron = getElectron()
  const isWin =
    (typeof process !== 'undefined' && process.platform === 'win32')
    || (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform))
  const isMac =
    (typeof process !== 'undefined' && process.platform === 'darwin')
    || (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform))

  try {
    // 1. 尝试通过 electron.shell 打开
    if (electron?.shell) {
      if (isWin) {
        if (typeof electron.shell.openPath === 'function') {
          const res = await electron.shell.openPath('shell:RecycleBinFolder')
          if (!res) {
            log('[storage] electron.shell.openPath 成功打开回收站')
            return true
          }
        }
        if (typeof electron.shell.openExternal === 'function') {
          await electron.shell.openExternal('shell:RecycleBinFolder')
          log('[storage] electron.shell.openExternal 成功打开回收站')
          return true
        }
      } else if (isMac) {
        const homeDir = (typeof window !== 'undefined' && (window as any).siyuan?.config?.system?.homeDir) || ''
        const trashPath = homeDir ? `${homeDir}/.Trash` : '~/.Trash'
        if (typeof electron.shell.openPath === 'function') {
          const res = await electron.shell.openPath(trashPath)
          if (!res) return true
        }
      } else {
        // Linux
        if (typeof electron.shell.openPath === 'function') {
          const res = await electron.shell.openPath('trash:///')
          if (!res) return true
        }
      }
    }

    // 2. 尝试通过 Node.js child_process 呼出原生窗口
    const req =
      (typeof window !== 'undefined' && (window as any).require)
      || (typeof require !== 'undefined' ? require : null)
    if (req) {
      try {
        const cp = req('child_process')
        if (cp && typeof cp.exec === 'function') {
          if (isWin) {
            cp.exec('start shell:RecycleBinFolder')
            log('[storage] child_process.exec(start shell:RecycleBinFolder) 成功打开回收站')
            return true
          } else if (isMac) {
            cp.exec('open ~/.Trash')
            return true
          } else {
            cp.exec('xdg-open trash:///')
            return true
          }
        }
      } catch (cpErr) {}
    }

    // 3. 尝试通过 SiYuan IPC siyuan-cmd 派发
    try {
      const ipc = electron?.ipcRenderer || (req ? req('electron')?.ipcRenderer : null)
      if (ipc && typeof ipc.send === 'function') {
        if (isWin) {
          ipc.send('siyuan-cmd', {
            cmd: 'openPath',
            filePath: 'shell:RecycleBinFolder',
          })
          log('[storage] siyuan-cmd openPath 成功打开回收站')
          return true
        }
      }
    } catch (ipcErr) {}
  } catch (e) {
    error('[storage] 打开系统回收站失败:', e)
  }

  return false
}

export class ElectronStorageAdapter implements IStorageAdapter {
  constructor(private fs: any, private pathLib: any, private dataDir: string) {}

  private resolveRealPath(absPath: string): string {
    const rel = absPath.replace(/^\/?data\//, '').replace(/^\/+/, '')
    const isWin =
      (typeof process !== 'undefined' && process.platform === 'win32')
      || (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform))
    let fullPath = this.pathLib.join(this.dataDir, rel)
    if (this.pathLib?.resolve) {
      try {
        fullPath = this.pathLib.resolve(fullPath)
      } catch (e) {}
    }
    if (isWin) {
      fullPath = fullPath.replace(/\//g, '\\')
    }
    return fullPath
  }

  canStatArbitraryDataPaths(): boolean {
    // 本地 fs 可 stat 任意 /data/** 路径
    return true
  }

  async stat(absolutePath: string): Promise<FileStat | null> {
    try {
      const realPath = this.resolveRealPath(absolutePath)
      let targetPath = realPath
      if (!this.fs.existsSync(targetPath)) {
        try {
          const decoded = decodeURIComponent(targetPath)
          if (this.fs.existsSync(decoded)) {
            targetPath = decoded
          } else {
            return null
          }
        } catch (e) {
          return null
        }
      }
      const st = this.fs.statSync(targetPath)
      return {
        size: st.size,
        // 与 statAsync / http 适配器口径一致：mtime 异常时回退 0，
        // 不能回退 Date.now()（会谎称"刚刚修改过"，破坏指纹有效性判定）
        updated: st.mtimeMs || 0,
        isDir: typeof st.isDirectory === 'function' ? st.isDirectory() : false,
      }
    } catch (e) {
      return null
    }
  }

  async statAsync(absolutePath: string): Promise<FileStat | null> {
    const fsp = this.fs?.promises
    if (!fsp || typeof fsp.stat !== 'function') {
      return this.stat(absolutePath)
    }
    const realPath = this.resolveRealPath(absolutePath)
    const toFileStat = (st: any): FileStat => ({
      size: st.size,
      updated: st.mtimeMs || 0,
      isDir: typeof st.isDirectory === 'function' ? st.isDirectory() : false,
    })
    try {
      return toFileStat(await fsp.stat(realPath))
    } catch (e) {
      // 与同步版保持一致的 URI 编码兜底
      try {
        const decoded = decodeURIComponent(realPath)
        if (decoded !== realPath) {
          return toFileStat(await fsp.stat(decoded))
        }
      } catch (e2) {}
      return null
    }
  }

  async listDirEntries(dirPath: string): Promise<StorageEntry[]> {
    try {
      const realPath = this.resolveRealPath(dirPath)
      // 只取 name/isDir（dirent 自带类型，无需逐条 stat）：
      // 大目录（数万文件）上这一步是秒级，而逐条 stat 是分钟级且应由
      // 后台并发 statAsync 分批补全，绝不能阻塞首屏。
      const readEntries = async (): Promise<any[]> => {
        const fsp = this.fs?.promises
        if (fsp && typeof fsp.readdir === 'function') {
          return await fsp.readdir(realPath, { withFileTypes: true })
        }
        return this.fs.readdirSync(realPath, { withFileTypes: true })
      }
      const entries = await readEntries()
      return entries.map((entry: any) => ({
        name: entry.name,
        isDir: typeof entry.isDirectory === 'function' ? entry.isDirectory() : Boolean(entry.isDir),
        size: 0,
        updated: 0,
      }))
    } catch (e: any) {
      // 目录不存在时向上抛出，让调用方走内核 readDir 的可用性判定（404 → 空库）
      if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) {
        throw e
      }
      return []
    }
  }

  async read(absolutePath: string): Promise<Blob | null> {
    try {
      const realPath = this.resolveRealPath(absolutePath)
      let targetPath = realPath
      if (!this.fs.existsSync(targetPath)) {
        // 与 stat / deleteToTrash 口径一致：编码路径（如含 %20）解码后重试，
        // 避免"stat 成功但 read 失败"的不对称
        try {
          const decoded = decodeURIComponent(targetPath)
          if (this.fs.existsSync(decoded)) {
            targetPath = decoded
          } else {
            return null
          }
        } catch (e) {
          return null
        }
      }
      const buffer = this.fs.readFileSync(targetPath)
      return new Blob([buffer])
    } catch (e) {
      error(`[ElectronStorageAdapter] read failed for ${absolutePath}:`, e)
    }
    return null
  }

  async write(absolutePath: string, content: Blob): Promise<void> {
    const realPath = this.resolveRealPath(absolutePath)
    const dir = this.pathLib.dirname(realPath)
    if (!this.fs.existsSync(dir)) {
      this.fs.mkdirSync(dir, { recursive: true })
    }
    const arrayBuffer = await blobToArrayBuffer(content)
    const buffer = Buffer.from(arrayBuffer)
    // 原子写：先落同目录临时文件再 rename（同卷 rename 由内核保证原子性）。
    // 直接 writeFileSync 覆盖目标在崩溃/断电中断时会留下半截文件——
    // 对 .av JSON / sidecar JSON 是确定性损坏源
    const tmpPath = `${realPath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      this.fs.writeFileSync(tmpPath, buffer)
      this.fs.renameSync(tmpPath, realPath)
    } catch (writeErr) {
      try {
        if (this.fs.existsSync(tmpPath)) {
          this.fs.unlinkSync(tmpPath)
        }
      } catch {}
      throw writeErr
    }
    log(`[ElectronStorageAdapter] atomic write succeeded for ${absolutePath}`)
  }

  async delete(absolutePath: string): Promise<boolean> {
    try {
      const realPath = this.resolveRealPath(absolutePath)
      let targetPath = realPath
      if (!this.fs.existsSync(targetPath)) {
        // 与 stat / deleteToTrash 口径一致：编码路径（如含 %20）解码后重试
        try {
          const decoded = decodeURIComponent(targetPath)
          if (this.fs.existsSync(decoded)) {
            targetPath = decoded
          } else {
            return false
          }
        } catch (e) {
          return false
        }
      }
      this.fs.unlinkSync(targetPath)
      return true
    } catch (e) {
      error(`[ElectronStorageAdapter] unlinkSync failed for ${absolutePath}:`, e)
    }
    return false
  }

  isTrashSupported(): boolean {
    try {
      const electron = getElectron()
      return Boolean(electron?.shell?.trashItem)
    } catch (e) {
      return false
    }
  }

  async deleteToTrash(absolutePath: string): Promise<boolean> {
    const isWin =
      (typeof process !== 'undefined' && process.platform === 'win32')
      || (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform))

    try {
      const realPath = this.resolveRealPath(absolutePath)
      let targetPath = realPath
      if (isWin) {
        targetPath = targetPath.replace(/\//g, '\\')
      }
      if (!this.fs.existsSync(targetPath)) {
        try {
          const decoded = decodeURIComponent(targetPath)
          const decodedNative = isWin ? decoded.replace(/\//g, '\\') : decoded
          if (this.fs.existsSync(decodedNative)) {
            targetPath = decodedNative
          } else {
            return false
          }
        } catch (e) {
          return false
        }
      }

      // 1. 优先调用 Electron 原生 shell.trashItem
      const electron = getElectron()
      if (electron?.shell?.trashItem) {
        try {
          await electron.shell.trashItem(targetPath)
          log(`[ElectronStorageAdapter] shell.trashItem succeeded for ${targetPath}`)
          return true
        } catch (trashErr) {
          // 若在 Windows 抛出 FileOperation 等异常，优先尝试 Windows 原生 PowerShell 回收站降级
          if (isWin) {
            try {
              const ok = await this.deleteViaWindowsRecycleBin(targetPath)
              if (ok) {
                warn(`[ElectronStorageAdapter] shell.trashItem 失败 (${(trashErr as Error)?.message || trashErr})，已自动通过 Windows PowerShell 回收站降级成功: ${targetPath}`)
                return true
              }
            } catch (fallbackErr) {
              warn(`[ElectronStorageAdapter] Windows PowerShell DeleteFile fallback 失败:`, fallbackErr)
            }
          }
          error(`[ElectronStorageAdapter] shell.trashItem failed for ${targetPath}:`, trashErr)
          // 契约约定 deleteToTrash 只返回 boolean 不抛异常（与 HTTP/Memory 适配器一致）；
          // 回收站失败时绝不静默退化为永久删除
          return false
        }
      }

      // 2. Windows 无 shell.trashItem 时的降级方案
      if (isWin) {
        const ok = await this.deleteViaWindowsRecycleBin(targetPath)
        if (ok) {
          log(`[ElectronStorageAdapter] Windows PowerShell DeleteFile fallback succeeded for ${targetPath}`)
          return true
        }
      }
    } catch (e) {
      error(`[ElectronStorageAdapter] deleteToTrash failed for ${absolutePath}:`, e)
      return false
    }
    // 回收站能力不可用（非 Windows 且无 shell.trashItem）：返回 false 如实上报，
    // 绝不静默退化为永久删除——那是本函数上方注释明令禁止的契约，
    // 且调用方的删除记录 destination 会因此谎报为 os-trash
    warn(`[ElectronStorageAdapter] deleteToTrash 不可用（环境无回收站能力），如实报告失败: ${absolutePath}`)
    return false
  }

  private async deleteViaWindowsRecycleBin(filePath: string): Promise<boolean> {
    try {
      const req =
        (typeof window !== 'undefined' && (window as any).require)
        || (typeof require !== 'undefined' ? require : null)
      if (!req) return false
      const cp = req('child_process')
      if (!cp || typeof cp.exec !== 'function') return false

      const nativePath = filePath.replace(/\//g, '\\')
      const escaped = nativePath.replace(/'/g, "''")
      const cmd = `powershell -NoProfile -NonInteractive -Command "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')"`
      await new Promise<void>((resolve, reject) => {
        cp.exec(cmd, (err: any) => {
          if (err) reject(err)
          else resolve()
        })
      })
      return true
    } catch (err) {
      error('[ElectronStorageAdapter] deleteViaWindowsRecycleBin failed:', err)
      return false
    }
  }

  async list(dirPath: string): Promise<StorageEntry[]> {
    try {
      const realPath = this.resolveRealPath(dirPath)
      if (!this.fs.existsSync(realPath)) return []
      const entries = this.fs.readdirSync(realPath, { withFileTypes: true })
      return entries.map((entry: any) => {
        const isDir = typeof entry.isDirectory === 'function' ? entry.isDirectory() : Boolean(entry.isDir)
        const fullPath = this.pathLib.join(realPath, entry.name)
        let size = 0
        let updated = 0
        try {
          const st = this.fs.statSync(fullPath)
          size = st.size
          updated = st.mtimeMs || 0
        } catch (e) {}
        return {
          name: entry.name,
          isDir,
          size,
          updated,
        }
      })
    } catch (e) {
      error(`[ElectronStorageAdapter] list failed for ${dirPath}:`, e)
      return []
    }
  }
}
