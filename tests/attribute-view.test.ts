import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { sql } from '../src/api'
import {
  ATTRIBUTE_VIEW_STORAGE_DIR,
  captureAttributeViewAssetCells,
  extractAssetsFromAttributeViewJson,
  extractAvIdFromBlock,
  queryAllAttributeViewBlocks,
  removeAssetFromAttributeViews,
  replaceAssetInAttributeViews,
  resolveAttributeViewReferences,
  restoreAttributeViewAssetCells,
  restoreAttributeViewCellsAfterDeletion,
} from '../src/utils/attribute-view'
import {
  blobToText,
  defaultStorage,
} from '../src/utils/storage'

vi.mock('../src/api', () => {
  const sql = vi.fn()
  return {
    sql,
    sqlGuarded: sql,
  }
})

const sqlMock = vi.mocked(sql)

describe('attribute-view helper module', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('extractAvIdFromBlock', () => {
    it('extracts avID from markdown placeholder element', () => {
      const block = {
        markdown: '<div data-type="NodeAttributeView" data-av-id="20240315120000-avid1" data-av-type="table"></div>',
        ial: '{: id="20240315120000-block1"}',
      }
      expect(extractAvIdFromBlock(block)).toBe('20240315120000-avid1')
    })

    it('extracts avID from ial attribute when markdown has no data-av-id', () => {
      const block = {
        markdown: '',
        ial: '{: id="20240315120000-block1" custom-av-id="20240315120000-avid2"}',
      }
      expect(extractAvIdFromBlock(block)).toBe('20240315120000-avid2')

      const blockWithDataAvId = {
        markdown: '',
        ial: '{: id="20240315120000-block1" data-av-id="20240315120000-avid3"}',
      }
      expect(extractAvIdFromBlock(blockWithDataAvId)).toBe('20240315120000-avid3')
    })

    it('returns null if no avID is found', () => {
      const block = {
        markdown: '普通段落文本',
        ial: '{: id="20240315120000-block1"}',
      }
      expect(extractAvIdFromBlock(block)).toBeNull()
    })
  })

  describe('extractAssetsFromAttributeViewJson', () => {
    it('extracts assets from mAsset columns and rich text columns with structural details', () => {
      const json = JSON.stringify({
        id: 'av-movie-db',
        name: '经典电影',
        keyValues: [
          {
            key: {
              id: 'col-poster',
              name: '海报封面',
              type: 'mAsset',
            },
            values: [
              {
                id: 'val-1',
                blockID: 'item-1',
                type: 'mAsset',
                mAsset: [
                  {
                    type: 'image',
                    name: 'shawshank.png',
                    content: 'assets/shawshank-20240101.png',
                  },
                ],
              },
            ],
          },
          {
            key: {
              id: 'col-desc',
              name: '影评笔记',
              type: 'text',
            },
            values: [
              {
                id: 'val-2',
                blockID: 'item-2',
                type: 'text',
                content: '经典截图：![截图](assets/scene-20240102.jpg) 还有一张 <img src="assets/director-20240103.png" />',
              },
            ],
          },
        ],
      })

      const res = extractAssetsFromAttributeViewJson(json)
      expect(res.avId).toBe('av-movie-db')
      expect(res.avName).toBe('经典电影')
      expect(res.assetNames).toContain('shawshank-20240101.png')
      expect(res.assetNames).toContain('scene-20240102.jpg')
      expect(res.assetNames).toContain('director-20240103.png')

      const posterRef = res.detailedRefs.find((r) => r.assetName === 'shawshank-20240101.png')
      expect(posterRef?.keyName).toBe('海报封面')
      expect(posterRef?.blockId).toBe('item-1')
    })

    it('fallbacks to full-text scan for unrecognized JSON formats', () => {
      const json = JSON.stringify({
        id: 'av-custom',
        someCustomProperties: {
          items: ['assets/custom_image.png', 'assets/custom_icon.svg'],
        },
      })

      const res = extractAssetsFromAttributeViewJson(json)
      expect(res.assetNames).toContain('custom_image.png')
      expect(res.assetNames).toContain('custom_icon.svg')
    })
  })

  describe('resolveAttributeViewReferences', () => {
    it('associates database assets with host blocks in documents and resolves readable paths', async () => {
      const mockAvJson = JSON.stringify({
        id: 'av-books',
        name: '读书清单',
        keyValues: [
          {
            key: {
              id: 'col-1',
              name: '封面',
              type: 'mAsset',
            },
            values: [
              {
                blockID: 'item-101',
                mAsset: [{ content: 'assets/book_cover.png' }],
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-books.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockImplementation(async (path: string) => {
        if (path === `${ATTRIBUTE_VIEW_STORAGE_DIR}/av-books.json`) {
          return new Blob([mockAvJson], { type: 'application/json' })
        }
        return null
      })

      sqlMock.mockResolvedValue([
        {
          id: 'av-block-1',
          root_id: 'doc-reading',
          box: 'notebook-1',
          markdown: '<div data-type="NodeAttributeView" data-av-id="av-books"></div>',
          path: '/reading.sy',
          hpath: '/知识库/我的书架',
        },
      ])

      const notebookMap = new Map([['notebook-1', '生活手记']])
      const refsMap = await resolveAttributeViewReferences(notebookMap)

      expect(refsMap.has('book_cover.png')).toBe(true)
      const refs = refsMap.get('book_cover.png')!
      expect(refs.length).toBe(1)
      expect(refs[0].id).toBe('av-block-1')
      expect(refs[0].root_id).toBe('doc-reading')
      expect(refs[0].boxName).toBe('生活手记')
      expect(refs[0].readablePath).toBe('生活手记/知识库/我的书架')
      expect(refs[0].content).toBe('[数据库] 读书清单 (封面)')
    })

    it('creates dedicated standalone references for detached/unmounted database files', async () => {
      const mockAvJson = JSON.stringify({
        id: 'av-standalone',
        name: '独立素材库',
        keyValues: [
          {
            key: {
              id: 'col-1',
              name: '素材',
              type: 'mAsset',
            },
            values: [
              {
                blockID: 'item-999',
                mAsset: [{ content: 'assets/detached_art.png' }],
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-standalone.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockImplementation(async (path: string) => {
        if (path === `${ATTRIBUTE_VIEW_STORAGE_DIR}/av-standalone.json`) {
          return new Blob([mockAvJson], { type: 'application/json' })
        }
        return null
      })

      // 没有查询到任何 type = 'av' 嵌入块
      sqlMock.mockResolvedValue([])

      const refsMap = await resolveAttributeViewReferences(new Map())
      expect(refsMap.has('detached_art.png')).toBe(true)
      const refs = refsMap.get('detached_art.png')!
      expect(refs.length).toBe(1)
      expect(refs[0].id).toBe('av-av-standalone')
      expect(refs[0].readablePath).toBe('数据库 / 独立素材库')
      expect(refs[0].content).toBe('[独立数据库] 独立素材库 (素材)')
    })
  })

  describe('replaceAssetInAttributeViews', () => {
    it('accurately replaces asset path in database JSON files and saves back to storage', async () => {
      const initialJson = JSON.stringify({
        id: 'av-test',
        keyValues: [
          {
            values: [
              {
                content: 'assets/old_name.png',
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-test.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await replaceAssetInAttributeViews('old_name.png', 'new_name.png')
      expect(count).toBe(1)
      expect(writeSpy).toHaveBeenCalledTimes(1)

      const writtenBlob = writeSpy.mock.calls[0][1]
      const writtenText = await blobToText(writtenBlob)
      expect(writtenText).toContain('assets/new_name.png')
      expect(writtenText).not.toContain('assets/old_name.png')
    })

    // RF-001：外链 URL 中段的 `assets/...` 不是本地引用，重命名不得改写（对齐引用计数口径）
    it('does not rewrite an external URL stored in url.content', async () => {
      const initialJson = JSON.stringify({
        id: 'av-ext-db',
        keyValues: [
          {
            key: {
              id: 'key-link',
              name: '链接',
              type: 'url',
            },
            values: [
              {
                blockID: 'row-1',
                content: '本地说明文字',
                url: { content: 'https://cdn.example.com/assets/old_name.png' },
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-ext-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await replaceAssetInAttributeViews('old_name.png', 'new_name.png')
      expect(count).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    // RF-001：与 markdown 侧 replaceAssetInMarkdown 对齐——PDF 标注引用的母体路径随重命名更新、标注 id 保留
    it('rewrites the PDF annotation mother path in url.content keeping the annotation id', async () => {
      const initialJson = JSON.stringify({
        id: 'av-annot-db',
        keyValues: [
          {
            key: {
              id: 'key-link',
              name: '链接',
              type: 'url',
            },
            values: [
              {
                blockID: 'row-1',
                content: '标注说明',
                url: { content: 'assets/doc.pdf/20260101120000-abcdefg?box=x' },
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-annot-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await replaceAssetInAttributeViews('doc.pdf', 'renamed.pdf')
      expect(count).toBe(1)
      expect(writeSpy).toHaveBeenCalledTimes(1)

      const writtenText = await blobToText(writeSpy.mock.calls[0][1])
      const parsed = JSON.parse(writtenText)
      expect(parsed.keyValues[0].values[0].url.content).toBe(
        'assets/renamed.pdf/20260101120000-abcdefg?box=x',
      )
    })
  })

  describe('attribute view cell snapshot & precise rollback', () => {
    const buildAvJson = (values: any[]) =>
      JSON.stringify({
        spec: 1,
        id: 'av-dup-db',
        name: '素材库',
        keyValues: [
          {
            key: {
              id: 'key-cover',
              name: '封面',
              type: 'mAsset',
            },
            values,
          },
        ],
      })

    const mockAvFile = (json: string) => {
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-dup-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(new Blob([json], { type: 'application/json' }))
      return vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)
    }

    it('captures only the cells that reference the asset, with content snapshots', async () => {
      const json = buildAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          mAsset: [{ content: 'assets/dup.png' }],
        },
        {
          id: 'v2',
          blockID: 'row-2',
          mAsset: [{ content: 'assets/other.png' }],
        },
      ])
      mockAvFile(json)

      const captured = await captureAttributeViewAssetCells(['dup.png'])

      const cells = captured.get('dup.png') || []
      expect(cells).toHaveLength(1)
      expect(cells[0]).toMatchObject({
        viewId: 'av-dup-db',
        keyId: 'key-cover',
        rowId: 'row-1',
      })
      expect(cells[0].originalAssetContents).toEqual(['assets/dup.png'])
    })

    it('restores only the recorded cell, leaving other cells and other assets untouched', async () => {
      const json = buildAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          mAsset: [{ content: 'assets/keep.png' }],
        },
        {
          id: 'v2',
          blockID: 'row-2',
          mAsset: [{ content: 'assets/keep.png' }],
        },
      ])
      const writeSpy = mockAvFile(json)

      const stats = await restoreAttributeViewAssetCells(
        [
          {
            viewId: 'av-dup-db',
            keyId: 'key-cover',
            rowId: 'row-1',
            originalAssetContents: ['assets/dup.png'],
          },
        ],
        'keep.png',
        'dup.png',
      )

      expect(stats.restoredCount).toBe(1)
      expect(writeSpy).toHaveBeenCalledTimes(1)

      const writtenText = await blobToText(writeSpy.mock.calls[0][1])
      const parsed = JSON.parse(writtenText)
      // 只有被记录的单元格改回冗余图；同值的另一行（可能来自其它冗余图或本就是主图）保持不动
      expect(parsed.keyValues[0].values[0].mAsset[0].content).toBe('assets/dup.png')
      expect(parsed.keyValues[0].values[1].mAsset[0].content).toBe('assets/keep.png')
    })

    it('keeps the original JSON formatting style (pretty tabs vs compact)', async () => {
      const prettyJson = '{\n\t"spec": 1,\n\t"id": "av-dup-db",\n\t"keyValues": [\n\t\t{\n\t\t\t"key": {\n\t\t\t\t"id": "key-cover"\n\t\t\t},\n\t\t\t"values": [\n\t\t\t\t{\n\t\t\t\t\t"blockID": "row-1",\n\t\t\t\t\t"content": "assets/keep.png"\n\t\t\t\t}\n\t\t\t]\n\t\t}\n\t]\n}'
      const writeSpy = mockAvFile(prettyJson)

      await restoreAttributeViewAssetCells(
        [{
          viewId: 'av-dup-db',
          keyId: 'key-cover',
          rowId: 'row-1',
          originalContent: 'assets/dup.png',
        }],
        'keep.png',
        'dup.png',
      )

      const writtenText = await blobToText(writeSpy.mock.calls[0][1])
      expect(writtenText.startsWith('{\n\t"spec"')).toBe(true)
      expect(writtenText).not.toContain('assets/keep.png')
    })

    it('skips cells whose value no longer references the canonical asset and reports it', async () => {
      const json = buildAvJson([{
        id: 'v1',
        blockID: 'row-1',
        content: '用户已改成 assets/other.png',
      }])
      const writeSpy = mockAvFile(json)

      const stats = await restoreAttributeViewAssetCells(
        [{
          viewId: 'av-dup-db',
          keyId: 'key-cover',
          rowId: 'row-1',
          originalContent: 'assets/dup.png',
        }],
        'keep.png',
        'dup.png',
      )

      expect(stats.restoredCount).toBe(0)
      expect(stats.skippedCount).toBe(1)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('counts a vanished cell as skipped instead of failing', async () => {
      mockAvFile(buildAvJson([{
        id: 'v1',
        blockID: 'row-other',
        content: 'assets/keep.png',
      }]))

      const stats = await restoreAttributeViewAssetCells(
        [{
          viewId: 'av-dup-db',
          keyId: 'key-cover',
          rowId: 'row-1',
          originalContent: 'assets/dup.png',
        }],
        'keep.png',
        'dup.png',
      )

      expect(stats.skippedCount).toBe(1)
      expect(stats.restoredCount).toBe(0)
    })

    it('returns empty capture when the file is not valid JSON', async () => {
      mockAvFile('{ not json')

      const captured = await captureAttributeViewAssetCells(['dup.png'])

      expect(captured.size).toBe(0)
    })
  })

  describe('removeAssetFromAttributeViews', () => {
    it('strips text/url references, drops matched mAsset items, and keeps other assets intact', async () => {
      const initialJson = JSON.stringify({
        id: 'av-del-db',
        keyValues: [
          {
            key: {
              id: 'key-cover',
              name: '封面',
              type: 'mAsset',
            },
            values: [
              {
                blockID: 'row-1',
                content: '看看这张 assets/old_name.png 很不错',
                url: { content: 'assets/old_name.png' },
                mAsset: [
                  {
                    type: 'fileAsset',
                    name: 'old_name.png',
                    content: 'assets/old_name.png',
                  },
                  {
                    type: 'fileAsset',
                    name: 'keep.png',
                    content: 'assets/keep.png',
                  },
                ],
              },
              {
                blockID: 'row-2',
                content: 'assets/keep.png 不受影响',
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-del-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await removeAssetFromAttributeViews('old_name.png')
      expect(count).toBe(1)

      const writtenText = await blobToText(writeSpy.mock.calls[0][1])
      expect(writtenText).not.toContain('old_name.png')
      expect(writtenText).toContain('assets/keep.png')
      const parsed = JSON.parse(writtenText)
      const row = parsed.keyValues[0].values[0]
      expect(row.content).toBe('看看这张  很不错')
      expect(row.url.content).toBe('')
      expect(row.mAsset).toHaveLength(1)
      expect(row.mAsset[0].content).toBe('assets/keep.png')
    })

    it('skips writing when no cell references the asset', async () => {
      const initialJson = JSON.stringify({
        id: 'av-del-db',
        keyValues: [{
          values: [{
            blockID: 'row-1',
            content: 'assets/keep.png',
          }],
        }],
      })
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-del-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await removeAssetFromAttributeViews('old_name.png')
      expect(count).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    // RF-001：外链 URL 中段的 `assets/...` 不是本地引用——删除资源不得改坏外链，也不得产生假写入
    it('keeps external URLs in content/url cells untouched and skips writing', async () => {
      const initialJson = JSON.stringify({
        id: 'av-del-ext-db',
        keyValues: [
          {
            key: {
              id: 'key-cover',
              name: '封面',
              type: 'url',
            },
            values: [
              {
                blockID: 'row-1',
                content: '见 https://cdn.example.com/assets/old_name.png 说明',
                url: { content: 'https://cdn.example.com/assets/old_name.png' },
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-del-ext-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await removeAssetFromAttributeViews('old_name.png')
      expect(count).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    // RF-001：外链 mAsset 项内容不被改坏、不产生假写入；本地 mAsset 项仍被移除（前一个用例锁定）
    it('keeps an external-URL mAsset item unchanged without writing the file', async () => {
      const initialJson = JSON.stringify({
        id: 'av-del-ext-asset-db',
        keyValues: [
          {
            key: {
              id: 'key-cover',
              name: '封面',
              type: 'mAsset',
            },
            values: [
              {
                blockID: 'row-1',
                mAsset: [
                  {
                    type: 'fileAsset',
                    name: 'old_name.png',
                    content: 'https://cdn.example.com/assets/old_name.png',
                  },
                ],
              },
            ],
          },
        ],
      })

      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-del-ext-asset-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(
        new Blob([initialJson], { type: 'application/json' }),
      )
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      const count = await removeAssetFromAttributeViews('old_name.png')
      expect(count).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })
  })

  describe('deletion rollback (restoreAttributeViewCellsAfterDeletion)', () => {
    const buildAvJson = (values: any[]) =>
      JSON.stringify({
        spec: 1,
        id: 'av-del-db',
        name: '素材库',
        keyValues: [
          {
            key: {
              id: 'key-cover',
              name: '封面',
              type: 'mAsset',
            },
            values,
          },
        ],
      })

    const mockAvFile = (json: string) => {
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-del-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(new Blob([json], { type: 'application/json' }))
      return vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)
    }

    it('captures full mAsset items and url content for deletion rollback', async () => {
      mockAvFile(buildAvJson([
        {
          blockID: 'row-1',
          content: 'assets/dup.png',
          url: { content: 'https://example.com/assets/dup.png' },
          mAsset: [{
            type: 'fileAsset',
            name: 'dup.png',
            content: 'assets/dup.png',
          }],
        },
      ]))

      const captured = await captureAttributeViewAssetCells(['dup.png'])
      const cell = captured.get('dup.png')![0]
      expect(cell.originalUrlContent).toBe('https://example.com/assets/dup.png')
      expect(cell.originalMAssetItems).toEqual([
        {
          type: 'fileAsset',
          name: 'dup.png',
          content: 'assets/dup.png',
        },
      ])
    })

    it('restores the whole cell to the pre-deletion snapshot after references were cleaned', async () => {
      const cleanedJson = buildAvJson([
        {
          blockID: 'row-1',
          content: '',
          url: { content: '' },
          mAsset: [],
        },
      ])
      const writeSpy = mockAvFile(cleanedJson)

      const stats = await restoreAttributeViewCellsAfterDeletion([
        {
          viewId: 'av-del-db',
          keyId: 'key-cover',
          rowId: 'row-1',
          originalContent: 'assets/dup.png',
          originalUrlContent: 'https://example.com/assets/dup.png',
          originalMAssetItems: [{
            type: 'fileAsset',
            name: 'dup.png',
            content: 'assets/dup.png',
          }],
        },
      ])

      expect(stats.restoredCount).toBe(1)
      expect(stats.skippedCount).toBe(0)
      const writtenText = await blobToText(writeSpy.mock.calls[0][1])
      const parsed = JSON.parse(writtenText)
      const row = parsed.keyValues[0].values[0]
      expect(row.content).toBe('assets/dup.png')
      expect(row.url.content).toBe('https://example.com/assets/dup.png')
      expect(row.mAsset).toEqual([{
        type: 'fileAsset',
        name: 'dup.png',
        content: 'assets/dup.png',
      }])
    })

    it('counts an untouched cell as skipped instead of writing', async () => {
      const untouchedJson = buildAvJson([
        {
          blockID: 'row-1',
          content: 'assets/dup.png',
        },
      ])
      const writeSpy = mockAvFile(untouchedJson)

      const stats = await restoreAttributeViewCellsAfterDeletion([
        {
          viewId: 'av-del-db',
          keyId: 'key-cover',
          rowId: 'row-1',
          originalContent: 'assets/dup.png',
        },
      ])

      expect(stats.restoredCount).toBe(0)
      expect(stats.skippedCount).toBe(1)
      expect(writeSpy).not.toHaveBeenCalled()
    })
  })

  describe('url 字段快照与还原一致性（对齐内核 URL 列资产引用规则）', () => {
    const buildUrlAvJson = (values: any[]) =>
      JSON.stringify({
        spec: 1,
        id: 'av-url-db',
        name: '链接库',
        keyValues: [
          {
            key: {
              id: 'key-link',
              name: '链接',
              type: 'url',
            },
            values,
          },
        ],
      })

    it('采集仅存在于 url 字段的引用单元格（此前被 extractValueFields 漏采）', async () => {
      const json = buildUrlAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          url: { content: 'assets/dup.png' },
        },
        {
          id: 'v2',
          blockID: 'row-2',
          url: { content: 'assets/other.png' },
        },
      ])
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-url-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(new Blob([json], { type: 'application/json' }))

      const captured = await captureAttributeViewAssetCells(['dup.png'])

      const cells = captured.get('dup.png') || []
      expect(cells).toHaveLength(1)
      expect(cells[0]).toMatchObject({
        viewId: 'av-url-db',
        keyId: 'key-link',
        rowId: 'row-1',
      })
      expect(cells[0].originalUrlContent).toBe('assets/dup.png')
    })

    it('去重回退同时还原被文本级合并改写的 url 字段', async () => {
      const preMerge = buildUrlAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          mAsset: [{ content: 'assets/dup.png' }],
          url: { content: 'assets/dup.png' },
        },
      ])
      const postMerge = buildUrlAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          mAsset: [{ content: 'assets/main.png' }],
          url: { content: 'assets/main.png' },
        },
      ])
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-url-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      const readSpy = vi.spyOn(defaultStorage, 'read')
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      readSpy.mockResolvedValueOnce(new Blob([preMerge], { type: 'application/json' }))
      const captured = await captureAttributeViewAssetCells(['dup.png'])
      const cells = captured.get('dup.png') || []
      expect(cells).toHaveLength(1)

      readSpy.mockResolvedValueOnce(new Blob([postMerge], { type: 'application/json' }))
      const stats = await restoreAttributeViewAssetCells(cells, 'main.png', 'dup.png')

      expect(stats.restoredCount).toBe(2)
      expect(stats.skippedCount).toBe(0)
      const written = await blobToText(writeSpy.mock.calls[0][1])
      const row = JSON.parse(written).keyValues[0].values[0]
      expect(row.mAsset[0].content).toBe('assets/dup.png')
      expect(row.url.content).toBe('assets/dup.png')
    })

    it('文件缺失时 skip 计数包含 url 字段（countRestorableFields 对齐）', async () => {
      vi.spyOn(defaultStorage, 'read').mockResolvedValue(null)

      const stats = await restoreAttributeViewAssetCells(
        [
          {
            viewId: 'av-url-db',
            keyId: 'key-link',
            rowId: 'row-1',
            originalUrlContent: 'assets/dup.png',
          },
          {
            viewId: 'av-url-db',
            keyId: 'key-link',
            rowId: 'row-2',
            originalContent: 'assets/dup.png',
          },
        ],
        'main.png',
        'dup.png',
      )

      expect(stats.restoredCount).toBe(0)
      expect(stats.skippedCount).toBe(2)
    })

    it('删除链路全流程：url-only 引用被清理后可按快照整值还原', async () => {
      const preDelete = buildUrlAvJson([
        {
          id: 'v1',
          blockID: 'row-1',
          url: { content: 'assets/dup.png' },
        },
      ])
      vi.spyOn(defaultStorage, 'list').mockResolvedValue([
        {
          name: 'av-url-db.json',
          isDir: false,
          size: 100,
          updated: 100,
        },
      ])
      const readSpy = vi.spyOn(defaultStorage, 'read')
      const writeSpy = vi.spyOn(defaultStorage, 'write').mockResolvedValue(undefined)

      readSpy.mockResolvedValueOnce(new Blob([preDelete], { type: 'application/json' }))
      const captured = await captureAttributeViewAssetCells(['dup.png'])
      const cells = captured.get('dup.png') || []
      expect(cells).toHaveLength(1)

      // 模拟删除清理：读入清理前文件，url 引用片段被抹除
      readSpy.mockResolvedValueOnce(new Blob([preDelete], { type: 'application/json' }))
      const removed = await removeAssetFromAttributeViews('dup.png')
      expect(removed).toBe(1)
      const cleanedText = await blobToText(writeSpy.mock.calls[0][1])
      expect(JSON.parse(cleanedText).keyValues[0].values[0].url.content).toBe('')

      // 模拟删除回退：整值还原
      readSpy.mockResolvedValueOnce(new Blob([buildUrlAvJson([{
        id: 'v1',
        blockID: 'row-1',
        url: { content: '' },
      }])], { type: 'application/json' }))
      const stats = await restoreAttributeViewCellsAfterDeletion(cells)

      expect(stats.restoredCount).toBe(1)
      expect(stats.skippedCount).toBe(0)
      const written = await blobToText(writeSpy.mock.calls[writeSpy.mock.calls.length - 1][1])
      const row = JSON.parse(written).keyValues[0].values[0]
      expect(row.url.content).toBe('assets/dup.png')
    })
  })

  describe('queryAllAttributeViewBlocks', () => {
    it('returns av blocks on SQL success and degrades to empty array on failure', async () => {
      sqlMock.mockResolvedValueOnce([
        {
          id: 'b1',
          type: 'av',
          markdown: '<div data-type="NodeAttributeView" data-av-id="av-1"></div>',
        },
        {
          id: 'b2',
          type: 'p',
        },
      ])
      const blocks = await queryAllAttributeViewBlocks()
      expect(blocks).toHaveLength(2)

      sqlMock.mockRejectedValueOnce(new Error('sql down'))
      const warnSpy = vi.spyOn(await import('../src/utils/logger'), 'warn').mockImplementation(() => {})
      const degraded = await queryAllAttributeViewBlocks()
      expect(degraded).toEqual([])
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()
    })

    it('returns empty array when SQL result is not an array', async () => {
      sqlMock.mockResolvedValueOnce(null)
      expect(await queryAllAttributeViewBlocks()).toEqual([])
    })
  })
})
