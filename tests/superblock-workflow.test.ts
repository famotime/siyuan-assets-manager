import {
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { executeSaveEditedAssetWorkflow } from '../src/utils/asset-workflow'
import { isValidReEditMetadata } from '../src/utils/reedit-data'
import { extractVectorDataFromTui } from '../src/utils/tui-image-editor-bridge'

describe('superblock multi-layer save & re-edit workflow', () => {
  it('isValidReEditMetadata 应允许包含 imageLayers 且 originalStoragePath 为空的多图元数据', () => {
    expect(isValidReEditMetadata({
      version: 1,
      originalStoragePath: '',
      renderedAssetName: 'merged.png',
      canvasSize: {
        width: 400,
        height: 300,
      },
      compressed: false,
      vectorData: {
        objects: [],
        imageLayers: [
          {
            name: 'a.png',
            sourceType: 'asset',
            sourcePath: 'assets/a.png',
            assetName: 'a.png',
            left: 100,
            top: 150,
            scaleX: 1,
            scaleY: 1,
            angle: 0,
          },
        ],
      },
      updatedAt: Date.now(),
    })).toBe(true)
  })

  it('extractVectorDataFromTui 应将带 sourceAssetPath 的图片图层提取至 imageLayers 而不混入 objects', () => {
    const mockImg1 = {
      type: 'image',
      layerName: 'a.png',
      sourceAssetPath: 'assets/a.png',
      left: 100,
      top: 100,
      width: 200,
      height: 200,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      originX: 'center',
      originY: 'center',
    }
    const mockImg2 = {
      type: 'image',
      layerName: 'ext.png',
      sourceAssetPath: 'https://example.com/ext.png',
      left: 300,
      top: 100,
      width: 200,
      height: 200,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      originX: 'center',
      originY: 'center',
    }
    const mockRect = {
      type: 'rect',
      left: 50,
      top: 50,
      toObject: () => ({
        type: 'rect',
        left: 50,
        top: 50,
      }),
    }
    const mockEditor = {
      _graphics: {
        getArtboard: () => ({
          width: 400,
          height: 200,
        }),
        getCanvas: () => ({
          version: '5.3.0',
          backgroundImage: null,
          getObjects: () => [mockImg1, mockImg2, mockRect],
        }),
      },
    }

    const vectorData = extractVectorDataFromTui(mockEditor)
    expect(vectorData).not.toBeNull()
    expect(vectorData!.imageLayers).toHaveLength(2)
    expect(vectorData!.imageLayers![0]).toMatchObject({
      sourceType: 'asset',
      sourcePath: 'assets/a.png',
      assetName: 'a.png',
    })
    expect(vectorData!.imageLayers![1]).toMatchObject({
      sourceType: 'external',
      sourcePath: 'https://example.com/ext.png',
    })
    expect(vectorData!.objects).toEqual([{
      type: 'rect',
      left: 50,
      top: 50,
    }])
  })

  it('executeSaveEditedAssetWorkflow 在 superBlockId 模式下应插入到超级块下方、保留原图并保存多图元数据', async () => {
    const saveAssetFile = vi.fn().mockResolvedValue(undefined)
    const deleteAssetFile = vi.fn().mockResolvedValue(undefined)
    const saveAssetMetadata = vi.fn().mockResolvedValue(undefined)
    const insertBlock = vi.fn().mockResolvedValue([
      { doOperations: [{ id: 'new-block-123' }] },
    ])

    const result = await executeSaveEditedAssetWorkflow(
      {
        oldName: 'a.png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        superBlockId: 'sb-outer-1',
        originalSize: {
          width: 400,
          height: 200,
        },
        vectorData: {
          objects: [],
          imageLayers: [
            {
              name: 'a.png',
              sourceType: 'asset',
              sourcePath: 'assets/a.png',
              assetName: 'a.png',
              left: 100,
              top: 100,
              scaleX: 1,
              scaleY: 1,
              angle: 0,
            },
          ],
        },
      },
      {
        saveAssetFile,
        deleteAssetFile,
        saveAssetMetadata,
        insertBlock,
      },
    )

    expect(result.success).toBe(true)
    expect(result.deletedOld).toBe(false)
    expect(result.superBlockId).toBe('sb-outer-1')
    expect(result.insertedBlockId).toBe('new-block-123')
    expect(saveAssetFile).toHaveBeenCalledTimes(1)
    expect(deleteAssetFile).not.toHaveBeenCalled()
    expect(insertBlock).toHaveBeenCalledWith(
      'markdown',
      `![${result.newName}](assets/${result.newName})`,
      { previousID: 'sb-outer-1' },
    )
    expect(saveAssetMetadata).toHaveBeenCalledTimes(1)
    expect(saveAssetMetadata.mock.calls[0][1]).toMatchObject({
      originalStoragePath: '',
      renderedAssetName: result.newName,
      canvasSize: {
        width: 400,
        height: 200,
      },
    })
  })
})
