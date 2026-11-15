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
  defineComponent,
  nextTick,
  onMounted,
  onUnmounted,
} from 'vue'
import ConfirmDialog from '../src/components/ConfirmDialog.vue'
import {
  cancelAllPendingConfirms,
  confirmState,
  showConfirm,
} from '../src/utils/confirm'

/**
 * Esc 分层测试（SM-P1-10）：
 * ConfirmDialog 与编辑器/历史弹窗都在 window 上注册了捕获级 keydown 监听，
 * stopPropagation 拦不住同一节点的其他监听器——ConfirmDialog 必须使用
 * stopImmediatePropagation，否则取消确认框的同时整个编辑器也被关闭。
 */

const receivedEvents: string[] = []

/** 模拟 ImageEditorDialog 的 window 捕获级 Esc 监听 */
const EditorStub = defineComponent({
  setup() {
    const onKey = (e: KeyboardEvent) => {
      receivedEvents.push(e.key)
    }
    onMounted(() => window.addEventListener('keydown', onKey, true))
    onUnmounted(() => window.removeEventListener('keydown', onKey, true))
    return () => ''
  },
})

describe('esc 分层：ConfirmDialog 消费 Esc 后阻止同级监听器', () => {
  let confirmApp: App | null = null
  let stubApp: App | null = null
  let confirmContainer: HTMLDivElement
  let stubContainer: HTMLDivElement

  beforeEach(() => {
    receivedEvents.length = 0
    cancelAllPendingConfirms()
    confirmContainer = document.createElement('div')
    document.body.appendChild(confirmContainer)
    stubContainer = document.createElement('div')
    document.body.appendChild(stubContainer)
    // 注册顺序对齐真实场景：App.vue 先挂 ConfirmDialog，编辑器打开时才注册自己的监听。
    // 两个 Vue app 必须挂到不同容器：同一容器连续 mount 会互相破坏生命周期
    confirmApp = createApp(ConfirmDialog)
    confirmApp.mount(confirmContainer)
    stubApp = createApp(EditorStub)
    stubApp.mount(stubContainer)
  })

  afterEach(() => {
    cancelAllPendingConfirms()
    confirmApp?.unmount()
    stubApp?.unmount()
    confirmContainer.remove()
    stubContainer.remove()
    const overlays = document.body.querySelectorAll('.am-confirm-dialog-overlay')
    overlays.forEach((el) => el.remove())
  })

  it('确认框待决时按 Esc：确认框取消且同级监听器不再收到该事件', async () => {
    const pending = showConfirm({ message: '恢复原图确认' })
    void pending.catch(() => {})
    await nextTick()
    expect(confirmState.value.visible).toBe(true)

    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    })
    window.dispatchEvent(escEvent)
    await nextTick()

    // 确认框已取消
    expect(confirmState.value.visible).toBe(false)
    expect(escEvent.defaultPrevented).toBe(true)
    // 同级 window 捕获监听器（编辑器）没有收到 Esc —— 否则整个编辑器会被同时关闭
    expect(receivedEvents).not.toContain('Escape')
  })

  it('无确认框时按 Esc：同级监听器正常收到事件', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    }))
    await nextTick()
    expect(receivedEvents).toContain('Escape')
    expect(confirmState.value.visible).toBe(false)
  })
})
