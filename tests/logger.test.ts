import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  error,
  log,
  warn,
} from '../src/utils/logger'
import { usePlugin } from '../src/utils/plugin-context'

describe('logger module', () => {
  let consoleLogSpy: any
  let consoleWarnSpy: any
  let consoleErrorSpy: any

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('silences log/warn but always prints error when enableLogging is false', () => {
    const fakePlugin = { settings: { enableLogging: false } } as any
    usePlugin(fakePlugin)

    log('test log')
    warn('test warn')
    error('test error')

    expect(consoleLogSpy).not.toHaveBeenCalled()
    expect(consoleWarnSpy).not.toHaveBeenCalled()
    // 错误级诊断不受门控：删除/回退失败等关键信息必须始终可见
    expect(consoleErrorSpy).toHaveBeenCalledWith('[AssetsManager]', 'test error')
  })

  it('silences log/warn but always prints error when plugin is uninitialized or null', () => {
    usePlugin(null as any)

    log('uninitialized log')
    warn('uninitialized warn')
    error('uninitialized error')

    expect(consoleLogSpy).not.toHaveBeenCalled()
    expect(consoleWarnSpy).not.toHaveBeenCalled()
    expect(consoleErrorSpy).toHaveBeenCalledWith('[AssetsManager]', 'uninitialized error')
  })

  it('prints console logs when enableLogging is true', () => {
    const fakePlugin = { settings: { enableLogging: true } } as any
    usePlugin(fakePlugin)

    log('enabled log message')
    warn('enabled warn message')
    error('enabled error message')

    expect(consoleLogSpy).toHaveBeenCalledWith('[AssetsManager]', 'enabled log message')
    expect(consoleWarnSpy).toHaveBeenCalledWith('[AssetsManager]', 'enabled warn message')
    expect(consoleErrorSpy).toHaveBeenCalledWith('[AssetsManager]', 'enabled error message')
  })
})
