import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  lsNotebooks,
  readDir,
  sql,
} from '../src/api'
import { invalidateCatalogCache } from '../src/utils/asset-catalog'
import {
  calculateTotalCleanup,
  filterAssets,
} from '../src/utils/asset-list'
import {
  attachReEditMetadata,
  countReferencedDocs,
  formatReadableDocPath,
  getAllAssetsInfo,
  getAssetInfoByName,
  getNotebookMap,
  getOrphanOriginals,
  isCanvasRef,
  isStandaloneDatabaseRef,
} from '../src/utils/siyuan-db'

vi.mock('../src/api', () => {
  const readDir = vi.fn()
  const sql = vi.fn()
  return {
    readDir,
    readDirGuarded: readDir,
    sql,
    sqlGuarded: sql,
    removeFile: vi.fn(),
    lsNotebooks: vi.fn(),
  }
})

const readDirMock = vi.mocked(readDir)
const sqlMock = vi.mocked(sql)
const lsNotebooksMock = vi.mocked(lsNotebooks)

describe('siyuan asset database helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 库存缓存会让相邻用例读到上一个用例的数据，逐例失效
    invalidateCatalogCache()
    vi.stubGlobal('window', {})
    vi.stubGlobal('fetch', vi.fn(async () => ({
      headers: {
        get: () => '2048',
      },
      ok: true,
    })))
  })

  it('builds asset info from physical files and block references', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [
          {
            name: 'a.png',
            size: 10,
            updated: 1,
            isDir: false,
          },
          {
            name: 'folder',
            size: 0,
            updated: 1,
            isDir: true,
          },
          {
            name: 'b.pdf',
            size: 0,
            updated: 2,
            isDir: false,
          },
        ]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return []
      }
      return [
        {
          id: 'block-1',
          root_id: 'doc-1',
          box: 'box',
          content: '',
          markdown: '![a](assets/a.png) assets/a.png [b](assets/b.pdf)',
          path: '/doc1.sy',
        },
        {
          id: 'block-2',
          root_id: 'doc-2',
          box: 'box',
          content: '',
          markdown: '![a2](assets/a.png)',
          path: '/doc2.sy',
        },
      ]
    })

    const result = await getAllAssetsInfo()

    expect(result.map((item) => item.name)).toEqual(['a.png', 'b.pdf'])
    expect(result.find((item) => item.name === 'a.png')).toMatchObject({
      size: 10,
      refCount: 2,
      docCount: 2,
    })
    expect(result.find((item) => item.name === 'b.pdf')).toMatchObject({
      size: 2048,
      refCount: 1,
      docCount: 1,
    })
  })

  it('counts distinct referenced documents instead of reference blocks', () => {
    const ref = (id: string, rootId: string) => ({
      id,
      root_id: rootId,
      box: 'box',
      content: '',
      markdown: '',
      path: '/doc.sy',
    })

    // 同一篇文档里的多个块只算一篇文档
    expect(countReferencedDocs([ref('b-1', 'doc-1'), ref('b-2', 'doc-1')])).toBe(1)
    expect(countReferencedDocs([ref('b-1', 'doc-1'), ref('b-2', 'doc-2')])).toBe(2)
    expect(countReferencedDocs([])).toBe(0)
  })

  it('classifies canvas and standalone-database pseudo references', () => {
    const ref = (id: string, rootId: string, path = '/doc.sy') => ({
      id,
      root_id: rootId,
      box: '',
      content: '',
      markdown: '',
      path,
    })

    // 画布引用：id 带 canvas: 前缀，或 root_id 为 .canvas 画布路径
    expect(isCanvasRef(ref('canvas:/data/storage/petal/siyuan-canvas/a.canvas:node-1', '/data/storage/petal/siyuan-canvas/a.canvas'))).toBe(true)
    expect(isCanvasRef(ref('blk-1', '/data/storage/petal/siyuan-canvas/b.canvas'))).toBe(true)
    expect(isCanvasRef(ref('blk-1', 'doc-1'))).toBe(false)

    // 独立数据库伪引用：av- 占位 id 且 id === root_id，无法作为文档打开
    expect(isStandaloneDatabaseRef(ref('av-20240101120000-abcdef', 'av-20240101120000-abcdef'))).toBe(true)
    // 嵌入文档的数据库引用：真实块 id 与 root_id，可正常跳转
    expect(isStandaloneDatabaseRef(ref('av-block-1', 'doc-1'))).toBe(false)
    expect(isStandaloneDatabaseRef(ref('blk-1', 'doc-1'))).toBe(false)
    expect(isStandaloneDatabaseRef(ref('', ''))).toBe(false)
  })

  it('formats readable doc path starting from notebook name', () => {
    expect(formatReadableDocPath('我的笔记本', '/前端/Vue3/组件通信.sy')).toBe('我的笔记本/前端/Vue3/组件通信.sy')
    expect(formatReadableDocPath('知识库', '日常笔记/今日心得')).toBe('知识库/日常笔记/今日心得')
    expect(formatReadableDocPath('默认笔记本', '')).toBe('默认笔记本')
    expect(formatReadableDocPath('', '/前端/Vue3.sy', '/fallback.sy')).toBe('/前端/Vue3.sy')
    expect(formatReadableDocPath('', '', '/fallback.sy')).toBe('/fallback.sy')
  })

  it('attaches reedit metadata to matching asset', () => {
    const map = new Map<string, any>()
    map.set('annotated.png', {
      name: 'annotated.png',
      isReEditable: false,
    })

    attachReEditMetadata(map, [
      {
        blockId: 'b-100',
        rootId: 'doc-1',
        metadata: {
          version: 1,
          originalStoragePath: 'storage/.../orig.png',
          renderedAssetName: 'annotated.png',
          canvasSize: {
            width: 100,
            height: 100,
          },
          compressed: false,
          vectorData: { objects: [] },
          updatedAt: 1000,
        },
      },
    ])

    const asset = map.get('annotated.png')
    expect(asset.isReEditable).toBe(true)
    expect(asset.reEditBlockId).toBe('b-100')
    expect(asset.originalStoragePath).toBe('storage/.../orig.png')
  })

  it('scans orphan originals', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [{
          name: 'rend.png',
          size: 100,
          isDir: false,
        }]
      }
      if (path.includes('originals')) {
        return [
          {
            name: 'active.png',
            size: 100,
            isDir: false,
          },
          {
            name: 'orphan.png',
            size: 200,
            isDir: false,
          },
        ]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-1',
            root_id: 'doc-1',
            ial: '{: id="b-1" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/active.png\\",\\"renderedAssetName\\":\\"rend.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      return [
        {
          id: 'b-1',
          root_id: 'doc-1',
          markdown: '![rend](assets/rend.png)',
        },
      ]
    })

    const {
      orphans,
      totalCount,
      totalSize,
    } = await getOrphanOriginals()
    expect(totalCount).toBe(1)
    expect(totalSize).toBe(200)
    expect(orphans[0].name).toBe('orphan.png')
  })

  it('returns empty assets when readDir returns no files', async () => {
    readDirMock.mockResolvedValue(null)

    await expect(getAllAssetsInfo()).resolves.toEqual([])
    expect(sqlMock).not.toHaveBeenCalled()
  })

  it('builds notebook map from lsNotebooks and fallback to window.siyuan.notebooks', async () => {
    lsNotebooksMock.mockResolvedValue({
      notebooks: [
        {
          id: 'box-1',
          name: '工作笔记',
        },
        {
          id: 'box-2',
          name: '生活随笔',
        },
      ],
    } as any)

    const map = await getNotebookMap()
    expect(map.get('box-1')).toBe('工作笔记')
    expect(map.get('box-2')).toBe('生活随笔')

    // 当 lsNotebooks 失败或为空时，从 window.siyuan.notebooks 兜底
    lsNotebooksMock.mockRejectedValue(new Error('network error'))
    vi.stubGlobal('window', {
      siyuan: {
        notebooks: [{
          id: 'box-fallback',
          name: '备用笔记本',
        }],
      },
    })

    const fallbackMap = await getNotebookMap()
    expect(fallbackMap.get('box-fallback')).toBe('备用笔记本')
  })

  it('builds single asset info by exact parsed references with hpath and readablePath', async () => {
    lsNotebooksMock.mockResolvedValue({
      notebooks: [{
        id: 'box-1',
        name: '我的笔记本',
      }],
    } as any)

    sqlMock.mockResolvedValue([
      {
        id: 'block-1',
        root_id: 'doc-1',
        box: 'box-1',
        content: '',
        markdown: 'assets/a+b(1).png assets/aXb(1).png',
        path: '/doc.sy',
        hpath: '/前端/Vue3',
      },
    ])

    const result = await getAssetInfoByName('a+b(1).png')

    expect(result).toMatchObject({
      name: 'a+b(1).png',
      size: 2048,
      refCount: 1,
      docCount: 1,
      isOriginal: false,
    })
    expect(result?.references[0]).toMatchObject({
      id: 'block-1',
      hpath: '/前端/Vue3',
      readablePath: '我的笔记本/前端/Vue3',
    })
  })

  it('does not interpolate the asset name into the reference lookup SQL', async () => {
    sqlMock.mockResolvedValue([])

    // 含单引号、LIKE 通配符的文件名，插值进 SQL 会导致语句报错或通配符误匹配
    await getAssetInfoByName("o'brien 100%_chart.png")

    const referenceLookup = sqlMock.mock.calls
      .map(([statement]) => statement)
      .find((statement) => statement.includes('markdown LIKE'))

    expect(referenceLookup).toBeDefined()
    expect(referenceLookup).not.toContain("o'brien")
    expect(referenceLookup).not.toContain('100%')
  })

  it('aggregates original images into getAllAssetsInfo and links references', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [{
          name: 'annotated.png',
          size: 500,
          updated: 1,
          isDir: false,
        }]
      }
      if (path.includes('originals')) {
        return [
          {
            name: '100_orig.png',
            size: 1000,
            updated: 2,
            isDir: false,
          },
          {
            name: 'orphan_orig.png',
            size: 800,
            updated: 3,
            isDir: false,
          },
        ]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-edit-1',
            root_id: 'doc-1',
            ial: '{: id="b-edit-1" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/100_orig.png\\",\\"renderedAssetName\\":\\"annotated.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      return [
        {
          id: 'b-edit-1',
          root_id: 'doc-1',
          box: 'box1',
          content: '',
          markdown: '![edit](assets/annotated.png)',
          path: '/doc1.sy',
        },
      ]
    })

    const allAssets = await getAllAssetsInfo()
    expect(allAssets).toHaveLength(3)

    const rendered = allAssets.find((a) => a.name === 'annotated.png')
    expect(rendered).toMatchObject({
      name: 'annotated.png',
      isReEditable: true,
      isOriginal: false,
      docCount: 1,
    })

    const origUsed = allAssets.find((a) => a.name === '100_orig.png')
    expect(origUsed).toMatchObject({
      name: '100_orig.png',
      isOriginal: true,
      docCount: 1,
      refCount: 1,
    })
    expect(origUsed?.references[0].id).toBe('b-edit-1')

    const origOrphan = allAssets.find((a) => a.name === 'orphan_orig.png')
    expect(origOrphan).toMatchObject({
      name: 'orphan_orig.png',
      isOriginal: true,
      docCount: 0,
      refCount: 0,
    })
  })

  it('queries original asset info directly by name in getAssetInfoByName', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path.includes('originals')) {
        return [{
          name: 'my_orig.png',
          size: 1234,
          updated: 10,
          isDir: false,
        }]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-2',
            root_id: 'doc-2',
            ial: '{: id="b-2" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/my_orig.png\\",\\"renderedAssetName\\":\\"r.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      return []
    })

    const result = await getAssetInfoByName('my_orig.png')
    expect(result).toMatchObject({
      name: 'my_orig.png',
      size: 1234,
      isOriginal: true,
      docCount: 0, // 因为 r.png 物理文件未在 blocks 中有效引用，所以 docCount 正确为 0
    })
  })

  it('correctly sets original image docCount to 0 when rendered image was deleted', async () => {
    // 假设 /data/assets 下已经删除了二次编辑图片
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [] // 渲染图片已被删除
      }
      if (path.includes('originals')) {
        return [{
          name: 'my_orig.png',
          size: 1000,
          updated: 1,
          isDir: false,
        }]
      }
      return []
    })

    // 但思源数据库中残留了该块的 custom-asset-reedit 属性
    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-deleted',
            root_id: 'doc-1',
            ial: '{: id="b-deleted" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/my_orig.png\\",\\"renderedAssetName\\":\\"deleted_rendered.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      return []
    })

    const allAssets = await getAllAssetsInfo()
    expect(allAssets).toHaveLength(1)

    const originalAsset = allAssets[0]
    expect(originalAsset.name).toBe('my_orig.png')
    expect(originalAsset.isOriginal).toBe(true)
    // 核心断言：当渲染图片被删除后，原始底图的引用数必须正确为 0，不再显示为 1！
    expect(originalAsset.docCount).toBe(0)
    expect(originalAsset.refCount).toBe(0)
    expect(originalAsset.references).toHaveLength(0)

    // 孤立底图扫描也能正确识别出该底图为孤立底图
    const {
      orphans,
      totalCount,
    } = await getOrphanOriginals()
    expect(totalCount).toBe(1)
    expect(orphans[0].name).toBe('my_orig.png')
  })

  it('keeps original image as active (not orphan, not in unreferenced, not in cleanup) when edited image has document references', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [{
          name: 'annotated_2.png',
          size: 500,
          updated: 1,
          isDir: false,
        }]
      }
      if (path.includes('originals')) {
        return [{
          name: 'my_orig_2.png',
          size: 1200,
          updated: 2,
          isDir: false,
        }]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-attr-1',
            root_id: 'doc-attr',
            ial: '{: id="b-attr-1" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/my_orig_2.png\\",\\"renderedAssetName\\":\\"annotated_2.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      // 模拟编辑后图片被两个不同的文档块引用（块 ID 与属性绑定的 b-attr-1 不同，例如被复制或移动）
      return [
        {
          id: 'b-content-1',
          root_id: 'doc-1',
          box: 'box1',
          content: '',
          markdown: '![edit](assets/annotated_2.png)',
          path: '/doc1.sy',
        },
        {
          id: 'b-content-2',
          root_id: 'doc-2',
          box: 'box2',
          content: '',
          markdown: '![edit2](assets/annotated_2.png)',
          path: '/doc2.sy',
        },
      ]
    })

    // 1. 验证 getAllAssetsInfo 正确聚合引用
    const allAssets = await getAllAssetsInfo()
    expect(allAssets).toHaveLength(2)

    const origAsset = allAssets.find((a) => a.name === 'my_orig_2.png')
    expect(origAsset).toBeDefined()
    expect(origAsset?.isOriginal).toBe(true)
    expect(origAsset?.docCount).toBe(2)
    expect(origAsset?.refCount).toBe(2)
    expect(origAsset?.references.map((r) => r.id)).toEqual(['b-content-1', 'b-content-2'])

    // 2. 验证 getOrphanOriginals 判定其为活跃文件（非孤立）
    const {
      orphans,
      totalCount,
    } = await getOrphanOriginals()
    expect(totalCount).toBe(0)
    expect(orphans).toHaveLength(0)

    // 3. 验证未引用筛选条件下不包含该原始底图
    const unreferencedList = filterAssets(allAssets, {
      searchQuery: '',
      filterType: 'unreferenced',
    })
    expect(unreferencedList.some((a) => a.name === 'my_orig_2.png')).toBe(false)

    // 4. 验证一键清理汇总中不包含该原始底图
    const cleanupSummary = calculateTotalCleanup(allAssets)
    expect(cleanupSummary.orphanOriginalsCount).toBe(0)
    expect(cleanupSummary.orphanOriginals.some((a) => a.name === 'my_orig_2.png')).toBe(false)

    // 5. 验证 getAssetInfoByName 单查同样具有正确的文档引用数
    const singleOrigInfo = await getAssetInfoByName('my_orig_2.png')
    expect(singleOrigInfo?.docCount).toBe(2)
    expect(singleOrigInfo?.refCount).toBe(2)
  })

  it('identifies original image as orphan when edited image has 0 document references', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [{
          name: 'unreferenced_edit.png',
          size: 500,
          updated: 1,
          isDir: false,
        }]
      }
      if (path.includes('originals')) {
        return [{
          name: 'orphan_orig.png',
          size: 1200,
          updated: 2,
          isDir: false,
        }]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return [
          {
            id: 'b-attr-old',
            root_id: 'doc-attr',
            ial: '{: id="b-attr-old" custom-asset-reedit="{\\"version\\":1,\\"originalStoragePath\\":\\"storage/petal/siyuan-assets-manager/originals/orphan_orig.png\\",\\"renderedAssetName\\":\\"unreferenced_edit.png\\",\\"canvasSize\\":{\\"width\\":100,\\"height\\":100},\\"compressed\\":false,\\"vectorData\\":{\\"objects\\":[]},\\"updatedAt\\":123}"}',
          },
        ]
      }
      // 数据库中没有任何块引用 unreferenced_edit.png
      return []
    })

    const allAssets = await getAllAssetsInfo()
    const origAsset = allAssets.find((a) => a.name === 'orphan_orig.png')
    expect(origAsset).toBeDefined()
    expect(origAsset?.docCount).toBe(0)

    // 孤立底图扫描应识别为孤立
    const {
      orphans,
      totalCount,
    } = await getOrphanOriginals()
    expect(totalCount).toBe(1)
    expect(orphans[0].name).toBe('orphan_orig.png')

    // 未引用筛选应包含此孤立底图
    const unreferencedList = filterAssets(allAssets, {
      searchQuery: '',
      filterType: 'unreferenced',
    })
    expect(unreferencedList.some((a) => a.name === 'orphan_orig.png')).toBe(true)

    // 清理汇总中应将其包含在 orphanOriginals
    const cleanupSummary = calculateTotalCleanup(allAssets)
    expect(cleanupSummary.orphanOriginalsCount).toBe(1)
    expect(cleanupSummary.orphanOriginals[0].name).toBe('orphan_orig.png')
  })

  it('does not treat HTML-embedded video/audio references as orphans', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [
          {
            name: 'movie.mp4',
            size: 900,
            updated: 1,
            isDir: false,
          },
          {
            name: 'song.mp3',
            size: 400,
            updated: 1,
            isDir: false,
          },
        ]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return []
      }
      // 思源对视频/音频导出的是 HTML 标签，而不是 markdown 图片/链接
      return [
        {
          id: 'b-media',
          root_id: 'doc-1',
          box: 'box1',
          content: '',
          markdown: [
            '<video controls="controls" src="assets/movie.mp4"></video>',
            '<audio controls="controls" src="assets/song.mp3"></audio>',
          ].join('\n'),
          path: '/doc1.sy',
        },
      ]
    })

    const allAssets = await getAllAssetsInfo()
    expect(allAssets.find((a) => a.name === 'movie.mp4')?.docCount).toBe(1)
    expect(allAssets.find((a) => a.name === 'song.mp3')?.docCount).toBe(1)

    const cleanupSummary = calculateTotalCleanup(allAssets)
    expect(cleanupSummary.unreferencedCount).toBe(0)
  })

  it('does not treat an inline-referenced asset as an orphan that cleanup would delete', async () => {
    readDirMock.mockImplementation(async (path: string) => {
      if (path === '/data/assets') {
        return [{
          name: 'inline.png',
          size: 300,
          updated: 1,
          isDir: false,
        }]
      }
      return []
    })

    sqlMock.mockImplementation(async (query: string) => {
      if (query.includes('custom-asset-reedit')) {
        return []
      }
      // 图片紧跟文字、且闭合括号后没有空白，是最容易被漏掉的引用形式
      return [
        {
          id: 'b-inline',
          root_id: 'doc-1',
          box: 'box1',
          content: '',
          markdown: '这是![截图](assets/inline.png)说明文字',
          path: '/doc1.sy',
        },
      ]
    })

    const allAssets = await getAllAssetsInfo()
    const asset = allAssets.find((a) => a.name === 'inline.png')
    expect(asset?.docCount).toBe(1)
    expect(asset?.refCount).toBe(1)

    // 关键：不能被「未引用」筛选命中，否则一键清理会直接删掉仍在使用的图片
    const unreferenced = filterAssets(allAssets, {
      searchQuery: '',
      filterType: 'unreferenced',
    })
    expect(unreferenced.some((a) => a.name === 'inline.png')).toBe(false)

    const cleanupSummary = calculateTotalCleanup(allAssets)
    expect(cleanupSummary.unreferencedCount).toBe(0)
    expect(cleanupSummary.unreferencedAssets).toHaveLength(0)
  })

  it('extracts asset references from block ial attributes such as document title-img or icon', async () => {
    const assetsMap = new Map([
      ['cover.png', {
        name: 'cover.png',
        size: 100,
        updated: 1,
        isDir: false,
        references: [],
        refCount: 0,
        docCount: 0,
      }],
      ['icon.png', {
        name: 'icon.png',
        size: 50,
        updated: 1,
        isDir: false,
        references: [],
        refCount: 0,
        docCount: 0,
      }],
    ])

    const blocks = [
      {
        id: 'doc-block-1',
        root_id: 'doc-1',
        box: 'box-1',
        content: '',
        markdown: '',
        ial: '{: id="doc-block-1" title-img="assets/cover.png" icon="assets/icon.png"}',
        path: '/doc.sy',
        hpath: '/知识库/主页',
      },
    ]

    const { attachBlockReferences } = await import('../src/utils/siyuan-db')
    attachBlockReferences(assetsMap as any, blocks)

    expect(assetsMap.get('cover.png')?.refCount).toBe(1)
    expect(assetsMap.get('icon.png')?.refCount).toBe(1)
    expect(assetsMap.get('cover.png')?.references[0].id).toBe('doc-block-1')
  })

  it('retrieves database attribute view references in getAssetInfoByName', async () => {
    sqlMock.mockImplementation(async (query: string) => {
      // 模拟 blocks 表中没有普通 markdown 引用
      return []
    })

    const avModule = await import('../src/utils/attribute-view')
    vi.spyOn(avModule, 'resolveAttributeViewReferences').mockResolvedValue(
      new Map([
        [
          'db_pic.png',
          [
            {
              id: 'av-block-2',
              root_id: 'doc-2',
              box: 'box-1',
              content: '[数据库] 素材表 (图片)',
              markdown: '',
              path: '/doc2.sy',
            },
          ],
        ],
      ]),
    )

    const info = await getAssetInfoByName('db_pic.png')
    expect(info).not.toBeNull()
    expect(info?.refCount).toBe(1)
    expect(info?.docCount).toBe(1)
    expect(info?.references[0].content).toBe('[数据库] 素材表 (图片)')
  })

  it('delegates deleteAssetFile to deleteAsset with trash support and cleans metadata', async () => {
    const fsModule = await import('../src/utils/file-system')
    const deleteAssetSpy = vi.spyOn(fsModule, 'deleteAsset').mockResolvedValue(true)
    const deleteMetaSpy = vi.spyOn(fsModule, 'deleteAssetMetadataFile').mockResolvedValue(true)
    const { deleteAssetFile } = await import('../src/utils/siyuan-db')

    await deleteAssetFile('my-image.png')

    expect(deleteAssetSpy).toHaveBeenCalledWith('my-image.png', true)
    expect(deleteMetaSpy).toHaveBeenCalledWith('my-image.png')
  })

  it('rejects deleteAssetFile when trying to delete system protected asset', async () => {
    const { deleteAssetFile } = await import('../src/utils/siyuan-db')

    await expect(deleteAssetFile('ocr-texts.json')).rejects.toThrow('受保护')
    await expect(deleteAssetFile('android-notification-texts.txt')).rejects.toThrow('受保护')
  })

  it('throws error when deleteAsset fails in deleteAssetFile', async () => {
    const fsModule = await import('../src/utils/file-system')
    vi.spyOn(fsModule, 'deleteAsset').mockResolvedValue(false)
    const { deleteAssetFile } = await import('../src/utils/siyuan-db')

    await expect(deleteAssetFile('failed-asset.png')).rejects.toThrow('失败')
  })

  it('protects and links all directory subtree assets when a block references a directory link dest', async () => {
    const {
      createAssetInfoMap,
      attachBlockReferences,
    } = await import('../src/utils/siyuan-db')

    const files = [
      {
        name: 'widget/index.html',
        size: 100,
        updated: 1,
        isDir: false,
      },
      {
        name: 'widget/style.css',
        size: 200,
        updated: 1,
        isDir: false,
      },
      {
        name: 'standalone.png',
        size: 300,
        updated: 1,
        isDir: false,
      },
    ]
    const assetsMap = createAssetInfoMap(files)

    const blocks = [
      {
        id: 'widget-block-1',
        root_id: 'doc-1',
        box: 'box-1',
        content: '',
        markdown: '<iframe src="assets/widget/"></iframe>',
        ial: '{: custom-data-assets="assets/widget/"}',
        path: '/doc1.sy',
      },
    ]

    attachBlockReferences(assetsMap, blocks)

    const htmlAsset = assetsMap.get('widget/index.html')
    const cssAsset = assetsMap.get('widget/style.css')
    const standaloneAsset = assetsMap.get('standalone.png')

    expect(htmlAsset?.refCount).toBe(1)
    expect(htmlAsset?.references[0].id).toBe('widget-block-1')

    expect(cssAsset?.refCount).toBe(1)
    expect(cssAsset?.references[0].id).toBe('widget-block-1')

    expect(standaloneAsset?.refCount).toBe(0)
  })

  it('correctly associates prefixed and parent relative path references in attachBlockReferences', async () => {
    const {
      createAssetInfoMap,
      attachBlockReferences,
    } = await import('../src/utils/siyuan-db')

    const files = [
      {
        name: 'deep_chart.png',
        size: 100,
        updated: 1,
        isDir: false,
      },
      {
        name: 'root_banner.png',
        size: 200,
        updated: 1,
        isDir: false,
      },
    ]
    const assetsMap = createAssetInfoMap(files)

    const blocks = [
      {
        id: 'block-rel',
        root_id: 'doc-1',
        box: 'box-1',
        content: '',
        markdown: '![pic](../assets/deep_chart.png) <img src="/assets/root_banner.png" />',
        path: '/doc1.sy',
      },
    ]

    attachBlockReferences(assetsMap, blocks)

    expect(assetsMap.get('deep_chart.png')?.refCount).toBe(1)
    expect(assetsMap.get('deep_chart.png')?.references[0].id).toBe('block-rel')

    expect(assetsMap.get('root_banner.png')?.refCount).toBe(1)
    expect(assetsMap.get('root_banner.png')?.references[0].id).toBe('block-rel')
  })

  it('attaches references to spaced filenames instead of creating truncated missing entries', async () => {
    const {
      createAssetInfoMap,
      attachBlockReferences,
    } = await import('../src/utils/siyuan-db')

    const spacedName = '2024xxx 1-2025yyy-1id1h19.webp'
    const files = [
      {
        name: spacedName,
        size: 1234,
        updated: 1,
        isDir: false,
      },
    ]
    const assetsMap = createAssetInfoMap(files)

    attachBlockReferences(assetsMap, [
      {
        id: 'block-space-md',
        root_id: 'doc-1',
        box: 'box-1',
        content: '',
        markdown: `![img](assets/${spacedName})`,
        path: '/doc1.sy',
      },
      {
        id: 'block-space-ial',
        root_id: 'doc-2',
        box: 'box-1',
        content: '',
        markdown: '',
        ial: `{: custom-data-assets="assets/${spacedName}"}`,
        path: '/doc2.sy',
      },
    ])

    expect(assetsMap.has('2024xxx')).toBe(false)
    expect(assetsMap.get(spacedName)?.isMissing).toBeUndefined()
    expect(assetsMap.get(spacedName)?.refCount).toBe(2)
  })
})

