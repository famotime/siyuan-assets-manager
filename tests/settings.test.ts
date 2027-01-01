import * as siyuan from 'siyuan'
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import AssetsManagerPlugin, {
  ALL_IMAGE_EDITOR_TOOLS,
  DEFAULT_IMAGE_EDITOR_TOOLS,
  tabAppMap,
} from '../src/index'
import { syncEditorToolsWithWhitelist } from '../src/utils/editor-tools'
import { isEditorMenuEnabled } from '../src/utils/tui-image-editor-bridge'

describe('setting auto save behavior and layout', () => {
  it('instantiates Setting with 680px width, renders interactive cards, and auto-saves on change', () => {
    let settingOptions: any
    const addedItems: any[] = []

    const mockSettingInstance = {
      addItem: vi.fn((item) => {
        addedItems.push(item)
      }),
      open: vi.fn(),
    }

    const settingSpy = vi.spyOn(siyuan, 'Setting').mockImplementation(function (this: any, opts: any) {
      settingOptions = opts
      Object.assign(this, mockSettingInstance)
      return mockSettingInstance as any
    })

    const plugin = new AssetsManagerPlugin()
    plugin.saveData = vi.fn().mockResolvedValue(undefined)

    // 验证 openInTab 默认开启，默认图片编辑器工具不包含 mask 和 filter
    expect(plugin.settings.openInTab).toBe(true)
    expect(plugin.settings.imageEditorTools).toEqual(DEFAULT_IMAGE_EDITOR_TOOLS)
    expect(plugin.settings.imageEditorTools.includes('mask')).toBe(DEFAULT_IMAGE_EDITOR_TOOLS.includes('mask'))
    expect(plugin.settings.imageEditorTools.includes('filter')).toBe(DEFAULT_IMAGE_EDITOR_TOOLS.includes('filter'))

    plugin.openSetting()

    // 验证宽屏 680px 设置，且未传递 confirmCallback
    expect(settingSpy).toHaveBeenCalled()
    expect(settingOptions).toBeDefined()
    expect(settingOptions.width).toBe('680px')
    expect(settingOptions.confirmCallback).toBeUndefined()

    // 验证 7 个设置项：页签打开、删除提示、开启日志、删除历史保留上限、
    // 图片编辑器工具栏、去重哈希并发度、去重解码并发度
    expect(addedItems.length).toBe(7)

    // 前 3 项为开关卡片
    for (let i = 0; i < 3; i++) {
      const item = addedItems[i]
      expect(item.direction).toBe('row')

      const card = item.createActionElement() as HTMLElement
      expect(card.classList.contains('am-setting-card')).toBe(true)

      const checkbox = card.querySelector<HTMLInputElement>('input.b3-switch')
      expect(checkbox).not.toBeNull()
      expect(checkbox!.type).toBe('checkbox')

      // 模拟点击切换开关
      const wasChecked = checkbox!.checked
      checkbox!.checked = !wasChecked
      checkbox!.dispatchEvent(new Event('change'))

      // 验证选中态样式类联动
      expect(card.classList.contains('is-checked')).toBe(!wasChecked)
    }

    // 第 4 项为删除历史保留上限输入框 (0~100)
    const limitItem = addedItems[3]
    expect(limitItem.direction).toBe('row')
    const limitInput = limitItem.createActionElement() as HTMLInputElement
    expect(limitInput.tagName.toLowerCase()).toBe('input')
    expect(limitInput.type).toBe('number')
    expect(limitInput.value).toBe('10')

    // 模拟输入新的有效上限
    limitInput.value = '25'
    limitInput.dispatchEvent(new Event('change'))
    expect(plugin.settings.deletionHistoryLimit).toBe(25)

    // 第 5 项为图片编辑器工具栏配置
    const toolsItem = addedItems[4]
    expect(toolsItem.direction).toBe('column')
    const toolsContainer = toolsItem.createActionElement() as HTMLElement
    expect(toolsContainer.classList.contains('am-setting-tools-container')).toBe(true)

    const toolChips = toolsContainer.querySelectorAll('.am-setting-tool-chip')
    const expectedTools = ALL_IMAGE_EDITOR_TOOLS.filter((tool) => isEditorMenuEnabled(tool.key))
    expect(toolChips.length).toBe(expectedTools.length)

    const maskChip = Array.from(toolChips).find((c) => c.textContent?.includes('蒙版'))
    if (isEditorMenuEnabled('mask')) {
      expect(maskChip).toBeDefined()
      expect(maskChip!.classList.contains('is-checked')).toBe(DEFAULT_IMAGE_EDITOR_TOOLS.includes('mask'))
    } else {
      expect(maskChip).toBeUndefined()
    }

    const resizeChip = toolChips[0] as HTMLElement
    expect(resizeChip).toBeDefined()
    expect(resizeChip!.classList.contains('is-checked')).toBe(true)

    const resizeCheckbox = resizeChip!.querySelector('input')!
    resizeCheckbox.checked = false
    resizeCheckbox.dispatchEvent(new Event('change'))
    expect(resizeChip!.classList.contains('is-checked')).toBe(false)
    expect(plugin.settings.imageEditorTools.includes('resize')).toBe(false)

    resizeCheckbox.checked = true
    resizeCheckbox.dispatchEvent(new Event('change'))
    expect(resizeChip!.classList.contains('is-checked')).toBe(true)
    expect(plugin.settings.imageEditorTools.includes('resize')).toBe(true)

    // 第 6 项为去重哈希并发度 (1~16)
    const hashItem = addedItems[5]
    expect(hashItem.direction).toBe('row')
    const hashInput = hashItem.createActionElement() as HTMLInputElement
    expect(hashInput.type).toBe('number')
    expect(hashInput.value).toBe('8')
    expect(hashInput.min).toBe('1')
    expect(hashInput.max).toBe('16')

    // 第 7 项为去重解码并发度 (1~8)
    const decodeItem = addedItems[6]
    expect(decodeItem.direction).toBe('row')
    const decodeInput = decodeItem.createActionElement() as HTMLInputElement
    expect(decodeInput.type).toBe('number')
    expect(decodeInput.value).toBe('3')
    expect(decodeInput.min).toBe('1')
    expect(decodeInput.max).toBe('8')

    expect(plugin.saveData).toHaveBeenCalledTimes(6)
    expect(plugin.saveData).toHaveBeenLastCalledWith("config.json", plugin.settings)
    expect(plugin.settings.openInTab).toBe(false)
  })

  it('clamps dedup concurrency settings into range and persists them', () => {
    const addedItems: any[] = []
    vi.spyOn(siyuan, 'Setting').mockImplementation(function (this: any) {
      Object.assign(this, {
        addItem: (item: any) => { addedItems.push(item) },
        open: vi.fn(),
      })
      return this as any
    })

    const plugin = new AssetsManagerPlugin()
    plugin.saveData = vi.fn().mockResolvedValue(undefined)

    expect(plugin.settings.dedupHashConcurrency).toBe(8)
    expect(plugin.settings.dedupDecodeConcurrency).toBe(3)

    plugin.openSetting()

    const hashInput = addedItems[5].createActionElement() as HTMLInputElement
    hashInput.value = '999'
    hashInput.dispatchEvent(new Event('change'))
    expect(plugin.settings.dedupHashConcurrency).toBe(16)
    expect(hashInput.value).toBe('16')

    const decodeInput = addedItems[6].createActionElement() as HTMLInputElement
    decodeInput.value = '0'
    decodeInput.dispatchEvent(new Event('change'))
    expect(plugin.settings.dedupDecodeConcurrency).toBe(1)
    expect(decodeInput.value).toBe('1')

    expect(plugin.saveData).toHaveBeenCalled()
  })

  it('registers custom tab in onload and handles init / destroy correctly without contaminating custom.data', async () => {
    let tabOptions: any
    const plugin = new AssetsManagerPlugin()
    plugin.addTab = vi.fn((opts) => {
      tabOptions = opts
      return () => ({} as any)
    })
    plugin.addTopBar = vi.fn()
    plugin.loadData = vi.fn().mockResolvedValue(null)

    await plugin.onload()

    expect(plugin.addTab).toHaveBeenCalled()
    expect(tabOptions.type).toBe('assets_manager_tab')
    expect(typeof tabOptions.init).toBe('function')
    expect(typeof tabOptions.destroy).toBe('function')
    expect(typeof tabOptions.beforeDestroy).toBe('function')

    const dummyElement = document.createElement('div')
    const dummyCustom = {
      element: dummyElement,
      data: {
        tabApp: { fake: 'legacy-circular-object' },
      } as any,
    }
    tabOptions.init.call(dummyCustom)

    // 核心验证：custom.data 绝不能包含 tabApp，且必须可以被安全地 JSON.stringify
    expect(dummyCustom.data.tabApp).toBeUndefined()
    expect(() => JSON.stringify(dummyCustom.data)).not.toThrow()

    // 验证挂载成功并被记录在 tabAppMap 中
    const app = tabAppMap.get(dummyCustom)
    expect(app).toBeDefined()

    // 验证 DOM 挂载
    const containerDiv = dummyElement.querySelector('.am-tab-container')
    expect(containerDiv).not.toBeNull()

    // 验证 beforeDestroy 会防御性清理
    dummyCustom.data.tabApp = { fake: 're-injected' }
    tabOptions.beforeDestroy.call(dummyCustom)
    expect(dummyCustom.data.tabApp).toBeUndefined()

    // 验证 destroy 正确卸载
    tabOptions.destroy.call(dummyCustom)
    expect(tabAppMap.get(dummyCustom)).toBeUndefined()
  })

  it('toggles dialog when openInTab is false, and calls openTab when openInTab is true', async () => {
    const plugin = new AssetsManagerPlugin()
    plugin.addTab = vi.fn(() => ({} as any))
    plugin.addTopBar = vi.fn()
    plugin.loadData = vi.fn().mockResolvedValue(null)

    const openTabSpy = vi.spyOn(siyuan, 'openTab').mockResolvedValue({} as any)

    await plugin.onload()

    // 此时 openInTab 默认为 true
    expect(plugin.settings.openInTab).toBe(true);
    (window as any)._siyuan_assets_manager_toggle()
    expect(openTabSpy).toHaveBeenCalledTimes(1)
    expect(openTabSpy).toHaveBeenCalledWith(expect.objectContaining({
      custom: expect.objectContaining({
        id: `${plugin.name}assets_manager_tab`,
      }),
    }))

    // 关闭 openInTab 后，触发 toggle 将开启弹窗而不是页签
    openTabSpy.mockClear()
    plugin.settings.openInTab = false;
    (window as any)._siyuan_assets_manager_toggle()
    expect(openTabSpy).not.toHaveBeenCalled()
  })

  it('syncEditorToolsWithWhitelist 自动同步新增白名单工具并保留用户手动关闭项', () => {
    // 1. 老用户配置中仅含旧工具且无 knownEditorTools：新增的 stitch/compress 自动开启
    const res1 = syncEditorToolsWithWhitelist(
      ['resize', 'crop'],
      undefined,
      ['resize', 'compress', 'crop', 'stitch'],
    )
    expect(res1.changed).toBe(true)
    expect(res1.imageEditorTools).toEqual(['resize', 'compress', 'crop', 'stitch'])
    expect(res1.knownEditorTools).toEqual(['resize', 'compress', 'crop', 'stitch'])

    // 2. 用户明确关闭了 crop（在 knownEditorTools 中但不在 imageEditorTools 中）：新增 newTool 时仅追加 newTool，不重新开启 crop
    const res2 = syncEditorToolsWithWhitelist(
      ['resize', 'stitch'],
      ['resize', 'crop', 'stitch'],
      ['resize', 'crop', 'stitch', 'newTool'],
    )
    expect(res2.changed).toBe(true)
    expect(res2.imageEditorTools).toEqual(['resize', 'stitch', 'newTool'])
    expect(res2.knownEditorTools).toEqual(['resize', 'crop', 'stitch', 'newTool'])

    // 3. 白名单下线某个工具时自动剔除
    const res3 = syncEditorToolsWithWhitelist(
      ['resize', 'stitch'],
      ['resize', 'stitch'],
      ['resize'],
    )
    expect(res3.changed).toBe(true)
    expect(res3.imageEditorTools).toEqual(['resize'])
  })
})
