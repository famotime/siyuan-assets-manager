import { readAssetFile } from './file-system'
import { warn } from './logger'

export interface ISuperBlockImageItem {
  /** 布局树内部唯一键 */
  key: string
  /** 图层显示名称 */
  name: string
  /** 图片来源类型 */
  sourceType: 'asset' | 'external'
  /** 本地资产路径（assets/xxx）或外部 URL */
  sourcePath: string
  /** 本地资产文件名（仅 sourceType === 'asset'） */
  assetName?: string
}

export type SuperBlockLayoutNode =
  | {
    type: 'group'
    direction: 'col' | 'row'
    children: SuperBlockLayoutNode[]
  }
  | {
    type: 'image'
    item: ISuperBlockImageItem
  }

export interface ISuperBlockExtractResult {
  superBlockId: string
  images: ISuperBlockImageItem[]
  layoutTree: SuperBlockLayoutNode
}

export interface ISuperBlockPlacement {
  item: ISuperBlockImageItem
  left: number
  top: number
  width: number
  height: number
}

export interface IResolvedLayerInput {
  item: ISuperBlockImageItem
  url: string
  width: number
  height: number
  objectUrlToRevoke?: string
}

function parseAssetNameFromSrc(rawSrc: string): string | null {
  let decoded = rawSrc
  try {
    decoded = decodeURIComponent(rawSrc)
  } catch {
    // 保留原始字符串继续匹配
  }
  if (!decoded.includes('assets/')) {
    return null
  }
  const parts = decoded.split('assets/')
  const after = parts[parts.length - 1]
  const clean = after.split('?')[0].split('#')[0].trim()
  const result = clean.replace(/^["']|["']$/g, '').replace(/\)$/, '')
  return result || null
}

function extractNameFromExternalUrl(rawSrc: string, index: number): string {
  try {
    const url = new URL(rawSrc)
    const seg = url.pathname.split('/').filter(Boolean).pop()
    if (seg) {
      return decodeURIComponent(seg)
    }
  } catch {
    // 忽略 URL 解析失败
  }
  return `image-${index + 1}`
}

function readRawImgSrc(el: Element): string | null {
  const direct =
    el.getAttribute('data-src')
    || el.getAttribute('src')
    || (el as HTMLElement).dataset?.src
  if (direct) return direct.trim()

  const nestedImg = el.querySelector('img')
  if (nestedImg) {
    const nested =
      nestedImg.getAttribute('data-src')
      || nestedImg.getAttribute('src')
      || (nestedImg as HTMLElement).dataset?.src
    if (nested) return nested.trim()
  }
  return null
}

function isSupportedExternalSrc(src: string): boolean {
  return /^https?:\/\//i.test(src) || /^data:image\//i.test(src)
}

/**
 * 从任意元素向上查找最外层超级块元素（`[data-type="NodeSuperBlock"]`）
 */
export function findOutermostSuperBlock(element: Element | null): HTMLElement | null {
  if (!element) return null

  let current: Element | null = element.closest('[data-type="NodeSuperBlock"]')
  let outermost: HTMLElement | null = current as HTMLElement | null

  while (current && current.parentElement) {
    const parentSb = current.parentElement.closest('[data-type="NodeSuperBlock"]')
    if (!parentSb) break
    outermost = parentSb as HTMLElement
    current = parentSb
  }

  return outermost
}

function isSuperBlockElement(el: Element): boolean {
  return el.getAttribute('data-type') === 'NodeSuperBlock'
}

function collectLeafImageNodes(
  container: Element,
  state: { counter: number, images: ISuperBlockImageItem[] },
): SuperBlockLayoutNode[] {
  const imgWrappers = Array.from(container.querySelectorAll('[data-type="img"], span.img, img'))
  const seenImgElements = new Set<Element>()
  const nodes: SuperBlockLayoutNode[] = []

  for (const el of imgWrappers) {
    // 若 wrapper 是 span[data-type="img"]，记录其内部 img 以免重复收集
    const innerImg = el.tagName === 'IMG' ? el : el.querySelector('img')
    if (innerImg && seenImgElements.has(innerImg)) {
      continue
    }
    if (el.tagName === 'IMG' && el.closest('[data-type="img"], span.img')) {
      continue
    }
    if (innerImg) {
      seenImgElements.add(innerImg)
    }

    const rawSrc = readRawImgSrc(el)
    if (!rawSrc) continue

    const assetName = parseAssetNameFromSrc(rawSrc)
    let item: ISuperBlockImageItem | null = null
    const index = state.counter++

    if (assetName) {
      item = {
        key: `sb_img_${index}`,
        name: assetName,
        sourceType: 'asset',
        sourcePath: `assets/${assetName}`,
        assetName,
      }
    } else if (isSupportedExternalSrc(rawSrc)) {
      item = {
        key: `sb_img_${index}`,
        name: extractNameFromExternalUrl(rawSrc, index),
        sourceType: 'external',
        sourcePath: rawSrc,
      }
    }

    if (item) {
      state.images.push(item)
      nodes.push({
        type: 'image',
        item,
      })
    }
  }

  return nodes
}

function buildLayoutTree(
  el: Element,
  state: { counter: number, images: ISuperBlockImageItem[] },
): SuperBlockLayoutNode | null {
  if (isSuperBlockElement(el)) {
    const direction: 'col' | 'row' = el.getAttribute('data-sb-layout') === 'col' ? 'col' : 'row'
    const children: SuperBlockLayoutNode[] = []

    for (const child of Array.from(el.children)) {
      if (child.classList.contains('protyle-attr')) continue
      const childNode = buildLayoutTree(child, state)
      if (childNode) {
        children.push(childNode)
      }
    }

    if (children.length === 0) return null
    if (children.length === 1) return children[0]
    return {
      type: 'group',
      direction,
      children,
    }
  }

  // 非超级块容器：若自身内部还包含嵌套超级块，则按文档子元素递归
  if (el.querySelector('[data-type="NodeSuperBlock"]')) {
    const children: SuperBlockLayoutNode[] = []
    for (const child of Array.from(el.children)) {
      const childNode = buildLayoutTree(child, state)
      if (childNode) children.push(childNode)
    }
    if (children.length === 0) return null
    if (children.length === 1) return children[0]
    return {
      type: 'group',
      direction: 'row',
      children,
    }
  }

  const leafImages = collectLeafImageNodes(el, state)
  if (leafImages.length === 0) return null
  if (leafImages.length === 1) return leafImages[0]
  return {
    type: 'group',
    direction: 'col',
    children: leafImages,
  }
}

/**
 * 从最外层超级块提取所有图片（本地 assets 与外链）及布局树。
 * 若超级块内少于 2 张有效图片，返回 null（走原有单图编辑流程）。
 */
export function extractSuperBlockImages(superBlockEl: HTMLElement | null): ISuperBlockExtractResult | null {
  if (!superBlockEl) return null
  const superBlockId = superBlockEl.getAttribute('data-node-id') || ''
  if (!superBlockId) return null

  const state = {
    counter: 0,
    images: [] as ISuperBlockImageItem[],
  }
  const layoutTree = buildLayoutTree(superBlockEl, state)
  if (!layoutTree || state.images.length < 2) {
    return null
  }

  return {
    superBlockId,
    images: state.images,
    layoutTree,
  }
}

interface MeasuredLayoutNode {
  width: number
  height: number
  node:
    | {
      type: 'group'
      direction: 'col' | 'row'
      children: MeasuredLayoutNode[]
    }
    | {
      type: 'image'
      item: ISuperBlockImageItem
    }
}

function measureLayoutTree(
  node: SuperBlockLayoutNode,
  sizeMap: Map<string, { width: number, height: number }>,
): MeasuredLayoutNode | null {
  if (node.type === 'image') {
    const size = sizeMap.get(node.item.key)
    if (!size || size.width <= 0 || size.height <= 0) return null
    return {
      width: size.width,
      height: size.height,
      node: {
        type: 'image',
        item: node.item,
      },
    }
  }

  const measuredChildren = node.children
    .map((child) => measureLayoutTree(child, sizeMap))
    .filter((child): child is MeasuredLayoutNode => child !== null)

  if (measuredChildren.length === 0) return null

  if (node.direction === 'col') {
    const width = measuredChildren.reduce((sum, c) => sum + c.width, 0)
    const height = measuredChildren.reduce((max, c) => Math.max(max, c.height), 0)
    return {
      width,
      height,
      node: {
        type: 'group',
        direction: 'col',
        children: measuredChildren,
      },
    }
  }

  const width = measuredChildren.reduce((max, c) => Math.max(max, c.width), 0)
  const height = measuredChildren.reduce((sum, c) => sum + c.height, 0)
  return {
    width,
    height,
    node: {
      type: 'group',
      direction: 'row',
      children: measuredChildren,
    },
  }
}

function placeMeasuredTree(
  measured: MeasuredLayoutNode,
  offsetX: number,
  offsetY: number,
  out: ISuperBlockPlacement[],
) {
  if (measured.node.type === 'image') {
    out.push({
      item: measured.node.item,
      left: offsetX + measured.width / 2,
      top: offsetY + measured.height / 2,
      width: measured.width,
      height: measured.height,
    })
    return
  }

  if (measured.node.direction === 'col') {
    let cursorX = offsetX
    for (const child of measured.node.children) {
      const childY = offsetY + (measured.height - child.height) / 2
      placeMeasuredTree(child, cursorX, childY, out)
      cursorX += child.width
    }
    return
  }

  let cursorY = offsetY
  for (const child of measured.node.children) {
    const childX = offsetX + (measured.width - child.width) / 2
    placeMeasuredTree(child, childX, cursorY, out)
    cursorY += child.height
  }
}

/**
 * 按超级块横排/竖排（含嵌套）结构计算各图片的 0 间距、交叉轴居中坐标与总画布尺寸
 */
export function computeSuperBlockLayoutPositions(
  layoutTree: SuperBlockLayoutNode,
  sizeMap: Map<string, { width: number, height: number }>,
): {
  artboardWidth: number
  artboardHeight: number
  placements: ISuperBlockPlacement[]
} {
  const measured = measureLayoutTree(layoutTree, sizeMap)
  if (!measured) {
    return {
      artboardWidth: 0,
      artboardHeight: 0,
      placements: [],
    }
  }

  const placements: ISuperBlockPlacement[] = []
  placeMeasuredTree(measured, 0, 0, placements)

  return {
    artboardWidth: Math.max(1, Math.round(measured.width)),
    artboardHeight: Math.max(1, Math.round(measured.height)),
    placements,
  }
}

function probeImageWithTimeout(src: string, crossOrigin: boolean, timeoutMs = 4000): Promise<{ width: number, height: number } | null> {
  return new Promise((resolve) => {
    let settled = false
    const done = (res: { width: number, height: number } | null) => {
      if (!settled) {
        settled = true
        resolve(res)
      }
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    const img = new Image()
    if (crossOrigin) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => {
      clearTimeout(timer)
      const width = img.naturalWidth || img.width || 0
      const height = img.naturalHeight || img.height || 0
      done(width > 0 && height > 0
        ? {
            width,
            height,
          }
        : null)
    }
    img.onerror = () => {
      clearTimeout(timer)
      done(null)
    }
    img.src = src
  })
}

/**
 * 批量解析超级块中各图片的加载 URL 与自然尺寸；
 * 单张外链或资产加载失败/跨域受限时返回失败清单，不阻断其余图片加载。
 */
export async function resolveSuperBlockLayerInputs(
  items: ISuperBlockImageItem[],
): Promise<{
  resolved: IResolvedLayerInput[]
  failed: ISuperBlockImageItem[]
}> {
  const resolved: IResolvedLayerInput[] = []
  const failed: ISuperBlockImageItem[] = []

  const results = await Promise.all(items.map(async (item) => {
    try {
      if (item.sourceType === 'asset' && item.assetName) {
        const blob = await readAssetFile(item.assetName)
        if (!blob) {
          return {
            ok: false as const,
            item,
          }
        }
        const objectUrl = URL.createObjectURL(blob)
        const dims = await probeImageWithTimeout(objectUrl, false)
        if (!dims) {
          URL.revokeObjectURL(objectUrl)
          return {
            ok: false as const,
            item,
          }
        }
        return {
          ok: true as const,
          value: {
            item,
            url: objectUrl,
            width: dims.width,
            height: dims.height,
            objectUrlToRevoke: objectUrl,
          },
        }
      }

      // 外链或 data URL：必须以安全 CORS 模式加载，避免污染画布导致无法导出
      const directDims = await probeImageWithTimeout(item.sourcePath, true)
      if (directDims) {
        return {
          ok: true as const,
          value: {
            item,
            url: item.sourcePath,
            width: directDims.width,
            height: directDims.height,
          },
        }
      }

      // 降级尝试 fetch CORS 转 ObjectURL
      if (/^https?:\/\//i.test(item.sourcePath) && typeof fetch === 'function') {
        try {
          const resp = await fetch(item.sourcePath, { mode: 'cors' })
          if (resp.ok) {
            const blob = await resp.blob()
            const objectUrl = URL.createObjectURL(blob)
            const blobDims = await probeImageWithTimeout(objectUrl, false)
            if (blobDims) {
              return {
                ok: true as const,
                value: {
                  item,
                  url: objectUrl,
                  width: blobDims.width,
                  height: blobDims.height,
                  objectUrlToRevoke: objectUrl,
                },
              }
            }
            URL.revokeObjectURL(objectUrl)
          }
        } catch {
          // 跨域或网络不可达，走失败跳过逻辑
        }
      }

      warn(`[superblock-images] 图片加载或跨域校验失败，已跳过: ${item.sourcePath}`)
      return {
        ok: false as const,
        item,
      }
    } catch (e) {
      warn(`[superblock-images] 解析图片失败: ${item.sourcePath}`, e)
      return {
        ok: false as const,
        item,
      }
    }
  }))

  for (const r of results) {
    if (r.ok) {
      resolved.push(r.value)
    } else {
      failed.push(r.item)
    }
  }

  return {
    resolved,
    failed,
  }
}
