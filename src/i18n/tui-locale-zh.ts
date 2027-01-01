import { getEditorLocaleZhCN } from '../utils/tui-image-editor-bridge'

/**
 * 宿主（思源资源管家）对 tui-image-editor 内置中文语言包的差异覆盖。
 * 其余所有菜单、子菜单、按钮、图层面板与空状态词条均自动同步自 tui-image-editor 的 zh_CN.js，
 * 避免上游新增词条时出现漏翻回退英文。
 */
const HOST_LOCALE_OVERRIDES: Record<string, string> = {
  'Image Editor': '资源管家',
  'Horizontal Stitch': '横向拼接',
  'Vertical Stitch': '纵向拼接',
  'Distance': '边距',
}

const localeZhCN: Record<string, string> = {
  ...getEditorLocaleZhCN(),
  ...HOST_LOCALE_OVERRIDES,
}

export default localeZhCN
