import { Buffer } from 'node:buffer'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  blobToText,
  detectStorageAdapter,
  ElectronStorageAdapter,
  HttpStorageAdapter,
  MemoryStorageAdapter,
  ORIGINALS_STORAGE_RELATIVE,
  setStorageAdapter,
  StorageClient,
} from '../src/utils/storage'

describe('storage Module & Seam', () => {
  beforeEach(() => {
    setStorageAdapter(null)
    vi.clearAllMocks()
  })

  describe('memoryStorageAdapter', () => {
    it('supports in-memory CRUD and directory listing', async () => {
      const adapter = new MemoryStorageAdapter()
      const testBlob = new Blob(['hello world'], { type: 'text/plain' })

      // 1. Write
      await adapter.write('/data/assets/test.txt', testBlob)

      // 2. Stat
      const stat = await adapter.stat('/data/assets/test.txt')
      expect(stat).not.toBeNull()
      expect(stat?.size).toBe(testBlob.size)
      expect(stat?.isDir).toBe(false)

      // 3. Read
      const readBlob = await adapter.read('/data/assets/test.txt')
      expect(readBlob).not.toBeNull()
      expect(await blobToText(readBlob!)).toBe('hello world')

      // 4. List
      const list = await adapter.list('/data/assets')
      expect(list.length).toBe(1)
      expect(list[0].name).toBe('test.txt')

      // 5. Delete
      const deleted = await adapter.delete('/data/assets/test.txt')
      expect(deleted).toBe(true)
      expect(await adapter.stat('/data/assets/test.txt')).toBeNull()
    })
  })

  describe('storageClient Facade with MemoryStorageAdapter', () => {
    it('operates on assets and originals domain paths seamlessly', async () => {
      const memoryAdapter = new MemoryStorageAdapter()
      setStorageAdapter(memoryAdapter)

      const client = new StorageClient(() => memoryAdapter)

      const blob = new Blob(['sample-image'], { type: 'image/png' })
      await client.saveAsset('foo.png', blob)

      const stat = await client.statAsset('foo.png')
      expect(stat?.size).toBe(blob.size)

      const readBlob = await client.readAsset('foo.png')
      expect(await blobToText(readBlob!)).toBe('sample-image')

      // Originals
      const origPath = await client.saveOriginal('foo.png', blob)
      expect(origPath).toContain('storage/petal/siyuan-assets-manager/originals/')

      const readOrig = await client.readOriginal(origPath)
      expect(await blobToText(readOrig!)).toBe('sample-image')

      const originalsList = await client.listOriginals()
      expect(originalsList.length).toBe(1)
      expect(originalsList[0].name).toContain('foo.png')

      await client.deleteOriginal(origPath)
      const afterDel = await client.listOriginals()
      expect(afterDel.length).toBe(0)

      // Metadata Sidecar
      const mockMeta = {
        version: 1,
        originalStoragePath: origPath,
        renderedAssetName: 'foo.png',
        canvasSize: {
          width: 800,
          height: 600,
        },
        compressed: false,
        vectorData: { objects: [{ type: 'rect' }] },
        updatedAt: 12345678,
      }
      await client.saveAssetMetadata('foo.png', mockMeta)

      const readMeta = await client.readAssetMetadata('foo.png')
      expect(readMeta).toEqual(mockMeta)

      const metaList = await client.listAssetMetadata()
      expect(metaList.length).toBe(1)
      expect(metaList[0].assetName).toBe('foo.png')
      expect(metaList[0].metadata.renderedAssetName).toBe('foo.png')

      await client.deleteAssetMetadata('foo.png')
      const afterMetaDel = await client.listAssetMetadata()
      expect(afterMetaDel.length).toBe(0)
    })
  })

  describe('electronStorageAdapter', () => {
    it('calls fs methods with correct resolved paths', async () => {
      const mockFs = {
        existsSync: vi.fn().mockReturnValue(true),
        statSync: vi.fn().mockReturnValue({
          size: 1234,
          mtimeMs: 1600000000,
          isDirectory: () => false,
        }),
        readFileSync: vi.fn().mockReturnValue(Buffer.from('binary-data')),
        writeFileSync: vi.fn(),
        // 原子写（temp + rename）：write 落临时文件后同卷改名
        renameSync: vi.fn(),
        mkdirSync: vi.fn(),
        unlinkSync: vi.fn(),
        readdirSync: vi.fn().mockReturnValue([{
          name: 'file1.png',
          isDirectory: () => false,
        }]),
      }
      const mockPath = {
        join: (...parts: string[]) => parts.join('/'),
        dirname: (p: string) => p.split('/').slice(0, -1).join('/'),
      }

      const adapter = new ElectronStorageAdapter(mockFs, mockPath, '/workspace/data')

      const isWin = process.platform === 'win32'
      const expectedFile1 = isWin ? '\\workspace\\data\\assets\\file1.png' : '/workspace/data/assets/file1.png'

      const stat = await adapter.stat('/data/assets/file1.png')
      expect(stat?.size).toBe(1234)
      expect(mockFs.statSync).toHaveBeenCalledWith(expectedFile1)

      const blob = await adapter.read('/data/assets/file1.png')
      expect(blob).not.toBeNull()

      await adapter.write('/data/assets/new.png', new Blob(['new']))
      expect(mockFs.writeFileSync).toHaveBeenCalled()
      // 原子写序列：先写临时文件，再同卷 rename 到目标路径（SM-P2-05）
      expect(mockFs.renameSync).toHaveBeenCalledTimes(1)
      const [tmpPath, atomicTargetPath] = vi.mocked(mockFs.renameSync).mock.calls[0]
      expect(tmpPath).toContain('.tmp-')
      expect(atomicTargetPath).toBe(isWin ? '\\workspace\\data\\assets\\new.png' : '/workspace/data/assets/new.png')

      await adapter.delete('/data/assets/file1.png')
      expect(mockFs.unlinkSync).toHaveBeenCalledWith(expectedFile1)

      const list = await adapter.list('/data/assets')
      expect(list.length).toBe(1)
      expect(list[0].name).toBe('file1.png')
    })

    it('delegates deleteToTrash to electron shell.trashItem when available', async () => {
      const mockFs = {
        existsSync: vi.fn().mockReturnValue(true),
        unlinkSync: vi.fn(),
      }
      const mockPath = {
        join: (...parts: string[]) => parts.join('/'),
      }
      const mockTrashItem = vi.fn().mockResolvedValue(undefined);
      (window as any).require = vi.fn((mod: string) => {
        if (mod === 'electron') {
          return { shell: { trashItem: mockTrashItem } }
        }
        return {}
      })

      const adapter = new ElectronStorageAdapter(mockFs, mockPath, '/workspace/data')
      expect(adapter.isTrashSupported()).toBe(true)

      const ok = await adapter.deleteToTrash('/data/assets/trashme.png')
      expect(ok).toBe(true)
      const isWin = process.platform === 'win32'
      const expectedPath = isWin ? '\\workspace\\data\\assets\\trashme.png' : '/workspace/data/assets/trashme.png'
      expect(mockTrashItem).toHaveBeenCalledWith(expectedPath)
      expect(mockFs.unlinkSync).not.toHaveBeenCalled()

      // 清理全局 mock
      delete (window as any).require
    })

    it('falls back to PowerShell DeleteFile on Windows when shell.trashItem throws', async () => {
      if (process.platform !== 'win32') return

      const mockFs = {
        existsSync: vi.fn().mockReturnValue(true),
        unlinkSync: vi.fn(),
      }
      const mockPath = {
        join: (...parts: string[]) => parts.join('/'),
      }
      const mockExec = vi.fn((cmd, cb) => cb(null));
      (window as any).require = vi.fn((mod: string) => {
        if (mod === 'electron') {
          return {
            shell: {
              trashItem: vi.fn().mockRejectedValue(new Error('Failed to create FileOperation instance')),
            },
          }
        }
        if (mod === 'child_process') {
          return { exec: mockExec }
        }
        return {}
      })

      const adapter = new ElectronStorageAdapter(mockFs, mockPath, '/workspace/data')
      const ok = await adapter.deleteToTrash('/data/assets/fallback.png')
      expect(ok).toBe(true)
      expect(mockExec).toHaveBeenCalled()
      expect(mockExec.mock.calls[0][0]).toContain('Microsoft.VisualBasic.FileIO.FileSystem')

      delete (window as any).require
    })
  })

  describe('httpStorageAdapter trash support', () => {
    it('reports isTrashSupported as false', () => {
      const adapter = new HttpStorageAdapter()
      expect(adapter.isTrashSupported()).toBe(false)
    })
  })

  describe('httpStorageAdapter stat timestamp honesty', () => {
    it('reports updated as 0 when last-modified is absent, instead of Date.now()', async () => {
      const { HttpStorageAdapter } = await import('../src/utils/storage/http-adapter')
      const adapter = new HttpStorageAdapter()

      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true,
        headers: {
          get: (key: string) => (key === 'content-length' ? '2048' : null),
        },
      })))

      const stat = await adapter.stat('/data/assets/a.png')

      expect(stat).not.toBeNull()
      expect(stat!.size).toBe(2048)
      // 未知时间戳必须是 0，绝不能是当前时间——后者的语义是"刚刚改过"，
      // 会让依赖 mtime 做失效判定的增量缓存每次必然失配。
      expect(stat!.updated).toBe(0)

      vi.unstubAllGlobals()
    })

    it('parses last-modified into a real timestamp when present', async () => {
      const { HttpStorageAdapter } = await import('../src/utils/storage/http-adapter')
      const adapter = new HttpStorageAdapter()

      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true,
        headers: {
          get: (key: string) => {
            if (key === 'content-length') return '2048'
            if (key === 'last-modified') return 'Tue, 14 Nov 2023 22:13:20 GMT'
            return null
          },
        },
      })))

      const stat = await adapter.stat('/data/assets/a.png')

      expect(stat!.updated).toBe(Date.parse('Tue, 14 Nov 2023 22:13:20 GMT'))

      vi.unstubAllGlobals()
    })
  })

  describe('openOSRecycleBin', () => {
    // 实现按 process.platform / navigator.platform 分支，测试必须显式指定平台，
    // 否则断言结果会随宿主机操作系统漂移（此前只在 Windows 上恰好通过）。
    function stubPlatform(platform: NodeJS.Platform, navigatorPlatform: string) {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(navigatorPlatform)
    }

    afterEach(() => {
      delete (window as any).require
    })

    const SHELL_CASES = [
      {
        platform: 'win32' as NodeJS.Platform,
        nav: 'Win32',
        expected: 'shell:RecycleBinFolder',
      },
      {
        platform: 'darwin' as NodeJS.Platform,
        nav: 'MacIntel',
        expected: '~/.Trash',
      },
      {
        platform: 'linux' as NodeJS.Platform,
        nav: 'Linux x86_64',
        expected: 'trash:///',
      },
    ]

    it.each(SHELL_CASES)(
      'invokes electron.shell.openPath with the $platform recycle bin target',
      async ({
        platform,
        nav,
        expected,
      }) => {
        stubPlatform(platform, nav)
        const { openOSRecycleBin } = await import('../src/utils/storage')
        const mockOpenPath = vi.fn().mockResolvedValue('');
        (window as any).require = vi.fn((mod: string) => {
          if (mod === 'electron') {
            return { shell: { openPath: mockOpenPath } }
          }
          return {}
        })

        const ok = await openOSRecycleBin()
        expect(ok).toBe(true)
        expect(mockOpenPath).toHaveBeenCalledWith(expected)
      },
    )

    const FALLBACK_CASES = [
      {
        platform: 'win32' as NodeJS.Platform,
        nav: 'Win32',
        expected: 'start shell:RecycleBinFolder',
      },
      {
        platform: 'darwin' as NodeJS.Platform,
        nav: 'MacIntel',
        expected: 'open ~/.Trash',
      },
      {
        platform: 'linux' as NodeJS.Platform,
        nav: 'Linux x86_64',
        expected: 'xdg-open trash:///',
      },
    ]

    it.each(FALLBACK_CASES)(
      'falls back to the $platform shell command when electron.shell is unavailable',
      async ({
        platform,
        nav,
        expected,
      }) => {
        stubPlatform(platform, nav)
        const { openOSRecycleBin } = await import('../src/utils/storage')
        const mockExec = vi.fn();
        (window as any).require = vi.fn((mod: string) => {
          if (mod === 'child_process') {
            return { exec: mockExec }
          }
          return {}
        })

        const ok = await openOSRecycleBin()
        expect(ok).toBe(true)
        expect(mockExec).toHaveBeenCalledWith(expected)
      },
    )
  })

  // RF-004：适配器探测与门面回退补测（生产入口 defaultStorage 的适配器选择此前零覆盖）
  describe('detectStorageAdapter', () => {
    afterEach(() => {
      setStorageAdapter(null)
      delete (window as any).require
      delete (window as any).siyuan
    })

    it('returns the custom adapter when one is registered', () => {
      const custom = new MemoryStorageAdapter()
      setStorageAdapter(custom)
      expect(detectStorageAdapter()).toBe(custom)
    })

    it('selects the Electron adapter when node require provides fs/path and dataDir is known', () => {
      const fakeFs = { existsSync: () => true }
      const fakePath = { join: (...parts: string[]) => parts.join('/') }
      const requireMock = vi.fn((mod: string) => (mod === 'fs' ? fakeFs : fakePath));
      (window as any).require = requireMock;
      (window as any).siyuan = { config: { system: { dataDir: '/siyuan-data' } } }

      const adapter = detectStorageAdapter()
      expect(adapter).toBeInstanceOf(ElectronStorageAdapter)
      expect(requireMock.mock.calls).toEqual(expect.arrayContaining([['fs'], ['path']]))
    })

    it('derives dataDir from workspaceDir when system.dataDir is missing', () => {
      const fakePath = { join: (...parts: string[]) => parts.join('/') };
      (window as any).require = vi.fn((mod: string) => (mod === 'fs' ? {} : fakePath));
      (window as any).siyuan = { workspaceDir: '/workspace' }

      expect(detectStorageAdapter()).toBeInstanceOf(ElectronStorageAdapter)
    })

    it('falls back to the HTTP adapter when no data dir can be resolved', () => {
      // 注意：vitest/Node 环境下全局 require 存在（fs/path 可得），
      // HTTP 兜底的真实分支条件是"dataDir 与 workspaceDir 均解析不出"，而非"没有 require"
      expect(detectStorageAdapter()).toBeInstanceOf(HttpStorageAdapter)
    })
  })

  describe('deleteToTrash facade fallbacks', () => {
    function buildAdapter(withTrash: boolean) {
      return {
        stat: vi.fn(),
        read: vi.fn(),
        write: vi.fn(),
        delete: vi.fn().mockResolvedValue(true),
        list: vi.fn().mockResolvedValue([]),
        ...(withTrash ? { deleteToTrash: vi.fn().mockResolvedValue(true) } : {}),
      }
    }

    it('delegates to the adapter deleteToTrash when available', async () => {
      const adapter = buildAdapter(true)
      const client = new StorageClient(() => adapter as any)

      const canvasAssetPath = '/data/storage/petal/siyuan-canvas/x.canvas/assets/a.png'
      await expect(client.deleteToTrash(canvasAssetPath)).resolves.toBe(true)
      expect(adapter.deleteToTrash).toHaveBeenCalledWith(canvasAssetPath)
      expect(adapter.delete).not.toHaveBeenCalled()
    })

    it('falls back to plain delete when the adapter lacks trash support', async () => {
      const adapter = buildAdapter(false)
      const client = new StorageClient(() => adapter as any)

      await expect(client.deleteToTrash('/data/assets/pic.png')).resolves.toBe(true)
      expect(adapter.delete).toHaveBeenCalledWith('/data/assets/pic.png')
    })

    it('deleteAssetToTrash / deleteOriginalToTrash fall back with normalized domain paths', async () => {
      const adapter = buildAdapter(false)
      const client = new StorageClient(() => adapter as any)

      await expect(client.deleteAssetToTrash('pic.png')).resolves.toBe(true)
      expect(adapter.delete).toHaveBeenCalledWith('/data/assets/pic.png')

      await expect(client.deleteOriginalToTrash('orig.png')).resolves.toBe(true)
      expect(adapter.delete).toHaveBeenCalledWith(`/data/${ORIGINALS_STORAGE_RELATIVE}/orig.png`)
    })

    it('isTrashSupported reports false for adapters without the capability', () => {
      const adapter = buildAdapter(false)
      const client = new StorageClient(() => adapter as any)
      expect(client.isTrashSupported()).toBe(false)
    })
  })

  describe('readAssetMetadata robustness', () => {
    it('returns null for corrupt JSON payloads instead of throwing', async () => {
      const adapter = {
        read: vi.fn().mockResolvedValue(new Blob(['{invalid json'], { type: 'application/json' })),
      }
      const client = new StorageClient(() => adapter as any)

      await expect(client.readAssetMetadata('a.png')).resolves.toBeNull()
    })

    it('returns null when the metadata blob is missing or empty', async () => {
      const missing = { read: vi.fn().mockResolvedValue(null) }
      const clientA = new StorageClient(() => missing as any)
      await expect(clientA.readAssetMetadata('a.png')).resolves.toBeNull()

      const empty = { read: vi.fn().mockResolvedValue(new Blob([''])) }
      const clientB = new StorageClient(() => empty as any)
      await expect(clientB.readAssetMetadata('a.png')).resolves.toBeNull()
    })

    it('parses valid metadata payloads', async () => {
      const valid = JSON.stringify({
        version: 1,
        renderedAssetName: 'a.png',
        fabricJson: '{}',
      })
      const adapter = {
        read: vi.fn().mockResolvedValue(new Blob([valid], { type: 'application/json' })),
      }
      const client = new StorageClient(() => adapter as any)
      await expect(client.readAssetMetadata('a.png')).resolves.toMatchObject({ renderedAssetName: 'a.png' })
    })
  })
})

