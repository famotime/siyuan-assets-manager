/**
 * 图片编辑器可用工具定义与默认配置
 * 自动同步 tui-image-editor 的构建期工具白名单
 */

import { t } from '@/i18n'
import { getEnabledEditorMenus } from './tui-image-editor-bridge'

export interface ImageEditorToolItem {
  key: string
  icon: string
}

const DEFAULT_FALLBACK_TOOL_ICON = `<svg viewBox="0 0 24 24" width="16" height="16"><rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.75"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>`

const KNOWN_TOOL_ICONS: Record<string, string> = {
  resize: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M15 3h6v6 M9 21H3v-6 M21 3l-7 7 M3 21l7-7"/></svg>`,
  crop: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M6 2v14a2 2 0 0 0 2 2h14 M2 6h14a2 2 0 0 1 2 2v14"/></svg>`,
  flip: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" stroke="none" d="M11 0h1v24h-1zM19 21v-1h2v-2h1v2a1 1 0 0 1-1 1h-2zm-2 0h-3v-1h3v1zm5-5h-1v-3h1v3zm0-5h-1V8h1v3zm0-5h-1V4h-2V3h2a1 1 0 0 1 1 1v2zm-5-3v1h-3V3h3zM9 3v1H2v16h7v1H2a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h7z"/></svg>`,
  rotate: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="none" d="M0 0h24v24H0z"/><path fill="currentColor" stroke="none" d="M8.349 22.254a10.002 10.002 0 0 1-2.778-1.719l.65-.76a9.002 9.002 0 0 0 2.495 1.548l-.367.931zm2.873.704l.078-.997a9 9 0 1 0-.557-17.852l-.14-.99A10.076 10.076 0 0 1 12.145 3c5.523 0 10 4.477 10 10s-4.477 10-10 10c-.312 0-.62-.014-.924-.042zm-7.556-4.655a9.942 9.942 0 0 1-1.253-2.996l.973-.234a8.948 8.948 0 0 0 1.124 2.693l-.844.537zm-1.502-5.91A9.949 9.949 0 0 1 2.88 9.23l.925.382a8.954 8.954 0 0 0-.644 2.844l-.998-.062zm2.21-5.686c.687-.848 1.51-1.58 2.436-2.166l.523.852a9.048 9.048 0 0 0-2.188 1.95l-.771-.636z"/><path stroke="currentColor" fill="none" stroke-linecap="square" d="M13 1l-2.5 2.5L13 6"/></svg>`,
  stitch: `<svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="4" width="8" height="16" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.75"/><rect x="13" y="4" width="8" height="16" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.75"/></svg>`,
  compress: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M4 14h6v6 M20 10h-6V4 M14 10l7-7 M10 14l-7 7"/></svg>`,
  draw: `<svg viewBox="0 0 32 32" width="16" height="16"><path fill="currentColor" stroke="none" d="M29.502 3.415a3.559 3.559 0 0 0-4.974-.09L11.043 16.032l-.014-.002l-2.129 2.1a1.997 1.997 0 0 0-.389.538a3.976 3.976 0 0 0-2.365.683A4.909 4.909 0 0 0 3.7 23.559a2.668 2.668 0 0 1-.7 1.925l-.789.739l-.059.324a1.473 1.473 0 0 0 1.023 1.677l2.579.783l.5.1a7.015 7.015 0 0 0 6.647-2.412c.574-.684.9-1.539.93-2.426c.25-.095.486-.244.69-.444l.798-.788l.015.03L29.527 8.39a3.559 3.559 0 0 0-.025-4.974m-14.608 17.23l-2.81-2.846L25.9 4.78a1.559 1.559 0 0 1 2.19 2.218zm-8.28 6.496l-.33-.061L4.7 26.6a4.91 4.91 0 0 0 .988-2.813a2.985 2.985 0 0 1 1.546-2.758a2 2 0 0 1 2.559.232l1.454 1.459a2 2 0 0 1 .117 2.694a5.016 5.016 0 0 1-4.75 1.727"/></svg>`,
  eraser: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M20 20H7L3 16c-1-1-1-2.5 0-3.5L13.5 2c1-1 2.5-1 3.5 0l4 4c1 1 1 2.5 0 3.5L11 19.5z M16 5.5L7.5 14 M2 20h20"/></svg>`,
  lasso: `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9.703 2.265A10.026 10.026 0 0 1 12 2c.79 0 1.559.092 2.297.265a.75.75 0 1 1-.343 1.46A8.527 8.527 0 0 0 12 3.5c-.673 0-1.327.078-1.954.225a.75.75 0 1 1-.343-1.46z" fill="currentColor" stroke="none"/><path d="M7.773 3.736a.75.75 0 0 1-.242 1.032 8.548 8.548 0 0 0-2.763 2.763.75.75 0 1 1-1.275-.79 10.048 10.048 0 0 1 3.248-3.248.75.75 0 0 1 1.032.243z" fill="currentColor" stroke="none"/><path d="M16.227 3.736a.75.75 0 0 1 1.032-.243 10.048 10.048 0 0 1 3.248 3.248.75.75 0 1 1-1.275.79 8.55 8.55 0 0 0-2.763-2.763.75.75 0 0 1-.242-1.032z" fill="currentColor" stroke="none"/><path d="M3.167 9.144a.75.75 0 0 1 .558.902A8.527 8.527 0 0 0 3.5 12c0 .673.078 1.327.225 1.954a.75.75 0 1 1-1.46.343A10.026 10.026 0 0 1 2 12c0-.79.092-1.559.265-2.297a.75.75 0 0 1 .902-.559z" fill="currentColor" stroke="none"/><path d="M20.833 9.144a.75.75 0 0 1 .902.559C21.908 10.44 22 11.21 22 12c0 .79-.092 1.559-.265 2.297a.75.75 0 1 1-1.46-.343c.147-.627.225-1.28.225-1.954 0-.673-.078-1.327-.226-1.954a.75.75 0 0 1 .559-.902z" fill="currentColor" stroke="none"/><path d="M3.736 16.227a.75.75 0 0 1 1.032.242 8.548 8.548 0 0 0 2.763 2.763.75.75 0 1 1-.79 1.275 10.048 10.048 0 0 1-3.248-3.248.75.75 0 0 1 .243-1.032z" fill="currentColor" stroke="none"/><path d="M20.42 17.085a.75.75 0 1 0-1.34-.67l-.003.004-.015.029a8.004 8.004 0 0 1-.358.59 9.58 9.58 0 0 1-.965 1.218c-1.17-1.073-2.756-2.006-4.74-2.006-2.347 0-3.99 1.203-3.99 2.875S10.653 22 13 22c1.942 0 3.495-.75 4.658-1.645a11.73 11.73 0 0 1 1.315 2.01c.033.065.058.116.073.149l.017.035.004.009a.75.75 0 0 0 1.368-.615c-.087-.183 0-.001 0-.001v-.002l-.003-.004-.007-.015a11.874 11.874 0 0 0-.464-.87 13.199 13.199 0 0 0-1.189-1.703 11.057 11.057 0 0 0 1.525-2.032l.09-.162.024-.047.007-.014.002-.005.002-.003zM13 17.75c1.433 0 2.644.652 3.616 1.512-.95.7-2.155 1.238-3.616 1.238-1.973 0-2.49-.922-2.49-1.375 0-.453.517-1.375 2.49-1.375z" fill="currentColor" stroke="none"/></svg>`,
  shape: `<svg viewBox="0 0 24 24" width="16" height="16"><path stroke="none" fill="currentColor" d="M14.706 8H21a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-4h1v4h12V9h-5.706l-.588-1z"/><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" d="M8.5 1.5l7.5 13H1z"/></svg>`,
  icon: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" d="M11.923 19.136L5.424 22l.715-7.065-4.731-5.296 6.94-1.503L11.923 2l3.574 6.136 6.94 1.503-4.731 5.296L18.42 22z"/></svg>`,
  text: `<svg viewBox="0 0 24 24" width="16" height="16"><path stroke="none" fill="currentColor" d="M4 3h15a1 1 0 0 1 1 1H3a1 1 0 0 1 1-1zM3 4h1v1H3zM19 4h1v1h-1z"/><path stroke="none" fill="currentColor" d="M11 3h1v18h-1z"/><path stroke="none" fill="currentColor" d="M10 20h3v1h-3z"/></svg>`,
  mosaic: `<svg viewBox="0 0 24 24" width="16" height="16"><path stroke="none" fill="currentColor" d="M3 3h5v5H3zm7 0h5v5h-5zm7 0h5v5h-5zM3 10h5v5H3zm7 0h5v5h-5zm7 0h5v5h-5zM3 17h5v5H3zm7 0h5v5h-5zm7 0h5v5h-5z"/></svg>`,
  annotation: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M10 4.5H21 M10 9.5H21 M10 14.5H21 M10 19.5H21"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 14.5H6V16L3 19V19.5H6"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 5.5L4.5 4.5V9.5 M4.5 9.5H3.5 M4.5 9.5H5.5"/></svg>`,
  mask: `<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="4.5" stroke="currentColor" fill="none"/><path stroke="none" fill="currentColor" d="M2 1h20a1 1 0 0 1 1 1v20a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1zm0 1v20h20V2H2z"/></svg>`,
  filter: `<svg viewBox="0 0 24 24" width="16" height="16"><path stroke="none" fill="currentColor" d="M12 7v1H2V7h10zm6 0h4v1h-4V7zM12 16v1h10v-1H12zm-6 0H2v1h4v-1z"/><path stroke="none" fill="currentColor" d="M8.5 20a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm0-1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM15.5 11a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm0-1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"/></svg>`,
}

function buildToolItem(key: string): ImageEditorToolItem {
  return {
    key,
    icon: KNOWN_TOOL_ICONS[key] || DEFAULT_FALLBACK_TOOL_ICON,
  }
}

function resolveTuiWhitelistKeys(): string[] {
  try {
    const enabled = getEnabledEditorMenus()
    if (Array.isArray(enabled) && enabled.length > 0) {
      return [...enabled]
    }
  } catch {
    // 测试或非完整运行时降级回内置图标键列表
  }
  return Object.keys(KNOWN_TOOL_ICONS)
}

/**
 * 动态获取与 tui-image-editor 白名单同步的工具项列表
 */
export function getAvailableEditorTools(): ImageEditorToolItem[] {
  return resolveTuiWhitelistKeys().map(buildToolItem)
}

export const ALL_IMAGE_EDITOR_TOOLS: ImageEditorToolItem[] = getAvailableEditorTools()

/**
 * 工具显示名（走 i18n 词条 tool.*，未收录的新工具回退为原始 key）。
 * 必须在使用时调用，不能在模块顶层求值（模块加载早于插件初始化）。
 */
export function getEditorToolLabel(key: string): string {
  const i18nKey = `tool.${key}`
  const label = t(i18nKey)
  return label === i18nKey ? key : label
}

export const DEFAULT_IMAGE_EDITOR_TOOLS: string[] = resolveTuiWhitelistKeys()

/**
 * 将已保存的宿主工具列表与 tui-image-editor 当前白名单同步：
 * - 白名单中新增的工具（不在 knownTools 中）自动加入启用列表
 * - 白名单中已移除的工具自动剔除
 * - 尊重用户在设置中手动关闭的旧工具
 */
export function syncEditorToolsWithWhitelist(
  savedTools: string[] | undefined,
  knownTools: string[] | undefined,
  whitelist: string[] = resolveTuiWhitelistKeys(),
): {
  imageEditorTools: string[]
  knownEditorTools: string[]
  changed: boolean
} {
  const whitelistSet = new Set(whitelist)
  if (!Array.isArray(savedTools)) {
    return {
      imageEditorTools: [...whitelist],
      knownEditorTools: [...whitelist],
      changed: true,
    }
  }

  const knownSet = new Set(Array.isArray(knownTools) ? knownTools : savedTools)
  const savedSet = new Set(savedTools.filter((k) => whitelistSet.has(k)))

  for (const key of whitelist) {
    if (!knownSet.has(key)) {
      savedSet.add(key)
    }
  }

  const nextTools = whitelist.filter((k) => savedSet.has(k))
  const nextKnown = [...whitelist]
  const changed =
    nextTools.length !== savedTools.length
    || nextTools.some((k, idx) => k !== savedTools[idx])
    || !Array.isArray(knownTools)
    || nextKnown.length !== knownTools.length
    || nextKnown.some((k, idx) => k !== knownTools[idx])

  return {
    imageEditorTools: nextTools,
    knownEditorTools: nextKnown,
    changed,
  }
}
