import type { App } from 'vue'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import {

  createApp,
  nextTick,
} from 'vue'
import ConfirmDialog from '../src/components/ConfirmDialog.vue'
import {
  cancelAllPendingConfirms,
  closeConfirm,
  confirmState,
  showConfirm,
} from '../src/utils/confirm'

describe('confirmDialog and showConfirm workflow', () => {
  let app: App | null = null
  let mountContainer: HTMLDivElement

  beforeEach(() => {
    // 重置状态（含队列化后的待决队列）
    cancelAllPendingConfirms()

    // 创建挂载宿主容器
    mountContainer = document.createElement('div')
    mountContainer.id = 'test-app-root'
    document.body.appendChild(mountContainer)

    app = createApp(ConfirmDialog)
    app.mount(mountContainer)
  })

  afterEach(() => {
    cancelAllPendingConfirms()
    app?.unmount()
    mountContainer.remove()
    // 清理可能残留的 body 直属弹窗节点
    const overlays = document.body.querySelectorAll('.am-confirm-dialog-overlay')
    overlays.forEach((el) => el.remove())
  })

  it('初始状态下不渲染任何模态弹窗 DOM', () => {
    expect(confirmState.value.visible).toBe(false)
    const overlay = document.body.querySelector('.am-confirm-dialog-overlay')
    expect(overlay).toBeNull()
  })

  it('调用 showConfirm 后通过 Teleport 将弹窗挂载至 document.body 且 z-index 为 3000', async () => {
    const confirmPromise = showConfirm({
      title: '批量去重确认',
      message: '测试明细内容',
      confirmText: '立即归一化',
      cancelText: '取消',
      danger: true,
    })

    await nextTick()

    // 验证 Teleport: 弹窗直接作为 document.body 的子节点，脱离局部容器
    const overlay = document.body.querySelector('.am-confirm-dialog-overlay') as HTMLElement
    expect(overlay).not.toBeNull()
    expect(overlay.parentElement).toBe(document.body)

    // 验证 z-index 设置为 3000（高于图片编辑器 1000、去重比对 1050 与重命名 1100）
    expect(overlay.style.zIndex).toBe('3000')

    // 验证标题与提示信息
    const titleEl = overlay.querySelector('.am-dialog__header h3')
    expect(titleEl?.textContent).toContain('批量去重确认')
    const bodyEl = overlay.querySelector('.am-dialog__body')
    expect(bodyEl?.textContent).toContain('测试明细内容')

    // 验证确定按钮
    const confirmBtn = overlay.querySelector('.am-btn--danger') as HTMLButtonElement
    expect(confirmBtn).not.toBeNull()
    expect(confirmBtn.textContent?.trim()).toBe('立即归一化')

    // 点击确定
    confirmBtn.click()
    const result = await confirmPromise
    expect(result).toBe(true)

    await nextTick()
    // 关闭后 DOM 自动销毁
    expect(document.body.querySelector('.am-confirm-dialog-overlay')).toBeNull()
  })

  it('点击取消按钮正常 resolve(false) 并销毁 DOM', async () => {
    const confirmPromise = showConfirm({
      title: '操作确认',
      message: '是否取消？',
    })

    await nextTick()

    const overlay = document.body.querySelector('.am-confirm-dialog-overlay') as HTMLElement
    expect(overlay).not.toBeNull()

    const cancelBtn = overlay.querySelector('.am-btn--ghost') as HTMLButtonElement
    expect(cancelBtn).not.toBeNull()

    cancelBtn.click()
    const result = await confirmPromise
    expect(result).toBe(false)

    await nextTick()
    expect(document.body.querySelector('.am-confirm-dialog-overlay')).toBeNull()
  })

  it('按 Esc 快捷键自动取消弹窗', async () => {
    const confirmPromise = showConfirm({
      title: '批量去重',
      message: '按 Esc 测试取消',
    })

    await nextTick()
    expect(document.body.querySelector('.am-confirm-dialog-overlay')).not.toBeNull()

    // 触发 Esc 按键事件
    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(escEvent)

    const result = await confirmPromise
    expect(result).toBe(false)

    await nextTick()
    expect(document.body.querySelector('.am-confirm-dialog-overlay')).toBeNull()
  })

  it('点击遮罩背景空白处自动取消弹窗', async () => {
    const confirmPromise = showConfirm({
      title: '点击遮罩测试',
      message: '测试内容',
    })

    await nextTick()
    const overlay = document.body.querySelector('.am-confirm-dialog-overlay') as HTMLElement
    expect(overlay).not.toBeNull()

    // 模拟点击遮罩自身（click.self）
    overlay.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    }))

    const result = await confirmPromise
    expect(result).toBe(false)

    await nextTick()
    expect(document.body.querySelector('.am-confirm-dialog-overlay')).toBeNull()
  })
  it('并发 showConfirm 进入队列：先到者不被覆盖，依次按序应答', async () => {
    const first = showConfirm({ message: '第一问' })
    const second = showConfirm({ message: '第二问' })
    await nextTick()

    // 先到者仍然待决（旧实现中会被覆盖为永久悬挂）
    expect(confirmState.value.visible).toBe(true)
    expect(confirmState.value.options.message).toBe('第一问')
    let firstResult: boolean | undefined
    let secondResult: boolean | undefined
    first.then((v) => {
      firstResult = v
    })
    second.then((v) => {
      secondResult = v
    })

    closeConfirm(true)
    await nextTick()
    expect(firstResult).toBe(true)
    // 队列中的第二问自动出列展示
    expect(confirmState.value.visible).toBe(true)
    expect(confirmState.value.options.message).toBe('第二问')

    closeConfirm(false)
    await nextTick()
    expect(firstResult).toBe(true)
    expect(secondResult).toBe(false)
    expect(confirmState.value.visible).toBe(false)
  })

  it('closeConfirm 在无待决确认时为空操作，不产生错配应答', async () => {
    closeConfirm(true)
    expect(confirmState.value.visible).toBe(false)

    const pending = showConfirm({ message: '唯一一问' })
    let resolved: boolean | undefined
    pending.then((v) => {
      resolved = v
    })
    closeConfirm(true)
    await nextTick()
    expect(resolved).toBe(true)
    // 重复关闭不再二次 settle / 复活
    closeConfirm(false)
    await nextTick()
    expect(confirmState.value.visible).toBe(false)
  })

  it('cancelAllPendingConfirms 以 false 结算当前与队列中的全部等待者', async () => {
    const first = showConfirm({ message: 'A' })
    const second = showConfirm({ message: 'B' })
    const third = showConfirm({ message: 'C' })

    const results: Array<boolean | undefined> = [undefined, undefined, undefined]
    first.then((v) => {
      results[0] = v
    })
    second.then((v) => {
      results[1] = v
    })
    third.then((v) => {
      results[2] = v
    })

    cancelAllPendingConfirms()
    await nextTick()
    expect(results).toEqual([false, false, false])
    expect(confirmState.value.visible).toBe(false)
    // 冲刷后可正常开启新的确认
    const fresh = showConfirm({ message: '新问题' })
    await nextTick()
    expect(confirmState.value.visible).toBe(true)
    expect(confirmState.value.options.message).toBe('新问题')
    closeConfirm(true)
    await expect(fresh).resolves.toBe(true)
  })
})
