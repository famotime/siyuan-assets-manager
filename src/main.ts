import {
  Plugin,
} from "siyuan"
import { createApp } from 'vue'
import App from './App.vue'
import { cancelAllPendingConfirms } from './utils/confirm'
import { usePlugin } from './utils/plugin-context'
import { getPluginAppElementId } from './utils/plugin-entry'

// 重新导出以保持既有 `@/main` 引用可用；工具模块请直接从 plugin-context 导入
export { usePlugin }


let app = null
export function init(plugin: Plugin) {
  // bind plugin hook
  usePlugin(plugin)

  const div = document.createElement('div')
  div.classList.add('siyuan-assets-manager-app')
  div.id = getPluginAppElementId(plugin.name)
  // 强制设置内联物理脱标与零尺寸样式，确保无论全局 CSS 何时加载，该容器在思源宿主 body (flex-column) 中永远不占用任何布局高度
  div.style.cssText = 'position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; margin: 0 !important; padding: 0 !important; border: none !important; overflow: visible !important; pointer-events: none !important; z-index: 200;'
  app = createApp(App)
  app.mount(div)
  document.body.appendChild(div)
}

export function destroy(pluginName?: string) {
  // 先冲刷待决确认：弹窗 DOM 即将随 unmount 消失，pending 的 Promise 若不结算
  // 会让调用方 await 永久悬挂（同会话内再挂载时依旧死等）
  cancelAllPendingConfirms()
  app?.unmount()
  // 置空模块引用：重复 destroy 不再对已卸载实例二次 unmount，重复 init 不再复用旧实例
  app = null
  const div = pluginName ? document.getElementById(getPluginAppElementId(pluginName)) : null
  if (div) {
    document.body.removeChild(div)
  }
}
