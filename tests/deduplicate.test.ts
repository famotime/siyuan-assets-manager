import type {
  IDuplicateGroup,
  IDuplicateItem,
  IImageFeature,
} from '../src/utils/deduplicate'

import type {
  AssetInfo,
  BlockRef,
} from '../src/utils/siyuan-db'
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  captureAttributeViewAssetCells,
  replaceAssetInAttributeViews,
} from '../src/utils/attribute-view'
import { createEmptyFingerprintStore } from '../src/utils/dedup-fingerprint-store'
import {
  batchNormalizeDuplicateGroups,
  calculateDHashSimilarity,
  calculateGroupRedundantSize,
  calculateHammingDistance,
  carryOverGroupState,
  clearDeduplicateCache,
  clusterBySimilarity,
  computeDHashFromGrayscale,
  computeFileHash,
  DEDUP_CACHE_VERSION,
  deriveGroupId,
  dHashPairKey,
  groupBySize,



  isImageFile,
  loadDeduplicateCache,
  normalizeDuplicateGroup,
  pickCanonicalAsset,
  saveDeduplicateCache,
  scanDuplicates,
  scoreAssetCandidate,
} from '../src/utils/deduplicate'
import { getDeletionHistory } from '../src/utils/deletion-logger'
import {
  deleteAsset,
  readAssetFile,
} from '../src/utils/file-system'
import * as pluginContext from '../src/utils/plugin-context'
import {
  getImageBlockReEditData,
  queryCurrentAssetBlockReferences,
  replaceAssetInBlocks,
  setImageBlockReEditData,
  verifyAssetZeroReferences,
} from '../src/utils/siyuan-block'

vi.mock('../src/utils/file-system', () => ({
  readAssetFile: vi.fn(),
  deleteAsset: vi.fn(),
  isTrashSupported: vi.fn().mockReturnValue(true),
}))

vi.mock('../src/utils/siyuan-block', () => ({
  replaceAssetInBlocks: vi.fn(),
  queryCurrentAssetBlockReferences: vi.fn().mockResolvedValue([]),
  verifyAssetZeroReferences: vi.fn().mockResolvedValue({
    isClean: true,
    remainingBlocks: [],
  }),
  getImageBlockReEditData: vi.fn(),
  setImageBlockReEditData: vi.fn(),
}))

vi.mock('../src/utils/attribute-view', () => ({
  replaceAssetInAttributeViews: vi.fn().mockResolvedValue(0),
  captureAttributeViewAssetCells: vi.fn().mockResolvedValue(new Map()),
}))

const readAssetFileMock = vi.mocked(readAssetFile)
const deleteAssetMock = vi.mocked(deleteAsset)
const replaceAssetInBlocksMock = vi.mocked(replaceAssetInBlocks)
const queryCurrentAssetBlockReferencesMock = vi.mocked(queryCurrentAssetBlockReferences)
const verifyAssetZeroReferencesMock = vi.mocked(verifyAssetZeroReferences)
const replaceAssetInAttributeViewsMock = vi.mocked(replaceAssetInAttributeViews)
const captureAttributeViewAssetCellsMock = vi.mocked(captureAttributeViewAssetCells)
const getImageBlockReEditDataMock = vi.mocked(getImageBlockReEditData)
const setImageBlockReEditDataMock = vi.mocked(setImageBlockReEditData)

function makeAsset(name: string, size: number, refCount = 0, opts: Partial<AssetInfo> = {}): AssetInfo {
  const refs: BlockRef[] = []
  for (let i = 0; i < refCount; i++) {
    refs.push({
      id: `block-${name}-${i}`,
      root_id: `doc-${name}`,
      box: 'box-1',
      content: '',
      markdown: `![img](assets/${name})`,
      path: '/doc.sy',
    })
  }
  return {
    name,
    size,
    updated: 1700000000000,
    isDir: false,
    references: refs,
    refCount,
    docCount: refCount > 0 ? 1 : 0,
    isReEditable: false,
    isOriginal: false,
    ...opts,
  }
}

describe('deduplicate utils', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    queryCurrentAssetBlockReferencesMock.mockResolvedValue([])
    verifyAssetZeroReferencesMock.mockResolvedValue({
      isClean: true,
      remainingBlocks: [],
    })
    replaceAssetInAttributeViewsMock.mockResolvedValue(0)
    // 物理删除成功是默认前提（deleteAsset 的返回值此前被忽略，现已作为判定依据）
    deleteAssetMock.mockResolvedValue(true)
    captureAttributeViewAssetCellsMock.mockResolvedValue(new Map())
  })

  describe('isImageFile', () => {
    it('correctly identifies image extensions', () => {
      expect(isImageFile('foo.PNG')).toBe(true)
      expect(isImageFile('bar.jpg')).toBe(true)
      expect(isImageFile('baz.webp')).toBe(true)
      expect(isImageFile('test.svg')).toBe(true)
      expect(isImageFile('doc.pdf')).toBe(false)
      expect(isImageFile('audio.mp3')).toBe(false)
      expect(isImageFile('')).toBe(false)
    })
  })

  describe('groupBySize', () => {
    it('groups assets with matching file size >= 2 and filters out unique sizes', () => {
      const a1 = makeAsset('a1.png', 1024)
      const a2 = makeAsset('a2.png', 1024)
      const b1 = makeAsset('b1.png', 2048)
      const c1 = makeAsset('c1.png', 4096)
      const c2 = makeAsset('c2.png', 4096)
      const c3 = makeAsset('c3.png', 4096)
      const d1 = makeAsset('d1.png', 0) // 0 bytes ignored

      const map = groupBySize([a1, a2, b1, c1, c2, c3, d1])
      expect(map.size).toBe(2)
      expect(map.get(1024)?.length).toBe(2)
      expect(map.get(4096)?.length).toBe(3)
      expect(map.has(2048)).toBe(false)
      expect(map.has(0)).toBe(false)
    })
  })

  describe('computeFileHash', () => {
    it('generates consistent hash for identical blob contents', async () => {
      const blob1 = new Blob(['hello siyuan assets manager'])
      const blob2 = new Blob(['hello siyuan assets manager'])
      const blob3 = new Blob(['different content'])

      const hash1 = await computeFileHash(blob1)
      const hash2 = await computeFileHash(blob2)
      const hash3 = await computeFileHash(blob3)

      expect(hash1).toBe(hash2)
      expect(hash1).not.toBe(hash3)
      expect(hash1.length).toBeGreaterThan(0)
    })
  })

  describe('dHash and similarity calculation', () => {
    it('computes 64-bit dHash from 8x9 grayscale matrix', () => {
      // 8 rows of 9 columns
      const grayMatrix: number[][] = []
      for (let r = 0; r < 8; r++) {
        grayMatrix.push([100, 90, 80, 70, 60, 50, 40, 30, 20]) // All left > right -> '11111111'
      }
      const hash = computeDHashFromGrayscale(grayMatrix)
      expect(hash).toBe('1'.repeat(64))
    })

    it('calculates Hamming distance and similarity accurately', () => {
      const hashA = '1'.repeat(64)
      const hashB = '1'.repeat(64)
      expect(calculateHammingDistance(hashA, hashB)).toBe(0)
      expect(calculateDHashSimilarity(hashA, hashB)).toBe(1.0)

      const hashC = '0'.repeat(64)
      expect(calculateHammingDistance(hashA, hashC)).toBe(64)
      expect(calculateDHashSimilarity(hashA, hashC)).toBe(0.0)

      // 4 bits different -> similarity = 1 - 4/64 = 0.9375
      const hashD = `0000${'1'.repeat(60)}`
      expect(calculateHammingDistance(hashA, hashD)).toBe(4)
      expect(calculateDHashSimilarity(hashA, hashD)).toBe(0.9375)
    })
  })

  describe('scoring and canonical asset selection', () => {
    it('prioritizes re-editable, then refCount, then size/resolution', () => {
      const normal = makeAsset('normal.png', 1000, 1)
      const highlyReferenced = makeAsset('popular.png', 1000, 5)
      const reEditable = makeAsset('vector.png', 1000, 1, { isReEditable: true })

      const scoreNormal = scoreAssetCandidate(normal)
      const scorePopular = scoreAssetCandidate(highlyReferenced)
      const scoreReEdit = scoreAssetCandidate(reEditable)

      expect(scorePopular).toBeGreaterThan(scoreNormal)
      expect(scoreReEdit).toBeGreaterThan(scorePopular)
    })

    it('pickCanonicalAsset selects the highest scoring asset', () => {
      const item1: IDuplicateItem = {
        asset: makeAsset('a.png', 1000, 1),
        score: 150,
        isCanonical: false,
      }
      const item2: IDuplicateItem = {
        asset: makeAsset('b.png', 1000, 5),
        score: 550,
        isCanonical: false,
      }
      const item3: IDuplicateItem = {
        asset: makeAsset('c.png', 1000, 0),
        score: 50,
        isCanonical: false,
      }

      const canonicalName = pickCanonicalAsset([item1, item2, item3])
      expect(canonicalName).toBe('b.png')
    })

    it('calculateGroupRedundantSize sums up non-canonical file sizes', () => {
      const items: IDuplicateItem[] = [
        {
          asset: makeAsset('a.png', 1000),
          score: 100,
          isCanonical: true,
        },
        {
          asset: makeAsset('b.png', 1000),
          score: 50,
          isCanonical: false,
        },
        {
          asset: makeAsset('c.png', 1000),
          score: 50,
          isCanonical: false,
        },
      ]
      expect(calculateGroupRedundantSize(items, 'a.png')).toBe(2000)
    })
  })

  describe('scanDuplicates', () => {
    it('scans exact duplicate files based on content hash', async () => {
      const assetA = makeAsset('imgA.png', 5000, 2)
      const assetB = makeAsset('imgB.png', 5000, 1)
      const assetC = makeAsset('imgC.png', 2000, 1)

      readAssetFileMock.mockImplementation(async (name: string) => {
        if (name === 'imgA.png' || name === 'imgB.png') {
          return new Blob(['same binary content'])
        }
        return new Blob(['unique content for C'])
      })

      const {
        exactGroups,
        similarGroups,
      } = await scanDuplicates([assetA, assetB, assetC])

      expect(exactGroups.length).toBe(1)
      expect(exactGroups[0].items.length).toBe(2)
      expect(exactGroups[0].canonicalAssetName).toBe('imgA.png') // imgA has 2 refs vs imgB 1 ref
      expect(exactGroups[0].redundantCount).toBe(1)
      expect(exactGroups[0].redundantSize).toBe(5000)
    })

    it('returns empty result when abortSignal is aborted immediately', async () => {
      const assetA = makeAsset('imgA.png', 5000, 2)
      const assetB = makeAsset('imgB.png', 5000, 1)

      const res = await scanDuplicates([assetA, assetB], {
        abortSignal: { aborted: true },
      })

      expect(res.exactGroups).toEqual([])
      expect(res.similarGroups).toEqual([])
    })

    it('reuses fingerprints on a second scan without re-reading unchanged files', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      expect(first.stats.computed).toBeGreaterThan(0)
      const callsAfterFirst = readAssetFileMock.mock.calls.length

      const second = await scanDuplicates(assets, { fingerprints: first.fingerprints })

      expect(readAssetFileMock.mock.calls.length).toBe(callsAfterFirst)
      expect(second.stats.computed).toBe(0)
      expect(second.stats.reused).toBeGreaterThan(0)
      expect(second.exactGroups.length).toBe(first.exactGroups.length)
      expect(second.exactGroups[0].id).toBe(first.exactGroups[0].id)
    })

    it('recomputes only the file whose updated timestamp changed', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      const callsAfterFirst = readAssetFileMock.mock.calls.length

      const bumped = [
        {
          ...assets[0],
          updated: assets[0].updated + 1,
        },
        assets[1],
      ]
      await scanDuplicates(bumped, { fingerprints: first.fingerprints })

      expect(readAssetFileMock.mock.calls.length - callsAfterFirst).toBe(1)
    })

    it('recomputes everything when forceRehash is set', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      readAssetFileMock.mockClear()

      const second = await scanDuplicates(assets, {
        fingerprints: first.fingerprints,
        forceRehash: true,
      })

      expect(second.stats.reused).toBe(0)
      expect(readAssetFileMock.mock.calls.length).toBeGreaterThan(0)
    })

    it('discards every stale field when an entry is invalidated', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)

      // 伪造一条"size/updated 不符但字段齐全"的旧条目
      const poisoned = createEmptyFingerprintStore()
      poisoned.entries['dup1.png'] = {
        size: 1,
        updated: 1,
        sha256: 'stale-hash',
        dHash: '0000',
        width: 1,
        height: 1,
      }

      const second = await scanDuplicates(assets, { fingerprints: poisoned })

      // 失效条目必须被整体替换：陈旧 sha256 不得残留，否则会与 dup2 误配成一组
      expect(second.fingerprints.entries['dup1.png'].sha256).not.toBe('stale-hash')
      expect(second.fingerprints.entries['dup1.png'].size).toBe(500)
      // 失效条目必须被整体替换：陈旧 dHash 不得残留。
      // 陈旧 dHash 不会自愈——阶段三的 cached?.dHash 分支会直接采用它，
      // 可能把文件归入错误的相似组，用户据此合并即误删。
      expect(second.fingerprints.entries['dup1.png'].dHash).toBeUndefined()
      expect(second.fingerprints.entries['dup1.png'].width).toBeUndefined()
      expect(second.fingerprints.entries['dup1.png'].height).toBeUndefined()
      expect(second.exactGroups.length).toBe(1)
      expect(second.exactGroups[0].items.length).toBe(2)
    })

    it('recomputes score for reused fingerprints so canonical follows fresh refCount', async () => {
      // 最高风险用例：若 score 被误缓存，canonical 会停留在过期推荐上，
      // 用户据此合并将丢失引用数更多的那个文件。
      const assets = [makeAsset('dup1.png', 500, 1), makeAsset('dup2.png', 500, 0)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      expect(first.exactGroups[0].canonicalAssetName).toBe('dup1.png')

      // 文件字节未变（size/updated 不变，指纹应全命中），但引用数反转
      const refsChanged = [
        {
          ...assets[0],
          refCount: 0,
          docCount: 0,
          references: [],
        },
        {
          ...assets[1],
          refCount: 5,
          docCount: 3,
          references: [],
        },
      ]
      const second = await scanDuplicates(refsChanged, { fingerprints: first.fingerprints })

      expect(second.stats.reused).toBeGreaterThan(0)
      expect(second.exactGroups[0].canonicalAssetName).toBe('dup2.png')
      expect(second.exactGroups[0].items.find((i) => i.asset.name === 'dup2.png')!.score)
        .toBeGreaterThan(second.exactGroups[0].items.find((i) => i.asset.name === 'dup1.png')!.score)
    })

    it('prunes fingerprints for assets no longer present', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      expect(first.fingerprints.entries['dup1.png']).toBeDefined()

      const second = await scanDuplicates([assets[0]], { fingerprints: first.fingerprints })

      expect(second.fingerprints.entries['dup2.png']).toBeUndefined()
    })

    it('reuses cached perceptual hashes without re-reading image files', async () => {
      // jsdom 不为 blob URL 触发 onload/onerror，且无 canvas 后端，
      // 因此 computeImageDHash 只能由自身的 1500ms 看门狗超时兜底、resolve 出 null。
      // 阶段三的复用路径只能靠"直接注入 dHash 指纹"来覆盖——
      // 这恰好也是最纯粹的形式：两个文件 size 不同（不进精确候选），
      // 但 dHash 相同，应当直接聚为相似组且全程零文件读取。
      const assets = [makeAsset('a.png', 100), makeAsset('b.png', 200)]
      const seeded = createEmptyFingerprintStore()
      seeded.entries['a.png'] = {
        size: 100,
        updated: assets[0].updated,
        dHash: '0'.repeat(64),
      }
      seeded.entries['b.png'] = {
        size: 200,
        updated: assets[1].updated,
        dHash: '0'.repeat(64),
      }

      const result = await scanDuplicates(assets, { fingerprints: seeded })

      expect(readAssetFileMock).not.toHaveBeenCalled()
      expect(result.stats.reused).toBe(2)
      expect(result.stats.computed).toBe(0)
      expect(result.similarGroups.length).toBe(1)
      expect(result.similarGroups[0].items.length).toBe(2)
      expect(result.similarGroups[0].similarity).toBe(1)
    })

    it('returns merged fingerprints but no groups, and skips pruning, when aborted', async () => {
      const assets = Array.from({ length: 6 }, (_, i) => makeAsset(`d${i}.png`, 500))
      const abortSignal = { aborted: false }

      // 中止点由读取次数驱动，不依赖进度回调的触发时机，
      // 因此该用例在串行（Task 5）与并发（Task 6）两种实现下都稳定
      readAssetFileMock.mockImplementation(async () => {
        abortSignal.aborted = true
        return new Blob(['same-bytes'])
      })

      const seeded = createEmptyFingerprintStore()
      seeded.entries['ghost.png'] = {
        size: 9,
        updated: 9,
      } // 不在 assets 中

      const result = await scanDuplicates(assets, {
        fingerprints: seeded,
        abortSignal,
      })

      expect(result.exactGroups).toEqual([])
      expect(result.similarGroups).toEqual([])
      // 中止路径不得裁剪：按不完整集合删除会误伤有效指纹。
      // ghost.png 本来会被完整扫描裁掉，此处必须存活。
      expect(result.fingerprints.entries['ghost.png']).toBeDefined()
      // 但本次已算出的条目不得被丢弃
      expect(Object.keys(result.fingerprints.entries).length).toBeGreaterThan(1)
    })

    it('respects an injected concurrency limit for the hashing phase', async () => {
      const assets = Array.from({ length: 12 }, (_, i) => makeAsset(`d${i}.png`, 500))
      let inFlight = 0
      let peak = 0

      readAssetFileMock.mockImplementation(async () => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((r) => setTimeout(r, 3))
        inFlight--
        return new Blob(['same-bytes'])
      })

      await scanDuplicates(assets, { concurrency: { hash: 2 } })

      expect(peak).toBeLessThanOrEqual(2)
      expect(peak).toBeGreaterThan(1)
    })

    it('falls back to defaults when concurrency is absent or malformed', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      await expect(scanDuplicates(assets, { concurrency: {} })).resolves.toBeDefined()
      await expect(
        scanDuplicates(assets, {
          concurrency: {
            hash: Number.NaN,
            decode: -1,
          },
        }),
      ).resolves.toBeDefined()
    })

    it('reports combined reuse and recompute counts in progress messages', async () => {
      const assets = [makeAsset('dup1.png', 500), makeAsset('dup2.png', 500)]
      readAssetFileMock.mockResolvedValue(new Blob(['same-bytes']))

      const first = await scanDuplicates(assets)
      const messages: string[] = []
      await scanDuplicates(assets, {
        fingerprints: first.fingerprints,
        onProgress: (p) => messages.push(p.message),
      })

      // 必须断言真实计数，而非消息模板里的 "复用" 字样：
      // 模板恒含该词，只匹配它会在重用计数恒为 0 时照样通过。
      // 第二次扫描两条指纹均有效（size/updated 未变），故为 复用 2 / 重算 0。
      expect(messages.some((m) => m.includes('复用 2 个指纹，重算 0 个'))).toBe(true)
    })
  })

  describe('normalization workflow', () => {
    it('normalizes single duplicate group: replaces references, syncs reedit metadata, and deletes redundant file', async () => {
      const canonical = makeAsset('main.png', 4000, 2, {
        isReEditable: true,
        reEditBlockId: 'canonical-block-id',
      })
      const redundant = makeAsset('copy.png', 4000, 1)

      const group: IDuplicateGroup = {
        id: 'exact_1',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 10500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 150,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      const mockReEditMeta = {
        version: 1,
        renderedAssetName: 'main.png',
        originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/orig.png',
        fabricJson: '{"objects":[]}',
      }
      getImageBlockReEditDataMock.mockResolvedValue(mockReEditMeta)

      const stats = await normalizeDuplicateGroup(group)

      expect(replaceAssetInBlocksMock).toHaveBeenCalledWith(
        redundant.references,
        'copy.png',
        'main.png',
        // 合并时必须顺带采集替换前快照，供逆向回退精确还原
        expect.objectContaining({ captureSnapshots: expect.anything() }),
      )
      expect(deleteAssetMock).toHaveBeenCalledWith('copy.png')
      expect(stats.affectedBlocksCount).toBe(1)
      expect(stats.affectedDocsCount).toBe(1)
      expect(stats.deletedFilesCount).toBe(1)
      expect(stats.freedBytes).toBe(4000)
      expect(group.isProcessed).toBe(true)
    })

    it('aborts and does not delete file if pre-delete double check finds remaining references', async () => {
      const canonical = makeAsset('main.png', 4000, 1)
      const redundant = makeAsset('copy.png', 4000, 1)

      const group: IDuplicateGroup = {
        id: 'exact_safe_check',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      // 模拟情况：第一次查询引用（合并不变），第二次在删除前二次复核时发现真实仍有残留引用未清干净
      queryCurrentAssetBlockReferencesMock.mockResolvedValueOnce([]) // 步骤 1: 动态全库实时查询最新引用
      verifyAssetZeroReferencesMock.mockResolvedValueOnce({
        isClean: false,
        remainingBlocks: [
          {
            id: 'residual-block-id',
            root_id: 'doc-1',
            box: 'box-1',
            content: '',
            markdown: '![residual](assets/copy.png)',
            path: '/doc.sy',
          },
        ],
      })

      const stats = await normalizeDuplicateGroup(group)

      // 安全拦截不再中断整批，而是如实计入失败数并保持该组未处理状态
      expect(stats.failedItemsCount).toBe(1)
      expect(stats.deletedFilesCount).toBe(0)
      expect(group.isProcessed).toBeFalsy()

      // 绝不能调用物理文件删除！
      expect(deleteAssetMock).not.toHaveBeenCalled()

      // 但引用可能已被改写，必须留下可回退记录（否则出现"改了引用却没日志"的不可回退状态）
      const history = await getDeletionHistory()
      const batch = history.find((b) => b.items.some((it) => it.partialFailure))
      expect(batch).toBeTruthy()
      const record = batch!.items.find((it) => it.partialFailure)!
      expect(record.canonicalName).toBe('main.png')
      expect(record.partialFailure).toBe(true)
      expect(record.failureReason).toContain('去重安全拦截')
    })

    it('records pre-merge markdown/attribute snapshots and database cells for precise rollback', async () => {
      const canonical = makeAsset('main.png', 4000, 1)
      const redundant = makeAsset('copy.png', 4000, 1)
      const cell = {
        viewId: 'av-1',
        keyId: 'key-cover',
        rowId: 'row-1',
        originalAssetContents: ['assets/copy.png'],
      }

      // 真实实现会在替换时回填快照
      replaceAssetInBlocksMock.mockImplementation(async (refs: any, _old: string, _new: string, opts: any) => {
        opts?.captureSnapshots?.markdown && (opts.captureSnapshots.markdown[refs[0].id] = '![img](assets/copy.png)')
        opts?.captureSnapshots?.attrs
        && (opts.captureSnapshots.attrs[refs[0].id] = { 'title-img': 'assets/copy.png' })
      })
      captureAttributeViewAssetCellsMock.mockResolvedValue(new Map([['copy.png', [cell]]]) as any)

      const group: IDuplicateGroup = {
        id: 'exact_snapshots',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      await normalizeDuplicateGroup(group)

      expect(captureAttributeViewAssetCellsMock).toHaveBeenCalledWith(['copy.png'])

      const history = await getDeletionHistory()
      const batch = history.find((b) => b.items.some((it) => it.canonicalName === 'main.png'))
      const record = batch!.items.find((it) => it.fileName === 'copy.png')!

      expect(record.originalMarkdownSnippets).toEqual({ 'block-copy.png-0': '![img](assets/copy.png)' })
      expect(record.originalIalSnapshots).toEqual({ 'block-copy.png-0': { 'title-img': 'assets/copy.png' } })
      expect(record.affectedViews).toEqual([cell])
      expect(record.partialFailure).toBeUndefined()
    })

    it('keeps a rollback record when the physical deletion fails', async () => {
      const canonical = makeAsset('main.png', 4000, 1)
      const redundant = makeAsset('copy.png', 4000, 1)
      deleteAssetMock.mockResolvedValue(false)

      const group: IDuplicateGroup = {
        id: 'exact_delete_fail',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      const stats = await normalizeDuplicateGroup(group)

      expect(stats.failedItemsCount).toBe(1)
      expect(stats.deletedFilesCount).toBe(0)

      const history = await getDeletionHistory()
      const batch = history.find((b) => b.items.some((it) => it.partialFailure))
      const record = batch!.items.find((it) => it.partialFailure)!
      expect(record.fileName).toBe('copy.png')
      expect(record.affectedBlocks?.length).toBe(1)
      expect(record.failureReason).toContain('删除冗余资源')
    })

    it('combines fresh block references from live query when cached references are empty or stale', async () => {
      const canonical = makeAsset('main.png', 4000, 1)
      // 模拟快照中 references 为空（例如新写文档引用了 copy.png）
      const redundant = makeAsset('copy.png', 4000, 0)

      const group: IDuplicateGroup = {
        id: 'exact_live_query',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      const liveRef: BlockRef = {
        id: 'live-block-99',
        root_id: 'doc-live',
        box: 'box-1',
        content: '',
        markdown: '![img](assets/copy.png)',
        path: '/live.sy',
      }

      queryCurrentAssetBlockReferencesMock
        .mockResolvedValueOnce([liveRef]) // 实时动态补充
        .mockResolvedValueOnce([]) // 删除前复核无残留

      const stats = await normalizeDuplicateGroup(group)

      expect(replaceAssetInBlocksMock).toHaveBeenCalledWith(
        [liveRef],
        'copy.png',
        'main.png',
        expect.objectContaining({ captureSnapshots: expect.anything() }),
      )
      expect(deleteAssetMock).toHaveBeenCalledWith('copy.png')
      expect(stats.affectedBlocksCount).toBe(1)
      expect(stats.affectedDocsCount).toBe(1)
      expect(stats.deletedFilesCount).toBe(1)
    })

    it('successfully normalizes when verifyAssetZeroReferences confirms zero real references despite SQLite index delay', async () => {
      const canonical = makeAsset('main.png', 4000, 1)
      const redundant = makeAsset('copy.png', 4000, 1)

      const group: IDuplicateGroup = {
        id: 'exact_sqlite_delay',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: canonical,
            score: 500,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }

      // 模拟经过 AST 真实验证确认无真实残留
      verifyAssetZeroReferencesMock.mockResolvedValueOnce({
        isClean: true,
        remainingBlocks: [],
      })

      const stats = await normalizeDuplicateGroup(group)

      expect(deleteAssetMock).toHaveBeenCalledWith('copy.png')
      expect(group.isProcessed).toBe(true)
      expect(stats.deletedFilesCount).toBe(1)
    })

    it('batchNormalizeDuplicateGroups aggregates stats across multiple groups', async () => {
      const g1: IDuplicateGroup = {
        id: 'g1',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'g1_main.png',
        items: [
          {
            asset: makeAsset('g1_main.png', 1000, 1),
            score: 200,
            isCanonical: true,
          },
          {
            asset: makeAsset('g1_copy.png', 1000, 1),
            score: 100,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 1000,
      }
      const g2: IDuplicateGroup = {
        id: 'g2',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'g2_main.png',
        items: [
          {
            asset: makeAsset('g2_main.png', 2000, 0),
            score: 100,
            isCanonical: true,
          },
          {
            asset: makeAsset('g2_copy.png', 2000, 0),
            score: 50,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 2000,
      }

      const progressCallback = vi.fn()
      const stats = await batchNormalizeDuplicateGroups([g1, g2], undefined, progressCallback)

      expect(stats.deletedFilesCount).toBe(2)
      expect(stats.freedBytes).toBe(3000)
      expect(progressCallback).toHaveBeenCalledTimes(2)
      expect(g1.isProcessed).toBe(true)
      expect(g2.isProcessed).toBe(true)
    })

    // RF-004：归一化降级分支补测
    it('rejects when the canonical asset name is missing', async () => {
      const group: IDuplicateGroup = {
        id: 'exact_no_canonical',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: '',
        items: [{
          asset: makeAsset('a.png', 1000, 0),
          score: 100,
          isCanonical: true,
        }],
        redundantCount: 0,
        redundantSize: 0,
      }

      await expect(normalizeDuplicateGroup(group)).rejects.toThrow()
    })

    it('continues normalization when AV cell snapshot capture fails (falls back to by-name replacement)', async () => {
      const redundant = makeAsset('copy.png', 4000, 0)
      const group: IDuplicateGroup = {
        id: 'exact_av_fail',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: makeAsset('main.png', 4000, 0),
            score: 100,
            isCanonical: true,
          },
          {
            asset: redundant,
            score: 50,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }
      captureAttributeViewAssetCellsMock.mockRejectedValueOnce(new Error('av scan failed'))

      const stats = await normalizeDuplicateGroup(group)

      // 快照失败只降级告警，不阻断合并：文件删除与批次记录照常完成
      expect(captureAttributeViewAssetCellsMock).toHaveBeenCalledWith(['copy.png'])
      expect(deleteAssetMock).toHaveBeenCalledWith('copy.png')
      expect(stats.deletedFilesCount).toBe(1)
      expect(stats.failedItemsCount).toBe(0)
      expect(group.isProcessed).toBe(true)
    })

    it('marks the item as failed without deleting the file when AV replacement throws', async () => {
      const group: IDuplicateGroup = {
        id: 'exact_av_replace_fail',
        mode: 'exact',
        similarity: 1.0,
        canonicalAssetName: 'main.png',
        items: [
          {
            asset: makeAsset('main.png', 4000, 0),
            score: 100,
            isCanonical: true,
          },
          {
            asset: makeAsset('copy.png', 4000, 0),
            score: 50,
            isCanonical: false,
          },
        ],
        redundantCount: 1,
        redundantSize: 4000,
      }
      replaceAssetInAttributeViewsMock.mockRejectedValueOnce(new Error('av replace failed'))

      const stats = await normalizeDuplicateGroup(group)

      // AV 替换失败 → 该条目按失败处理：物理文件保留（引用可能已被部分改写，留待用户处理）
      expect(deleteAssetMock).not.toHaveBeenCalled()
      expect(stats.deletedFilesCount).toBe(0)
      expect(stats.failedItemsCount).toBe(1)
      expect(group.isProcessed).toBe(false)
    })
  })

  describe('clusterBySimilarity', () => {
    const feat = (name: string, dHash: string, width = 100, height = 80): IImageFeature => ({
      asset: makeAsset(name, 1000),
      dHash,
      width,
      height,
      score: 100,
    })

    it('clusters features whose similarity meets the threshold (boundary inclusive)', () => {
      const a = feat('a.png', 'abcd')
      const b = feat('b.png', 'abcd')
      const {
        clusters,
        pairSimilarity,
      } = clusterBySimilarity([a, b], 1.0)
      expect(clusters).toHaveLength(1)
      expect(clusters[0]).toHaveLength(2)
      expect(pairSimilarity.get(dHashPairKey('abcd', 'abcd'))).toBe(1)
    })

    it('keeps dissimilar features as singleton clusters', () => {
      // 汉明距离按字符计：8 字符全异 → dist 8 → 相似度 0.875 < 0.9
      const a = feat('a.png', 'aaaaaaaa')
      const b = feat('b.png', 'ffffffff')
      const { clusters } = clusterBySimilarity([a, b], 0.9)
      expect(clusters).toHaveLength(2)
      expect(clusters[0]).toHaveLength(1)
      expect(clusters[1]).toHaveLength(1)
    })

    it('merges chains transitively into one cluster', () => {
      const a = feat('a.png', 'abcd')
      const b = feat('b.png', 'abcd')
      const c = feat('c.png', 'abcd')
      const { clusters } = clusterBySimilarity([a, b, c], 0.9)
      expect(clusters).toHaveLength(1)
      expect(clusters[0]).toHaveLength(3)
    })

    it('records pair similarities keyed by dHash pair (identical hashes share one cache entry)', () => {
      const a = feat('a.png', 'abcd')
      const b = feat('b.png', 'abcd')
      const c = feat('c.png', 'ffff')
      const { pairSimilarity } = clusterBySimilarity([a, b, c], 0.9)
      // 缓存键是 dHash 对：a/b 的 dHash 相同 → (a,c) 与 (b,c) 共享同一键
      expect(pairSimilarity.size).toBe(2)
      expect(pairSimilarity.get(dHashPairKey('abcd', 'abcd'))).toBe(1)
      expect(pairSimilarity.get(dHashPairKey('abcd', 'ffff'))).toBeDefined()
      expect(pairSimilarity.get(dHashPairKey('ffff', 'abcd'))).toBeDefined()
    })
  })

  describe('deriveGroupId', () => {
    const mk = (names: string[]): IDuplicateItem[] =>
      names.map((name) => ({
        asset: makeAsset(name, 100),
        score: 0,
        isCanonical: false,
      }))

    it('is independent of member order', () => {
      const a = deriveGroupId('exact', mk(['a.png', 'b.png', 'c.png']))
      const b = deriveGroupId('exact', mk(['c.png', 'a.png', 'b.png']))
      expect(a).toBe(b)
    })

    it('differs when the member set changes', () => {
      const a = deriveGroupId('exact', mk(['a.png', 'b.png']))
      const b = deriveGroupId('exact', mk(['a.png', 'b.png', 'c.png']))
      expect(a).not.toBe(b)
    })

    it('differs across modes for the same members', () => {
      const items = mk(['a.png', 'b.png'])
      expect(deriveGroupId('exact', items)).not.toBe(deriveGroupId('similar', items))
    })

    it('is prefixed by mode and stable in format', () => {
      const id = deriveGroupId('similar', mk(['a.png', 'b.png']))
      expect(id).toMatch(/^similar_[0-9a-f]{8}$/)
    })
  })

  describe('carryOverGroupState', () => {
    const makeGroup = (
      id: string,
      flags: { isIgnored?: boolean, isProcessed?: boolean } = {},
    ): IDuplicateGroup => ({
      id,
      mode: 'exact',
      similarity: 1.0,
      canonicalAssetName: 'a.png',
      items: [
        {
          asset: makeAsset('a.png', 100),
          score: 0,
          isCanonical: true,
        },
        {
          asset: makeAsset('b.png', 100),
          score: 0,
          isCanonical: false,
        },
      ],
      redundantCount: 1,
      redundantSize: 100,
      ...flags,
    })

    it('copies ignored / processed flags onto groups whose id is unchanged', () => {
      const prev = [
        makeGroup('exact_aaaaaaaa', { isIgnored: true }),
        makeGroup('exact_bbbbbbbb', { isProcessed: true }),
      ]
      const next = [makeGroup('exact_aaaaaaaa'), makeGroup('exact_bbbbbbbb')]

      expect(carryOverGroupState(next, prev)).toBe(2)
      expect(next[0].isIgnored).toBe(true)
      expect(next[0].isProcessed).toBeFalsy()
      expect(next[1].isProcessed).toBe(true)
      expect(next[1].isIgnored).toBeFalsy()
    })

    it('leaves a group with a brand-new id pending and uncounted', () => {
      const prev = [makeGroup('exact_aaaaaaaa', { isIgnored: true })]
      const next = [makeGroup('exact_cccccccc')]

      expect(carryOverGroupState(next, prev)).toBe(0)
      expect(next[0].isIgnored).toBeFalsy()
      expect(next[0].isProcessed).toBeFalsy()
    })
  })

  describe('deduplicate persistence cache', () => {
    let pluginStore: Map<string, any>

    beforeEach(() => {
      // loadDeduplicateCache 在 plugin.loadData 判定失败后会回落到 localStorage。
      // 不在此清空，测试就依赖同组用例的执行顺序（上一个用例的 clearDeduplicateCache
      // 恰好清了 localStorage）才能成立——单独跑本 describe 会读到陈旧条目。
      localStorage.clear()
      pluginStore = new Map<string, any>()
      pluginContext.usePlugin({
        saveData: async (file: string, data: any) => { pluginStore.set(file, data) },
        loadData: async (file: string) => pluginStore.get(file) ?? null,
        removeData: async (file: string) => { pluginStore.delete(file) },
      } as any)
    })

    it('saves and loads deduplicate cache to/from storage', async () => {
      const mockCache = {
        version: DEDUP_CACHE_VERSION,
        lastScanTime: 1700000000000,
        similarityThreshold: 95,
        exactGroups: [
          {
            id: 'exact_1',
            mode: 'exact' as const,
            similarity: 1.0,
            canonicalAssetName: 'a.png',
            items: [],
            redundantCount: 1,
            redundantSize: 1024,
          },
        ],
        similarGroups: [],
      }

      const saveOk = await saveDeduplicateCache(mockCache)
      expect(saveOk).toBe(true)

      const loaded = await loadDeduplicateCache()
      expect(loaded).not.toBeNull()
      expect(loaded?.lastScanTime).toBe(1700000000000)
      expect(loaded?.exactGroups.length).toBe(1)
      expect(loaded?.exactGroups[0].canonicalAssetName).toBe('a.png')

      const clearOk = await clearDeduplicateCache()
      expect(clearOk).toBe(true)

      const afterClear = await loadDeduplicateCache()
      expect(afterClear).toBeNull()
    })

    it('rejects a cache written by an older schema version', async () => {
      await saveDeduplicateCache({
        version: 1,
        lastScanTime: 1700000000000,
        similarityThreshold: 95,
        exactGroups: [],
        similarGroups: [],
      } as any)

      // v1 缓存直接丢弃：本版本不迁移 isIgnored/isProcessed
      expect(await loadDeduplicateCache()).toBeNull()
    })
  })
})
