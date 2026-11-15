import type { App } from 'vue'
import type { AssetInfo } from '../src/utils/siyuan-db'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  createApp,
  nextTick,
} from 'vue'
import AssetsManager from '../src/components/AssetsManager.vue'
import { invalidateCatalogCache } from '../src/utils/asset-catalog'
import { executeBatchAssetsDeletion } from '../src/utils/cleanup-workflow'
import {
  closeConfirm,
  confirmState,
} from '../src/utils/confirm'

/**
 * AssetsManager 守卫行为测试（SM-P1-13/14/17/18/19）。
 *
 * 复用 asset-manager-toolbar.test.ts 的挂载替身体系，聚焦本轮修复的
 * 五个守卫场景：扫描 catch 不变式、statFill 复位、keydown 作用域、
 * 单删缓存失效、破坏性操作互斥。
 */

const hoisted = vi.hoisted(() => ({
  assets: [] as AssetInfo[],
  pending: [] as Array<() => void>,
  failNext: false,
  pendingFill: [] as Array<{
    hooks: { onProgress?: (done: number, total: number) => void, onBatch?: (n: number) => void }
    resolve: (v: { updated: number, skipped: boolean }) => void
  }>,
}))

vi.mock('../src/utils/siyuan-db', () => ({
  getAllAssetsInfo: vi.fn(
    () =>
      new Promise<AssetInfo[]>((resolve, reject) => {
        hoisted.pending.push(() => {
          if (hoisted.failNext) {
            hoisted.failNext = false
            reject(new Error('sqlite unavailable'))
          } else {
            resolve(hoisted.assets)
          }
        })
      }),
  ),
  deleteAssetFile: vi.fn(async () => {}),
  countReferencedDocs: vi.fn(
    (refs: any[]) => new Set((refs || []).map((r: any) => r.root_id)).size,
  ),
}))

vi.mock('../src/utils/plugin-context', () => ({
  usePlugin: () => ({ name: 'siyuan-assets-manager' }),
}))

vi.mock('../src/utils/catalog-snapshot', () => ({
  loadCatalogSnapshot: vi.fn(async () => null),
  saveCatalogSnapshot: vi.fn(async () => true),
  saveCatalogStatCache: vi.fn(async () => true),
  overlaySnapshotFileStats: vi.fn((_files: unknown, assets: unknown) => assets),
  buildCatalogWatermark: vi.fn((t: number) => String(t)),
  formatSiYuanTimestamp: vi.fn((t: number) => String(t)),
  WATERMARK_MARGIN_MS: 120000,
  CATALOG_SNAPSHOT_PATH: '/data/storage/petal/siyuan-assets-manager/cache/catalog-snapshot.json',
}))

vi.mock('../src/utils/asset-catalog', () => ({
  fetchCatalogFiles: vi.fn(async () => ({
    files: [],
    source: 'kernel',
    dirAvailable: true,
  })),
  fetchCatalogReferenceData: vi.fn(
    () =>
      new Promise((resolve, reject) => {
        hoisted.pending.push(() => {
          if (hoisted.failNext) {
            hoisted.failNext = false
            reject(new Error('sqlite unavailable'))
          } else {
            resolve({
              assets: hoisted.assets,
              entries: [],
              degraded: false,
            })
          }
        })
      }),
  ),
  emptyReferenceData: vi.fn(() => ({ assets: null })),
  resolveCatalogInventory: vi.fn((_files: unknown, refData: { assets: AssetInfo[] | null }) => ({
    allAssets: refData && refData.assets ? refData.assets : hoisted.assets,
    assetsMap: new Map(),
    originalAssets: [],
    orphanOriginals: [],
    totalOrphanSize: 0,
  })),
  getCachedCatalogInventory: vi.fn(() => null),
  setCachedCatalogInventory: vi.fn(),
  invalidateCatalogCache: vi.fn(),
  mergeAssetStatsInto: vi.fn(),
  fillMissingAssetStats: vi.fn(
    (
      _assets: unknown,
      hooks: { onProgress?: (done: number, total: number) => void, onBatch?: (n: number) => void } = {},
    ) =>
      new Promise((resolve) => {
        hoisted.pendingFill.push({
          hooks,
          resolve,
        })
      }),
  ),
}))

vi.mock('../src/utils/cleanup-workflow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/cleanup-workflow')>()
  return {
    ...actual,
    executeSingleAssetDeletion: vi.fn(async () => ({ success: true })),
    executeBatchAssetsDeletion: vi.fn(
      () =>
        new Promise((resolve) => {
          hoisted.pending.push(() => resolve({ success: true }))
        }),
    ),
    executeUnifiedCleanup: vi.fn(async () => ({ success: true })),
  }
})

function makeAsset(name: string): AssetInfo {
  return {
    name,
    size: 1000,
    updated: 1700000000000,
    isDir: false,
    references: [
      {
        id: `blk-${name}`,
        root_id: `doc-${name}`,
        box: 'box-1',
        boxName: '笔记本',
        content: '',
        markdown: '',
        path: `/x/doc-${name}.sy`,
        hpath: `/文档${name}`,
        readablePath: `笔记本/文档${name}`,
      },
    ],
    refCount: 1,
    docCount: 1,
    isReEditable: false,
    isOriginal: false,
  }
}

describe('assetsManager 守卫行为', () => {
  let app: App | null = null
  let mountContainer: HTMLDivElement

  beforeEach(() => {
    hoisted.assets = [makeAsset('a.png'), makeAsset('b.png')]
    hoisted.pending = []
    hoisted.pendingFill = []
    mountContainer = document.createElement('div')
    document.body.appendChild(mountContainer)
  })

  afterEach(() => {
    app?.unmount()
    mountContainer.remove()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  async function settle() {
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  async function flushLoad() {
    for (let i = 0; i < 10; i++) {
      const waiting = hoisted.pending
      hoisted.pending = []
      waiting.forEach((resolve) => resolve())
      await settle()
      if (waiting.length === 0) break
    }
  }

  async function mountManager() {
    app = createApp(AssetsManager)
    app.mount(mountContainer)
    await settle()
    return mountContainer
  }

  it('阶段二装配抛错时保持引用待定横幅并禁用清理/去重按钮（空引用不得解禁）', async () => {
    const { resolveCatalogInventory } = await import('../src/utils/asset-catalog')
    // 调用序：阶段一空引用渲染（放行）→ 阶段二装配（抛错）
    vi.mocked(resolveCatalogInventory)
      .mockImplementationOnce(() => ({
        allAssets: [...hoisted.assets],
        assetsMap: new Map(),
        originalAssets: [],
        orphanOriginals: [],
        totalOrphanSize: 0,
      }))
      .mockImplementationOnce(() => {
        throw new Error('assemble boom')
      })

    await mountManager()
    await flushLoad()

    await vi.waitFor(() => {
      // refsPending 保持 true：refs-pending 横幅仍在，清理/去重按钮仍禁用
      expect(mountContainer.querySelector('.refs-pending-banner')).not.toBeNull()
    })
    const cleanBtn = mountContainer.querySelector('button[aria-label="综合清理所有未引用的孤儿资源与孤立底图"]') as HTMLButtonElement
    expect(cleanBtn).not.toBeNull()
    expect(cleanBtn.disabled).toBe(true)
  })

  it('被顶替的旧 stat 补全结束时复位指示器（新扫描失败未启动新补全场景）', async () => {
    await mountManager()
    await flushLoad()

    // 首次扫描成功，stat 补全挂起 → ≈ 前缀出现
    expect(hoisted.pendingFill.length).toBe(1)
    const pill = () => Array.from(mountContainer.querySelectorAll('.pill-size')).map((el) => el.textContent || '')
    expect(pill().some((text) => text.includes('≈'))).toBe(true)

    // 触发刷新并让新扫描失败（failNext）→ 新补全不会启动
    hoisted.failNext = true
    const refreshBtn = mountContainer.querySelector('button[aria-label="刷新资源列表"]') as HTMLButtonElement
    refreshBtn.click()
    await settle()
    await flushLoad()
    expect(hoisted.pendingFill.length).toBe(1)

    // 旧补全结束：必须复位 statFillActive（原 session 守卫会跳过复位导致永久卡死）
    hoisted.pendingFill[0]!.resolve({
      updated: 0,
      skipped: false,
    })
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await settle()

    await vi.waitFor(() => {
      expect(pill().every((text) => !text.includes('≈'))).toBe(true)
    })
  })

  it('焦点在 contenteditable（思源编辑器）内时不劫持 Ctrl+A', async () => {
    await mountManager()
    await flushLoad()

    // 面板可见、焦点在 body：Ctrl+A 被组件接管
    const evt1 = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      cancelable: true,
    })
    window.dispatchEvent(evt1)
    expect(evt1.defaultPrevented).toBe(true)

    // 焦点移入 contenteditable：组件不得接管
    // （jsdom 对 contenteditable div 不做可聚焦化也不实现 isContentEditable，
    // 用 getter mock 模拟"焦点在编辑器内"的真实浏览器状态）
    const editorDiv = document.createElement('div')
    editorDiv.contentEditable = 'true'
    Object.defineProperty(editorDiv, 'isContentEditable', { value: true })
    document.body.appendChild(editorDiv)
    const activeElementSpy = vi
      .spyOn(document, 'activeElement', 'get')
      .mockReturnValue(editorDiv)

    const evt2 = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      cancelable: true,
    })
    window.dispatchEvent(evt2)
    expect(evt2.defaultPrevented).toBe(false)

    activeElementSpy.mockRestore()
    editorDiv.remove()

    const evt3 = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      cancelable: true,
    })
    window.dispatchEvent(evt3)
    expect(evt3.defaultPrevented).toBe(true)
  })

  it('单个删除成功后失效目录缓存', async () => {
    await mountManager()
    await flushLoad()
    vi.mocked(invalidateCatalogCache).mockClear()

    const deleteBtn = mountContainer.querySelector('button[aria-label="删除此资源及文档引用"]') as HTMLButtonElement
    expect(deleteBtn).not.toBeNull()
    deleteBtn.click()
    await settle()

    // 全局确认弹窗处于待决状态，模拟用户点击确认
    expect(confirmState.value.visible).toBe(true)
    closeConfirm(true)
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await settle()

    expect(vi.mocked(invalidateCatalogCache)).toHaveBeenCalled()
  })

  it('批量删除执行期间再按 Delete 不会重入第二个删除流程', async () => {
    await mountManager()
    await flushLoad()

    // 全选 → 工具栏出现批量删除按钮
    const evt = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      cancelable: true,
    })
    window.dispatchEvent(evt)
    await settle()

    const batchBtn = mountContainer.querySelector('button[aria-label^="批量删除选中的"]') as HTMLButtonElement
    expect(batchBtn).not.toBeNull()
    batchBtn.click()
    await settle()
    expect(confirmState.value.visible).toBe(true)
    closeConfirm(true)

    // 第一轮 executeBatchAssetsDeletion 挂起（deletionBusy=true）
    await settle()
    expect(executeBatchAssetsDeletion).toHaveBeenCalledTimes(1)

    // 执行期间再按 Delete：必须被互斥位拦下
    const evt2 = new KeyboardEvent('keydown', {
      key: 'Delete',
      cancelable: true,
    })
    window.dispatchEvent(evt2)
    await settle()

    expect(executeBatchAssetsDeletion).toHaveBeenCalledTimes(1)

    // 放行第一轮，流程正常收尾
    const waiting = hoisted.pending
    hoisted.pending = []
    waiting.forEach((resolve) => resolve())
    await settle()
  })
})
