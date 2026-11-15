import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/api', () => {
  const readDir = vi.fn();
  return {
    putFile: vi.fn(),
    removeFile: vi.fn(),
    readDir,
    readDirGuarded: readDir,
  };
});

import {
  normalizeOriginalStoragePath,
  getOriginalAbsoluteDataPath,
  dataURLToBlob,
  ORIGINALS_STORAGE_RELATIVE,
  METADATA_STORAGE_DIR,
  normalizeMetadataFileName,
  getMetadataAbsoluteDataPath,
  saveAssetMetadataFile,
  readAssetMetadataFile,
  deleteAssetMetadataFile,
  listAllAssetMetadataFiles,
  deleteAsset,
  renameAssetFile,
} from '../src/utils/file-system';
import { MemoryStorageAdapter, setStorageAdapter } from '../src/utils/storage';

describe('file-system utility tests', () => {
  it('normalizes original storage paths properly', () => {
    expect(normalizeOriginalStoragePath('foo.png')).toBe(
      `${ORIGINALS_STORAGE_RELATIVE}/foo.png`
    );
    expect(
      normalizeOriginalStoragePath('/data/storage/petal/siyuan-assets-manager/originals/foo.png')
    ).toBe(`${ORIGINALS_STORAGE_RELATIVE}/foo.png`);
    expect(
      normalizeOriginalStoragePath('storage/petal/siyuan-assets-manager/originals/foo.png')
    ).toBe(`${ORIGINALS_STORAGE_RELATIVE}/foo.png`);
    expect(normalizeOriginalStoragePath('')).toBe('');
  });

  it('gets original absolute data path correctly', () => {
    expect(getOriginalAbsoluteDataPath('foo.png')).toBe(
      `/data/${ORIGINALS_STORAGE_RELATIVE}/foo.png`
    );
  });

  it('normalizes metadata file names and absolute paths properly', () => {
    expect(normalizeMetadataFileName('image.png')).toBe('image.png.json');
    expect(normalizeMetadataFileName('image.png.json')).toBe('image.png.json');
    expect(normalizeMetadataFileName('/path/to/image.png')).toBe('image.png.json');
    expect(normalizeMetadataFileName('')).toBe('');

    expect(getMetadataAbsoluteDataPath('image.png')).toBe(
      `${METADATA_STORAGE_DIR}/image.png.json`
    );
  });

  it('performs sidecar metadata CRUD via MemoryStorageAdapter', async () => {
    const memory = new MemoryStorageAdapter();
    setStorageAdapter(memory);

    const sampleMeta: any = {
      version: 1,
      originalStoragePath: 'storage/petal/siyuan-assets-manager/originals/orig.png',
      renderedAssetName: 'my_render.png',
      canvasSize: { width: 100, height: 100 },
      compressed: false,
      vectorData: { objects: [] },
      updatedAt: 1000,
    };

    await saveAssetMetadataFile('my_render.png', sampleMeta);

    const read = await readAssetMetadataFile('my_render.png');
    expect(read).toEqual(sampleMeta);

    const list = await listAllAssetMetadataFiles();
    expect(list.length).toBe(1);
    expect(list[0].assetName).toBe('my_render.png');

    const deleted = await deleteAssetMetadataFile('my_render.png');
    expect(deleted).toBe(true);

    const afterDel = await readAssetMetadataFile('my_render.png');
    expect(afterDel).toBeNull();
  });

  // RF-004：删除链路真实实现补测（此前 deleteAsset 在所有套件中被 mock，两条真实路径从未运行）
  describe('deleteAsset real trash/permanent paths', () => {
    const buildAdapter = (trashSupported: boolean) => ({
      stat: vi.fn(),
      read: vi.fn(),
      write: vi.fn(),
      delete: vi.fn().mockResolvedValue(true),
      list: vi.fn().mockResolvedValue([]),
      isTrashSupported: vi.fn(() => trashSupported),
      deleteAssetToTrash: vi.fn().mockResolvedValue(true),
      deleteToTrash: vi.fn().mockResolvedValue(true),
    });

    it('moves the asset to the OS trash when the adapter supports it', async () => {
      const adapter = buildAdapter(true);
      setStorageAdapter(adapter as any);

      await expect(deleteAsset('pic.png')).resolves.toBe(true);
      expect(adapter.deleteToTrash).toHaveBeenCalledWith('/data/assets/pic.png');
      expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('falls back to permanent delete when trash is not supported', async () => {
      const adapter = buildAdapter(false);
      setStorageAdapter(adapter as any);

      await expect(deleteAsset('pic.png')).resolves.toBe(true);
      expect(adapter.deleteAssetToTrash).not.toHaveBeenCalled();
      expect(adapter.delete).toHaveBeenCalledWith('/data/assets/pic.png');
    });

    it('permanently deletes even when trash is supported but the caller opts out', async () => {
      const adapter = buildAdapter(true);
      setStorageAdapter(adapter as any);

      await expect(deleteAsset('pic.png', false)).resolves.toBe(true);
      expect(adapter.deleteAssetToTrash).not.toHaveBeenCalled();
      expect(adapter.delete).toHaveBeenCalledWith('/data/assets/pic.png');
    });
  });

  describe('renameAssetFile copy cascade', () => {
    const buildAdapter = (readResult: Blob | null) => ({
      stat: vi.fn(),
      read: vi.fn().mockResolvedValue(readResult),
      write: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true),
      list: vi.fn().mockResolvedValue([]),
      isTrashSupported: vi.fn(() => false),
      deleteAssetToTrash: vi.fn(),
      deleteToTrash: vi.fn(),
    });

    it('copies the old asset to the new name and deletes the old file', async () => {
      const adapter = buildAdapter(new Blob(['image-bytes'], { type: 'image/png' }));
      setStorageAdapter(adapter as any);

      await expect(renameAssetFile('old.png', 'new.png')).resolves.toBe(true);
      expect(adapter.read).toHaveBeenCalledWith('/data/assets/old.png');
      expect(adapter.write).toHaveBeenCalledWith('/data/assets/new.png', expect.any(Blob));
      expect(adapter.delete).toHaveBeenCalledWith('/data/assets/old.png');
    });

    it('keeps the old file when deleteOld is false', async () => {
      const adapter = buildAdapter(new Blob(['bytes']));
      setStorageAdapter(adapter as any);

      await expect(renameAssetFile('old.png', 'new.png', false)).resolves.toBe(true);
      expect(adapter.write).toHaveBeenCalledWith('/data/assets/new.png', expect.any(Blob));
      expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('fails without writing when the old asset cannot be read', async () => {
      const adapter = buildAdapter(null);
      setStorageAdapter(adapter as any);

      await expect(renameAssetFile('missing.png', 'new.png')).resolves.toBe(false);
      expect(adapter.write).not.toHaveBeenCalled();
      expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('fails without deleting the old file when writing the new asset throws', async () => {
      const adapter = buildAdapter(new Blob(['bytes']));
      adapter.write = vi.fn().mockRejectedValue(new Error('disk full'));
      setStorageAdapter(adapter as any);

      await expect(renameAssetFile('old.png', 'new.png')).resolves.toBe(false);
      expect(adapter.delete).not.toHaveBeenCalled();
    });
  });
});
