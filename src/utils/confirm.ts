import { ref } from 'vue'

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

interface PendingConfirm {
  options: ConfirmOptions
  resolve: (value: boolean) => void
}

export const confirmState = ref({
  visible: false,
  options: {} as ConfirmOptions,
  resolve: (_value: boolean) => {},
})

/**
 * 全局单例确认弹窗。
 *
 * 同一时刻只渲染一个待决确认；并发调用 showConfirm 时后到者进入队列，
 * 当前确认关闭后依次出列——先到者的 Promise 不再被覆盖而永久悬挂，
 * 也不会出现 closeConfirm 错配应答（settle 的永远是当前确认的 resolve）。
 */
const pendingConfirmQueue: PendingConfirm[] = []
let hasActiveConfirm = false

export function showConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (hasActiveConfirm) {
      pendingConfirmQueue.push({
        options,
        resolve,
      })
      return
    }
    hasActiveConfirm = true
    confirmState.value = {
      visible: true,
      options,
      resolve,
    }
  })
}

export function closeConfirm(result: boolean) {
  const current = confirmState.value
  if (!current.visible) return
  current.resolve(result)
  // 复位 resolve：防止重复 closeConfirm 二次 settle，也消除"已关闭仍持有旧应答"的歧义
  confirmState.value = {
    visible: false,
    options: {} as ConfirmOptions,
    resolve: (_value: boolean) => {},
  }

  // 队列中的下一个确认出列（保持 hasActiveConfirm，链式交接）
  const next = pendingConfirmQueue.shift()
  if (next) {
    confirmState.value = {
      visible: true,
      options: next.options,
      resolve: next.resolve,
    }
  } else {
    hasActiveConfirm = false
  }
}

/**
 * 冲刷所有待决确认（插件卸载/弹窗树卸载时调用）：
 * 当前确认与队列中的全部等待者一律以 false 结算，
 * 避免调用方的 await 永久悬挂。
 */
export function cancelAllPendingConfirms(): void {
  const current = confirmState.value
  if (current.visible) {
    current.resolve(false)
  }
  confirmState.value = {
    visible: false,
    options: {} as ConfirmOptions,
    resolve: (_value: boolean) => {},
  }
  for (const pending of pendingConfirmQueue) {
    pending.resolve(false)
  }
  pendingConfirmQueue.length = 0
  hasActiveConfirm = false
}
