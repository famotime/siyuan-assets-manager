import type {
  RenameWorkflowDeps,
  SaveEditedWorkflowDeps,
} from '../src/utils/asset-workflow'
import type { AssetInfo } from '../src/utils/siyuan-db'
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  executeRenameAssetWorkflow,
  executeSaveEditedAssetWorkflow,


} from '../src/utils/asset-workflow'

describe('asset workflow', () => {
  it('executes save edited workflow for first-time edit, archives original and saves metadata', async () => {
    const saveAssetFile = vi.fn().mockResolvedValue(undefined)
    const getAssetInfoByName = vi.fn().mockResolvedValue({
      name: 'foo.png',
      references: [{
        id: 'block-1',
        root_id: 'doc-1',
      }],
    })
    const replaceAssetInBlocks = vi.fn().mockResolvedValue(undefined)
    const readAssetFile = vi.fn().mockResolvedValue(new Blob(['original-bytes']))
    const saveOriginalImage = vi.fn().mockResolvedValue('storage/petal/siyuan-assets-manager/originals/foo_orig.png')
    const setImageBlockReEditData = vi.fn().mockResolvedValue(true)
    const deleteAssetFile = vi.fn().mockResolvedValue(undefined)
    const saveAssetMetadata = vi.fn().mockResolvedValue(undefined)
    const deleteAssetMetadata = vi.fn().mockResolvedValue(true)

    const deps: SaveEditedWorkflowDeps = {
      saveAssetFile,
      getAssetInfoByName,
      replaceAssetInBlocks,
      readAssetFile,
      saveOriginalImage,
      setImageBlockReEditData,
      deleteAssetFile,
      saveAssetMetadata,
      deleteAssetMetadata,
    }

    const result = await executeSaveEditedAssetWorkflow(
      {
        oldName: 'foo.png',
        dataUrl: 'data:image/png;base64,AAAA',
        blockId: 'block-2',
        vectorData: { objects: [{ type: 'rect' }] },
        isReEditMode: false,
        originalStoragePath: '',
        originalSize: {
          width: 800,
          height: 600,
        },
        promptOnDeleteOriginal: true,
        onConfirmDelete: async () => true,
      },
      deps,
    )

    expect(result.success).toBe(true)
    expect(result.newName).toContain('foo_edited_')
    expect(result.references).toEqual([{
      id: 'block-1',
      root_id: 'doc-1',
    }])
    expect(result.updated).toBeGreaterThan(0)
    expect(saveAssetFile).toHaveBeenCalledTimes(1)
    expect(replaceAssetInBlocks).toHaveBeenCalledWith(
      [{
        id: 'block-1',
        root_id: 'doc-1',
      }],
      'foo.png',
      result.newName,
    )
    expect(saveOriginalImage).toHaveBeenCalledTimes(1)
    expect(setImageBlockReEditData).not.toHaveBeenCalled()
    expect(saveAssetMetadata).toHaveBeenCalledWith(
      result.newName,
      expect.objectContaining({
        renderedAssetName: result.newName,
        originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/foo_orig.png',
      }),
    )
    expect(deleteAssetFile).toHaveBeenCalledWith('foo.png')
    expect(deleteAssetMetadata).toHaveBeenCalledWith('foo.png')
    expect(result.deletedOld).toBe(true)
  })

  it('reuses existing original storage path in secondary edit mode', async () => {
    const saveAssetFile = vi.fn().mockResolvedValue(undefined)
    const getAssetInfoByName = vi.fn().mockResolvedValue({
      name: 'foo_edited_123.png',
      references: [{
        id: 'block-1',
        root_id: 'doc-1',
      }],
    })
    const replaceAssetInBlocks = vi.fn().mockResolvedValue(undefined)
    const readAssetFile = vi.fn()
    const saveOriginalImage = vi.fn()
    const setImageBlockReEditData = vi.fn().mockResolvedValue(true)
    const deleteAssetFile = vi.fn().mockResolvedValue(undefined)
    const saveAssetMetadata = vi.fn().mockResolvedValue(undefined)
    const deleteAssetMetadata = vi.fn().mockResolvedValue(true)

    const deps: SaveEditedWorkflowDeps = {
      saveAssetFile,
      getAssetInfoByName,
      replaceAssetInBlocks,
      readAssetFile,
      saveOriginalImage,
      setImageBlockReEditData,
      deleteAssetFile,
      saveAssetMetadata,
      deleteAssetMetadata,
    }

    const result = await executeSaveEditedAssetWorkflow(
      {
        oldName: 'foo_edited_123.png',
        dataUrl: 'data:image/png;base64,AAAA',
        blockId: 'block-1',
        vectorData: { objects: [] },
        isReEditMode: true,
        originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/foo_orig.png',
        originalSize: {
          width: 800,
          height: 600,
        },
        promptOnDeleteOriginal: false,
      },
      deps,
    )

    expect(result.success).toBe(true)
    expect(saveOriginalImage).not.toHaveBeenCalled()
    expect(setImageBlockReEditData).not.toHaveBeenCalled()
    expect(saveAssetMetadata).toHaveBeenCalledWith(
      result.newName,
      expect.objectContaining({
        originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/foo_orig.png',
      }),
    )
    expect(deleteAssetFile).toHaveBeenCalledWith('foo_edited_123.png')
    expect(result.deletedOld).toBe(true)
  })

  it('handles rename workflow successfully and updates block references and reedit metadata', async () => {
    const renameAssetFile = vi.fn().mockResolvedValue(true)
    const replaceAssetInBlocks = vi.fn().mockResolvedValue(undefined)
    const getImageBlockReEditData = vi.fn().mockResolvedValue({
      version: 1,
      originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/old.png',
      renderedAssetName: 'old.png',
      canvasSize: {
        width: 800,
        height: 600,
      },
      compressed: false,
      vectorData: { objects: [] },
      updatedAt: 100,
    })
    const setImageBlockReEditData = vi.fn().mockResolvedValue(true)
    const readAssetMetadata = vi.fn().mockResolvedValue({
      version: 1,
      originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/old.png',
      renderedAssetName: 'old.png',
      canvasSize: {
        width: 800,
        height: 600,
      },
      compressed: false,
      vectorData: { objects: [] },
      updatedAt: 100,
    })
    const saveAssetMetadata = vi.fn().mockResolvedValue(undefined)
    const deleteAssetMetadata = vi.fn().mockResolvedValue(true)

    const asset: AssetInfo = {
      name: 'old.png',
      size: 100,
      updated: Date.now(),
      isDir: false,
      references: [{
        id: 'block-1',
        root_id: 'doc-1',
        box: '',
        content: '',
        markdown: '',
        path: '',
      }],
      refCount: 1,
      docCount: 1,
      isReEditable: true,
      reEditBlockId: 'block-1',
    }

    const deps: RenameWorkflowDeps = {
      renameAssetFile,
      replaceAssetInBlocks,
      getImageBlockReEditData,
      setImageBlockReEditData,
      readAssetMetadata,
      saveAssetMetadata,
      deleteAssetMetadata,
    }

    const result = await executeRenameAssetWorkflow(
      {
        asset,
        newNameInput: 'renamed',
        promptOnDeleteOriginal: true,
        onConfirmExtChange: async () => true,
        onConfirmDelete: async () => true,
      },
      deps,
    )

    expect(result.ok).toBe(true)
    expect(result.newName).toBe('renamed.png')
    expect(result.references).toEqual(asset.references)
    expect(result.updated).toBeGreaterThan(0)
    expect(renameAssetFile).toHaveBeenCalledWith('old.png', 'renamed.png', true)
    expect(replaceAssetInBlocks).toHaveBeenCalledWith(asset.references, 'old.png', 'renamed.png')
    expect(getImageBlockReEditData).toHaveBeenCalledWith('block-1')
    expect(setImageBlockReEditData).toHaveBeenCalledWith(
      'block-1',
      expect.objectContaining({
        renderedAssetName: 'renamed.png',
      }),
    )
    expect(readAssetMetadata).toHaveBeenCalledWith('old.png')
    expect(saveAssetMetadata).toHaveBeenCalledWith(
      'renamed.png',
      expect.objectContaining({
        renderedAssetName: 'renamed.png',
      }),
    )
    expect(deleteAssetMetadata).toHaveBeenCalledWith('old.png')
  })

  it('falls back to blockId when getAssetInfoByName returns empty references', async () => {
    const saveAssetFile = vi.fn().mockResolvedValue(undefined)
    const getAssetInfoByName = vi.fn().mockResolvedValue({
      name: 'bar.png',
      references: [],
    })
    const replaceAssetInBlocks = vi.fn().mockResolvedValue(undefined)
    const readAssetFile = vi.fn().mockResolvedValue(new Blob(['bytes']))
    const saveOriginalImage = vi.fn().mockResolvedValue('storage/orig/bar.png')
    const deleteAssetFile = vi.fn().mockResolvedValue(undefined)
    const saveAssetMetadata = vi.fn().mockResolvedValue(undefined)

    const result = await executeSaveEditedAssetWorkflow(
      {
        oldName: 'bar.png',
        dataUrl: 'data:image/png;base64,AAAA',
        blockId: 'block-current',
      },
      {
        saveAssetFile,
        getAssetInfoByName,
        replaceAssetInBlocks,
        readAssetFile,
        saveOriginalImage,
        deleteAssetFile,
        saveAssetMetadata,
      },
    )

    expect(result.success).toBe(true)
    expect(replaceAssetInBlocks).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'block-current' })],
      'bar.png',
      result.newName,
    )
    expect(result.references).toEqual([expect.objectContaining({ id: 'block-current' })])
  })
  it('rename: 引用替换失败时补偿改回文件名（deleteOld=false）并重抛原错误', async () => {
    const renameAssetFile = vi.fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
    const replaceAssetInBlocks = vi.fn().mockRejectedValue(new Error('replace boom'))
    const deps: RenameWorkflowDeps = {
      renameAssetFile,
      replaceAssetInBlocks,
      getImageBlockReEditData: vi.fn(),
      setImageBlockReEditData: vi.fn(),
      readAssetMetadata: vi.fn().mockResolvedValue(null),
      saveAssetMetadata: vi.fn(),
      deleteAssetMetadata: vi.fn(),
    }

    const asset: AssetInfo = {
      name: 'old.png',
      size: 100,
      updated: Date.now(),
      isDir: false,
      references: [{
        id: 'block-1',
        root_id: 'doc-1',
        box: '',
        content: '',
        markdown: '',
        path: '',
      }],
      refCount: 1,
      docCount: 1,
      isReEditable: false,
    }

    await expect(executeRenameAssetWorkflow(
      {
        asset,
        newNameInput: 'renamed',
        onConfirmExtChange: async () => true,
      },
      deps,
    )).rejects.toThrow('replace boom')

    // 第一次物理改名成功，补偿调用把文件名改回去（不重复删除旧文件）
    expect(renameAssetFile).toHaveBeenNthCalledWith(1, 'old.png', 'renamed.png', true)
    expect(renameAssetFile).toHaveBeenNthCalledWith(2, 'renamed.png', 'old.png', false)
  })

  it('save-edited: 引用切换前失败时清理孤儿新文件并重抛', async () => {
    const saveAssetFile = vi.fn().mockResolvedValue(undefined)
    const getAssetInfoByName = vi.fn().mockRejectedValue(new Error('db down'))
    const deleteAssetFile = vi.fn().mockResolvedValue(undefined)
    const deps: SaveEditedWorkflowDeps = {
      saveAssetFile,
      getAssetInfoByName,
      replaceAssetInBlocks: vi.fn(),
      readAssetFile: vi.fn(),
      saveOriginalImage: vi.fn(),
      deleteAssetFile,
      saveAssetMetadata: vi.fn(),
      deleteAssetMetadata: vi.fn(),
    }

    await expect(executeSaveEditedAssetWorkflow(
      {
        oldName: 'foo.png',
        dataUrl: 'data:image/png;base64,AAAA',
      },
      deps,
    )).rejects.toThrow('db down')

    expect(saveAssetFile).toHaveBeenCalledTimes(1)
    // 孤儿新文件被清理（重试必然换名，不清理则永久失联）
    expect(deleteAssetFile).toHaveBeenCalledWith(expect.stringContaining('foo_edited_'))
  })
})
