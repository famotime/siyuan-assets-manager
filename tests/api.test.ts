import { fetchSyncPost } from 'siyuan'

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  deleteBlock,
  flushTransaction,
  getBlockAttrs,
  getBlockKramdown,
  getChildBlocks,
  HEAVY_SQL_GUARD,
  insertBlock,
  lsNotebooks,
  pushMsg,
  putFile,
  READ_DIR_GUARD,
  readDir,
  readDirGuarded,
  setBlockAttrs,
  sql,
  sqlGuarded,
  updateBlock,
} from '../src/api'

// api.ts 直接依赖 siyuan 包的 fetchSyncPost；vitest 将 'siyuan' 别名到 tests/mocks/siyuan.ts
// （静态壳，未提供 fetchSyncPost），此处用工厂 mock 注入可控实现，
// 使真实 api.ts 实现首次在测试中运行（其余套件均整模块 mock ../src/api）。
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(),
}))

const fetchSyncPostMock = vi.mocked(fetchSyncPost)

/** 构造内核成功响应 */
function kernelOk(data: any) {
  return {
    code: 0,
    msg: '',
    data,
  }
}

/** 构造内核错误响应（code !== 0） */
function kernelErr(msg: string) {
  return {
    code: -1,
    msg,
    data: undefined,
  }
}

describe('siyuan kernel api facade (real implementation)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('request contract', () => {
    it('returns null when the kernel responds with a non-zero code', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelErr('sql error') as any)
      await expect(sql('SELECT 1')).resolves.toBeNull()
      expect(fetchSyncPostMock).toHaveBeenCalledWith('/api/query/sql', { stmt: 'SELECT 1' })
    })

    it('normalizes missing data to an empty object', async () => {
      fetchSyncPostMock.mockResolvedValue({
        code: 0,
        msg: '',
        data: undefined,
      } as any)
      await expect(flushTransaction()).resolves.toEqual({})
    })

    it('passes through payload data on success', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk({ 'custom-key': 'v' }) as any)
      await expect(getBlockAttrs('block-1')).resolves.toEqual({ 'custom-key': 'v' })
      expect(fetchSyncPostMock).toHaveBeenCalledWith('/api/attr/getBlockAttrs', { id: 'block-1' })
    })
  })

  describe('getChildBlocks null/empty distinction', () => {
    it('returns null immediately for a falsy id without a kernel round trip', async () => {
      await expect(getChildBlocks('')).resolves.toBeNull()
      expect(fetchSyncPostMock).not.toHaveBeenCalled()
    })

    it('returns null when the payload is not an array (contract used by rollback anchor chain)', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk(undefined) as any)
      await expect(getChildBlocks('block-1')).resolves.toBeNull()

      fetchSyncPostMock.mockResolvedValue(kernelOk({ id: 'x' }) as any)
      await expect(getChildBlocks('block-1')).resolves.toBeNull()
    })

    it('distinguishes an empty container ([]) from failure (null)', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk([]) as any)
      await expect(getChildBlocks('block-1')).resolves.toEqual([])

      fetchSyncPostMock.mockResolvedValue(kernelOk([{
        id: 'child-1',
        type: 'p',
      }]) as any)
      await expect(getChildBlocks('block-1')).resolves.toEqual([{
        id: 'child-1',
        type: 'p',
      }])
    })
  })

  describe('putFile FormData assembly', () => {
    it('appends path/isDir/millisecond-precision modTime and the file payload', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk(null) as any)
      const blob = new Blob(['content'], { type: 'text/plain' })

      await putFile('data/assets/pic.png', false, blob)

      expect(fetchSyncPostMock).toHaveBeenCalledTimes(1)
      const [url, form] = fetchSyncPostMock.mock.calls[0]
      expect(url).toBe('/api/file/putFile')
      expect(form).toBeInstanceOf(FormData)
      expect(form.get('path')).toBe('data/assets/pic.png')
      expect(form.get('isDir')).toBe('false')
      // 内核按毫秒解析 modTime（kernel/api/file.go millisecond2Time）；
      // 传秒会让文件 mtime 落到 1970 年，污染依赖 mtime 的失效判定
      const modTime = Number(form.get('modTime'))
      expect(modTime).toBeGreaterThan(1e12)
      expect(Math.abs(modTime - Date.now())).toBeLessThan(60_000)
      // jsdom 的 FormData.append 会把 Blob 规范化为 File，按内容大小断言
      const fileField = form.get('file') as File
      expect(fileField).toBeInstanceOf(File)
      expect(fileField.size).toBe(blob.size)
    })

    it('omits the file field for directory creation', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk(null) as any)
      await putFile('data/assets/subdir', true)
      const form = fetchSyncPostMock.mock.calls[0][1] as FormData
      expect(form.get('isDir')).toBe('true')
      expect(form.get('file')).toBeNull()
    })
  })

  describe('guarded heavy requests wiring', () => {
    it('wires sqlGuarded through the real request pipeline', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk([{ id: 'row-1' }]) as any)
      await expect(sqlGuarded('SELECT id FROM blocks')).resolves.toEqual([{ id: 'row-1' }])
      expect(fetchSyncPostMock).toHaveBeenCalledWith('/api/query/sql', { stmt: 'SELECT id FROM blocks' })
    })

    it('does not retry when the kernel answers with a non-zero code (immediate null passthrough)', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelErr('busy') as any)
      await expect(sqlGuarded('SELECT 1')).resolves.toBeNull()
      expect(fetchSyncPostMock).toHaveBeenCalledTimes(1)
    })

    it('wires readDirGuarded through the real request pipeline', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk([{
        name: 'a.png',
        isDir: false,
        size: 1,
        updated: 2,
      }]) as any)
      await expect(readDirGuarded('/data/assets')).resolves.toEqual([
        {
          name: 'a.png',
          isDir: false,
          size: 1,
          updated: 2,
        },
      ])
      expect(fetchSyncPostMock).toHaveBeenCalledWith('/api/file/readDir', { path: '/data/assets' })
    })

    it('keeps the heavy-scan guard contract: no auto retry after timeout', () => {
      expect(HEAVY_SQL_GUARD.retries).toBe(0)
      expect(READ_DIR_GUARD.retries).toBe(1)
    })
  })

  describe('block operation payloads', () => {
    it('updateBlock posts dataType/data/id to the kernel endpoint', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk([{}]) as any)
      await updateBlock('markdown', '# hi', 'block-1')
      expect(fetchSyncPostMock).toHaveBeenCalledWith('/api/block/updateBlock', {
        dataType: 'markdown',
        data: '# hi',
        id: 'block-1',
      })
    })

    it('deleteBlock / insertBlock / setBlockAttrs / getBlockKramdown hit their endpoints', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk(null) as any)

      await deleteBlock('block-1')
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/block/deleteBlock', { id: 'block-1' })

      await insertBlock('markdown', 'text', { nextID: 'n-1' })
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/block/insertBlock', {
        dataType: 'markdown',
        data: 'text',
        nextID: 'n-1',
        previousID: '',
        parentID: '',
      })

      await setBlockAttrs('block-1', { key: 'v' })
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/attr/setBlockAttrs', {
        id: 'block-1',
        attrs: { key: 'v' },
      })

      await getBlockKramdown('block-1')
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/block/getBlockKramdown', { id: 'block-1' })
    })

    it('readDir / pushMsg / lsNotebooks hit their endpoints', async () => {
      fetchSyncPostMock.mockResolvedValue(kernelOk([]) as any)

      await readDir('/data/assets')
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/file/readDir', { path: '/data/assets' })

      await pushMsg('hello', 3000)
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/notification/pushMsg', {
        msg: 'hello',
        timeout: 3000,
      })

      await lsNotebooks()
      expect(fetchSyncPostMock).toHaveBeenLastCalledWith('/api/notebook/lsNotebooks', {})
    })
  })
})
