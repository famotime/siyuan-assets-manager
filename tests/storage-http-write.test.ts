import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { HttpStorageAdapter } from '../src/utils/storage/http-adapter'

/**
 * HTTP 适配器写入/删除可靠性（SM-P1-12）。
 *
 * 独立成文件：需要整模块 mock ../src/api（putFile/removeFile），
 * 不能污染 storage.test.ts 里走内存适配器的既有用例。
 */

const putFileMock = vi.fn()
const removeFileMock = vi.fn()
const readDirGuardedMock = vi.fn()

vi.mock('../src/api', () => ({
  putFile: (...args: any[]) => putFileMock(...args),
  removeFile: (...args: any[]) => removeFileMock(...args),
  readDirGuarded: (...args: any[]) => readDirGuardedMock(...args),
}))

function makeBlob(): Blob {
  return new Blob(['hello'], { type: 'image/png' })
}

describe('httpStorageAdapter write 可靠性', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('主路径成功时不再调用 putFile 兜底', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        code: 0,
        msg: '',
      }),
    })))

    const adapter = new HttpStorageAdapter()
    await adapter.write('/data/assets/a.png', makeBlob())

    expect(putFileMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('主路径失败且兜底 putFile 也失败（code!=0）时必须抛错，不得假成功', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('network down')
    }))
    putFileMock.mockResolvedValue({
      code: -1,
      msg: 'disk full',
    })

    const adapter = new HttpStorageAdapter()
    await expect(adapter.write('/data/assets/a.png', makeBlob()))
      .rejects
      .toThrow('disk full')

    expect(putFileMock).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('兜底 putFile 返回 null（request 封装失败语义）同样视为失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        code: 1,
        msg: 'bad path',
      }),
    })))
    putFileMock.mockResolvedValue(null)

    const adapter = new HttpStorageAdapter()
    await expect(adapter.write('/data/assets/a.png', makeBlob())).rejects.toThrow()
    vi.unstubAllGlobals()
  })

  it('主路径失败但兜底成功时正常返回', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('network down')
    }))
    putFileMock.mockResolvedValue({
      code: 0,
      msg: '',
    })

    const adapter = new HttpStorageAdapter()
    await expect(adapter.write('/data/assets/a.png', makeBlob())).resolves.toBeUndefined()
    vi.unstubAllGlobals()
  })
})

describe('httpStorageAdapter delete 可靠性', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('removeFile 返回 null（内核 code!=0 不抛错）时必须报告失败', async () => {
    removeFileMock.mockResolvedValue(null)

    const adapter = new HttpStorageAdapter()
    await expect(adapter.delete('/data/assets/a.png')).resolves.toBe(false)
  })

  it('removeFile 成功（request 返回 {}）时报告成功', async () => {
    removeFileMock.mockResolvedValue({})

    const adapter = new HttpStorageAdapter()
    await expect(adapter.delete('/data/assets/a.png')).resolves.toBe(true)
  })

  it('removeFile 抛异常（网络错误）时报告失败', async () => {
    removeFileMock.mockRejectedValue(new TypeError('offline'))

    const adapter = new HttpStorageAdapter()
    await expect(adapter.delete('/data/assets/a.png')).resolves.toBe(false)
  })

  it('deleteToTrash 在 HTTP 模式下遵循相同的失败语义', async () => {
    removeFileMock.mockResolvedValue(null)

    const adapter = new HttpStorageAdapter()
    await expect(adapter.deleteToTrash('/data/assets/a.png')).resolves.toBe(false)
  })
})
