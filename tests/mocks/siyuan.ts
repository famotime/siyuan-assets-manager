export class Plugin {
  name = 'siyuan-assets-manager'
  i18n = {}
  eventBus = {
    on: () => {},
    off: () => {},
  }

  addIcons() {}
  loadData() { return Promise.resolve(null) }
  saveData() { return Promise.resolve() }
}
export function getFrontend() {
  return 'desktop'
}
export class Setting {
  constructor() {}
  addItem() {}
  open() {}
}
export function openTab() {
  return Promise.resolve()
}
export function showMessage() {}

// src 实际导入但现有测试未触发的运行时导出：补上最小桩，
// 避免未来测试走到相关路径时出现 "X is not a constructor" / "X is not a function"
export class Menu {
  addItem() {
    return this
  }

  open() {}
  close() {}
}
export async function fetchSyncPost() {
  return {
    code: 0,
    msg: '',
    data: {},
  }
}
