import { usePlugin } from './plugin-context'

function isLoggingEnabled(): boolean {
  try {
    const plugin = usePlugin() as any
    return Boolean(plugin?.settings?.enableLogging)
  } catch {
    return false
  }
}

export function log(...args: any[]): void {
  if (isLoggingEnabled()) {
    console.log('[AssetsManager]', ...args)
  }
}

export function warn(...args: any[]): void {
  if (isLoggingEnabled()) {
    console.warn('[AssetsManager]', ...args)
  }
}

export function error(...args: any[]): void {
  // 错误级诊断不受 enableLogging 门控：删除失败、回退失败等关键信息
  // 必须始终可见，否则用户关日志时问题完全无从排查
  console.error('[AssetsManager]', ...args)
}

