import { ref } from 'vue'

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export const confirmState = ref({
  visible: false,
  options: {} as ConfirmOptions,
  resolve: (_value: boolean) => {},
})

/**
 * 全局单例确认弹窗。
 *
 * 注意：同一时刻只支持一个待决确认流程。并发调用 showConfirm 时，
 * 后到者的 confirmState 会整体覆盖先到者的 resolve，先到者的 Promise 将永不确定。
 * 当前所有调用点均为模态串行流程，不会并发；若未来出现并发场景，需先把这里改为队列化。
 */
export function showConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState.value = {
      visible: true,
      options,
      resolve,
    }
  })
}

export function closeConfirm(result: boolean) {
  confirmState.value.visible = false
  if (confirmState.value.resolve) {
    confirmState.value.resolve(result)
  }
}
