import type {
  IBaseImageState,
  IMultiLayerImageSpec,
  IVectorLayerData,
} from '../types/reedit'
import ImageEditorModule from 'tui-image-editor'
import { t } from '@/i18n'
import {
  error,
  log,
  warn,
} from './logger'

/**
 * 序列化 Fabric Canvas 对象时需要完整保留的自定义与关键交互属性清单
 */
export const SERIALIZE_PROPERTIES = [
  'id',
  'name',
  'selectable',
  'evented',
  'stroke',
  'strokeWidth',
  'strokeDashArray',
  'strokeLineCap',
  'strokeLineJoin',
  'fill',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'fontStyle',
  'text',
  'textAlign',
  'textDecoration',
  'left',
  'top',
  'width',
  'height',
  'scaleX',
  'scaleY',
  'angle',
  'arrowType',
  'markerNumber',
  'opacity',
  'rx',
  'ry',
  'points',
  'x1',
  'y1',
  'x2',
  'y2',
  'path',
  'originX',
  'originY',
  'annotationId',
  'relatedId',
  'hasControls',
  'hasBorders',
  'transparentCorners',
  'borderColor',
  'cornerColor',
  'cornerSize',
  'layerName',
  'sourceAssetPath',
  'flipX',
  'flipY',
  'cropX',
  'cropY',
]

/**
 * 解析不同打包器/CommonJS 互操作形态下的 ImageEditor 构造函数。
 */
export function resolveImageEditorConstructor(moduleValue: any): any {
  let candidate = moduleValue

  while (candidate?.default && candidate.default !== candidate) {
    candidate = candidate.default
  }

  if (typeof candidate !== 'function') {
    throw new TypeError('无法解析 tui-image-editor 构造函数')
  }

  return candidate
}

/**
 * 动态获取真正的 ImageEditor 构造函数。
 */
export function getImageEditor(): any {
  return resolveImageEditorConstructor(ImageEditorModule)
}

/**
 * 获取 tui-image-editor 内置的简体中文语言包。
 * 宿主 tui-locale-zh.ts 基于此对象叠加差异覆盖，避免词条不同步。
 */
export function getEditorLocaleZhCN(): Record<string, string> {
  try {
    const Editor = getImageEditor()
    if (Editor?.localeZhCN && typeof Editor.localeZhCN === 'object') {
      return Editor.localeZhCN
    }
  } catch {
    // 非完整运行时或单测环境下安全降级为空对象
  }
  return {}
}

/**
 * 查询 tui-image-editor 构建期 Feature Flags 是否启用了指定工具菜单
 */
export function isEditorMenuEnabled(menuName: string): boolean {
  const Editor = getImageEditor()
  if (typeof Editor?.isMenuEnabled === 'function') {
    return Editor.isMenuEnabled(menuName)
  }

  return true
}

/**
 * 使用 tui-image-editor 构建期 Feature Flags 获取或过滤可用工具菜单列表
 * 不传 candidateMenus 时，直接返回 tui-image-editor 当前启用的完整工具白名单
 */
export function getEnabledEditorMenus(candidateMenus?: string[]): string[] {
  const Editor = getImageEditor()
  if (typeof Editor?.getEnabledMenus === 'function') {
    return candidateMenus ? Editor.getEnabledMenus(candidateMenus) : Editor.getEnabledMenus()
  }

  if (!candidateMenus) {
    return []
  }

  return candidateMenus.filter((menuName) => isEditorMenuEnabled(menuName))
}

/**
 * 从 TUI Image Editor 实例中安全获取底层的 Fabric Canvas 实例
 */
export function getFabricCanvasFromTui(editorInstance: any): any {
  if (!editorInstance) return null

  if (typeof editorInstance.getCanvas === 'function') {
    return editorInstance.getCanvas()
  }
  if (editorInstance._graphics) {
    if (typeof editorInstance._graphics.getCanvas === 'function') {
      return editorInstance._graphics.getCanvas()
    }
    if (editorInstance._graphics._canvas) {
      return editorInstance._graphics._canvas
    }
  }
  return null
}

/**
 * 会话内 createObjectURL 得到的地址会在编辑器关闭时失效，不能写入二次编辑元数据。
 */
export function isEphemeralObjectUrl(src: unknown): boolean {
  return typeof src === 'string' && src.startsWith('blob:')
}

function resolveArtboardSize(editorInstance: any): { width: number, height: number } | undefined {
  const graphics = editorInstance?._graphics
  const artboard = editorInstance?.getArtboard?.()
    || graphics?.getArtboard?.()
    || editorInstance?.getCanvasSize?.()
    || graphics?.getCanvasSize?.()
  if (!artboard || !(artboard.width > 0) || !(artboard.height > 0)) {
    return undefined
  }
  return {
    width: Math.round(artboard.width),
    height: Math.round(artboard.height),
  }
}

/**
 * 图层模式的初始底图是普通 image。优先认 isBaseLayer，其次认图形层当前主图。
 */
function resolvePrimaryImageObject(editorInstance: any, fabricCanvas: any, objects: any[]): any {
  const flagged = objects.find((obj) => obj?.isBaseLayer && obj?.type === 'image' && obj !== fabricCanvas?.backgroundImage)
  if (flagged) return flagged

  const graphics = editorInstance?._graphics
  const fromGraphics = graphics?.getCanvasImage?.() || graphics?.getPrimaryImageObject?.()
  if (
    fromGraphics
    && fromGraphics !== fabricCanvas?.backgroundImage
    && objects.includes(fromGraphics)
  ) {
    return fromGraphics
  }

  return objects.find((obj) => obj?.type === 'image' && obj !== fabricCanvas?.backgroundImage) || null
}

function readPositive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * 只抄几何变换。src 往往是本次会话的 blob 地址，不能进入元数据。
 */
export function readBaseImageState(obj: any, artboard?: { width: number, height: number }): IBaseImageState | null {
  if (!obj) return null
  const state: IBaseImageState = {
    left: typeof obj.left === 'number' && Number.isFinite(obj.left) ? obj.left : 0,
    top: typeof obj.top === 'number' && Number.isFinite(obj.top) ? obj.top : 0,
    scaleX: readPositive(obj.scaleX, 1),
    scaleY: readPositive(obj.scaleY, 1),
    angle: typeof obj.angle === 'number' && Number.isFinite(obj.angle) ? obj.angle : 0,
  }
  if (typeof obj.width === 'number' && obj.width > 0) state.width = obj.width
  if (typeof obj.height === 'number' && obj.height > 0) state.height = obj.height
  if (typeof obj.originX === 'string' && obj.originX) state.originX = obj.originX
  if (typeof obj.originY === 'string' && obj.originY) state.originY = obj.originY
  if (obj.flipX) state.flipX = true
  if (obj.flipY) state.flipY = true
  if (typeof obj.cropX === 'number' && obj.cropX !== 0) state.cropX = obj.cropX
  if (typeof obj.cropY === 'number' && obj.cropY !== 0) state.cropY = obj.cropY
  if (artboard) state.artboard = artboard
  return state
}

/**
 * 把用户另贴的图片从 blob 地址收成 data URL。底图像素由原始文件承担，不走这里。
 */
function captureImageDataUrl(obj: any): string | null {
  try {
    const el = obj?.getElement?.() || obj?._element || obj?._originalElement
    if (!el) return null
    if (typeof el.toDataURL === 'function' && String(el.tagName || '').toUpperCase() === 'CANVAS') {
      return el.toDataURL('image/png')
    }
    const width = el.naturalWidth || el.width
    const height = el.naturalHeight || el.height
    if (!width || !height || typeof document === 'undefined') return null
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(el, 0, 0, width, height)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

function axisAlignedSize(width: number, height: number, angle: number): { width: number, height: number } {
  const rad = (angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return {
    width: width * cos + height * sin,
    height: width * sin + height * cos,
  }
}

function originOffset(anchor: number, size: number, origin: string | undefined): number {
  if (origin === 'center') return anchor - size / 2
  if (origin === 'right' || origin === 'bottom') return anchor - size
  return anchor
}

/**
 * 旧元数据没有画板尺寸时，用底图变换估算贴合后的画板。
 * 中心原点的旋转包围盒可以这样算；其它原点优先交给 fabric 的 getBoundingRect。
 */
function estimateArtboardFromState(state: IBaseImageState): { width: number, height: number } | null {
  const width = (state.width || 0) * (state.scaleX || 1)
  const height = (state.height || 0) * (state.scaleY || 1)
  if (width <= 0 || height <= 0) return null
  const aabb = axisAlignedSize(width, height, state.angle || 0)
  const left = originOffset(state.left || 0, aabb.width, state.originX)
  const top = originOffset(state.top || 0, aabb.height, state.originY)
  return {
    width: Math.max(1, Math.round(Math.max(left, 0) + aabb.width)),
    height: Math.max(1, Math.round(Math.max(top, 0) + aabb.height)),
  }
}

function artboardCovering(bounds: { left?: number, top?: number, width?: number, height?: number } | null): { width: number, height: number } | null {
  if (!bounds || !(bounds.width && bounds.width > 0) || !(bounds.height && bounds.height > 0)) {
    return null
  }
  const left = bounds.left || 0
  const top = bounds.top || 0
  return {
    width: Math.max(1, Math.round(Math.max(left, 0) + bounds.width)),
    height: Math.max(1, Math.round(Math.max(top, 0) + bounds.height)),
  }
}

function applyBaseImageState(
  editorInstance: any,
  fabricCanvas: any,
  primary: any,
  state: IBaseImageState,
): boolean {
  const img = primary || resolvePrimaryImageObject(editorInstance, fabricCanvas, fabricCanvas?.getObjects?.() || [])
  if (!img || typeof img.set !== 'function') {
    warn('[tui-bridge] 还原底图变换时找不到底图图层')
    return false
  }

  const patch: Record<string, unknown> = {
    left: state.left,
    top: state.top,
    scaleX: readPositive(state.scaleX, img.scaleX || 1),
    scaleY: readPositive(state.scaleY, img.scaleY || 1),
    angle: state.angle || 0,
    flipX: Boolean(state.flipX),
    flipY: Boolean(state.flipY),
  }
  if (state.originX) patch.originX = state.originX
  if (state.originY) patch.originY = state.originY
  if (typeof state.width === 'number' && state.width > 0) patch.width = state.width
  if (typeof state.height === 'number' && state.height > 0) patch.height = state.height
  if (typeof state.cropX === 'number') patch.cropX = state.cropX
  if (typeof state.cropY === 'number') patch.cropY = state.cropY
  img.set(patch)
  if (typeof img.setCoords === 'function') {
    img.setCoords()
  }

  const explicit = state.artboard && state.artboard.width > 0 && state.artboard.height > 0
    ? {
        width: Math.round(state.artboard.width),
        height: Math.round(state.artboard.height),
      }
    : null
  let measured: { width: number, height: number } | null = null
  if (!explicit && typeof img.getBoundingRect === 'function') {
    try {
      measured = artboardCovering(img.getBoundingRect(true, true))
    } catch {
      measured = null
    }
  }
  const artboard = explicit || measured || estimateArtboardFromState(state)
  const graphics = editorInstance?._graphics
  if (artboard && typeof graphics?.setArtboardDimension === 'function') {
    graphics.setArtboardDimension(artboard)
    if (typeof graphics.adjustCanvasDimension === 'function') {
      graphics.adjustCanvasDimension()
    }
  }
  if (typeof fabricCanvas?.renderAll === 'function') {
    fabricCanvas.renderAll()
  }
  return true
}

function splitRestorableObjects(vectorData: IVectorLayerData): {
  rest: any[]
  baseState: IBaseImageState | null
  skippedEphemeral: number
} {
  let legacyBase: any = null
  let skippedEphemeral = 0
  const rest: any[] = []
  for (const raw of vectorData.objects) {
    if (raw?.type === 'image' && isEphemeralObjectUrl(raw.src)) {
      skippedEphemeral++
      if (!legacyBase) legacyBase = raw
      continue
    }
    rest.push(raw)
  }
  const baseState = vectorData.baseImage || (legacyBase ? readBaseImageState(legacyBase) : null)
  return {
    rest,
    baseState,
    skippedEphemeral,
  }
}

/**
 * 从 TUI Image Editor 实例中抽取纯矢量标注图层（彻底排除底图与临时裁剪框）
 */
export function extractVectorDataFromTui(editorInstance: any): IVectorLayerData | null {
  const fabricCanvas = getFabricCanvasFromTui(editorInstance)
  if (!fabricCanvas) {
    warn('[tui-bridge] 无法从编辑器实例中获取 Fabric Canvas')
    return null
  }

  try {
    // 背景底图和初始底图图层都不进矢量数据：底图像素在原始文件里，这里只留变换。
    // 用户手动贴入的 image（sticker）仍然保留，但会话 blob 地址要收成 data URL。
    const bgImage = fabricCanvas.backgroundImage

    const allObjects: any[] = fabricCanvas.getObjects ? fabricCanvas.getObjects() : []

    // 为 Annotation 关联对标记全局唯一的 annotationId，方便反序列化时重建联动关系
    allObjects.forEach((obj, idx) => {
      if (obj.relatedObj && !obj.annotationId) {
        const id = `ann_${Date.now()}_${idx}`
        obj.annotationId = id
        if (obj.relatedObj) {
          obj.relatedObj.annotationId = id
        }
      }
    })

    const sourceImageObjects = allObjects.filter(
      (obj) => obj !== bgImage && obj?.type === 'image' && typeof obj?.sourceAssetPath === 'string' && obj.sourceAssetPath.length > 0,
    )
    const isMultiLayerMode = sourceImageObjects.length > 0
    const sourceImageSet = new Set(sourceImageObjects)

    const primary = isMultiLayerMode ? null : resolvePrimaryImageObject(editorInstance, fabricCanvas, allObjects)
    const artboardSize = resolveArtboardSize(editorInstance)
    const baseImage = primary
      ? readBaseImageState(primary, artboardSize)
      : (isMultiLayerMode && artboardSize
          ? {
              left: 0,
              top: 0,
              scaleX: 1,
              scaleY: 1,
              angle: 0,
              artboard: artboardSize,
            }
          : null)

    const imageLayers: IMultiLayerImageSpec[] = sourceImageObjects.map((obj) => {
      const sourcePath = String(obj.sourceAssetPath)
      const isAsset = sourcePath.startsWith('assets/')
      const assetName = isAsset ? sourcePath.slice('assets/'.length) : undefined
      return {
        name: String(obj.layerName || assetName || 'Image'),
        sourceType: isAsset ? 'asset' : 'external',
        sourcePath,
        ...(assetName ? { assetName } : {}),
        left: typeof obj.left === 'number' && Number.isFinite(obj.left) ? obj.left : 0,
        top: typeof obj.top === 'number' && Number.isFinite(obj.top) ? obj.top : 0,
        ...(typeof obj.width === 'number' && obj.width > 0 ? { width: obj.width } : {}),
        ...(typeof obj.height === 'number' && obj.height > 0 ? { height: obj.height } : {}),
        scaleX: readPositive(obj.scaleX, 1),
        scaleY: readPositive(obj.scaleY, 1),
        angle: typeof obj.angle === 'number' && Number.isFinite(obj.angle) ? obj.angle : 0,
        ...(typeof obj.originX === 'string' && obj.originX ? { originX: obj.originX } : {}),
        ...(typeof obj.originY === 'string' && obj.originY ? { originY: obj.originY } : {}),
        ...(obj.flipX ? { flipX: true } : {}),
        ...(obj.flipY ? { flipY: true } : {}),
        ...(typeof obj.cropX === 'number' && obj.cropX !== 0 ? { cropX: obj.cropX } : {}),
        ...(typeof obj.cropY === 'number' && obj.cropY !== 0 ? { cropY: obj.cropY } : {}),
        ...(typeof obj.opacity === 'number' && obj.opacity < 1 ? { opacity: obj.opacity } : {}),
      }
    })

    // 过滤排除背景底图、初始底图、已归档多图源图层和裁剪框
    const vectorObjects = allObjects.filter((obj) => {
      if (obj === bgImage || obj === primary || sourceImageSet.has(obj)) return false
      if (obj?.type === 'cropzone') return false
      return true
    })

    const serializedObjects = vectorObjects.map((obj) => {
      const raw = typeof obj.toObject === 'function' ? obj.toObject(SERIALIZE_PROPERTIES) : obj
      if (raw?.type === 'image' && isEphemeralObjectUrl(raw.src)) {
        const dataUrl = captureImageDataUrl(obj)
        if (!dataUrl) {
          warn('[tui-bridge] 跳过无法持久化的临时图片图层')
          return null
        }
        return {
          ...raw,
          src: dataUrl,
        }
      }
      return raw
    }).filter((obj) => obj != null)

    log(`[tui-bridge] 成功抽取 ${serializedObjects.length} 个矢量标注元素`)

    const result: IVectorLayerData = {
      objects: serializedObjects,
      version: fabricCanvas.version || '4.6.0',
    }
    if (baseImage) {
      result.baseImage = baseImage
    }
    if (imageLayers.length > 0) {
      result.imageLayers = imageLayers
    }
    return result
  } catch (err) {
    error('[tui-bridge] 抽取矢量图层数据失败:', err)
    return null
  }
}

/**
 * 将矢量标注图层恢复注入到 TUI Canvas 中并恢复可编辑交互状态
 */
export async function applyVectorDataToTui(
  editorInstance: any,
  vectorData: IVectorLayerData | null,
): Promise<boolean> {
  if (!editorInstance || !vectorData || !Array.isArray(vectorData.objects)) {
    return false
  }

  const fabricCanvas = getFabricCanvasFromTui(editorInstance)
  if (!fabricCanvas) {
    warn('[tui-bridge] 恢复矢量图层时无法获取 Fabric Canvas')
    return false
  }

  try {
    // 1. 清空历史矢量对象，但保留背景和当前底图图层（底图变换要套回这块图）
    const existingObjects = fabricCanvas.getObjects ? fabricCanvas.getObjects().slice() : []
    const isMultiLayerRestore = Array.isArray(vectorData.imageLayers) && vectorData.imageLayers.length > 0
    const primary = isMultiLayerRestore ? null : resolvePrimaryImageObject(editorInstance, fabricCanvas, existingObjects)
    for (const obj of existingObjects) {
      if (
        obj === fabricCanvas.backgroundImage
        || obj === primary
        || obj?.isBaseLayer
        || obj?.sourceAssetPath
        || obj?.type === 'cropzone'
      ) {
        continue
      }
      fabricCanvas.remove(obj)
    }

    const {
      rest,
      baseState,
      skippedEphemeral,
    } = splitRestorableObjects(vectorData)
    if (skippedEphemeral > 0) {
      warn(`[tui-bridge] 跳过 ${skippedEphemeral} 个已失效的临时图片地址`)
    }
    if (baseState && !isMultiLayerRestore) {
      applyBaseImageState(editorInstance, fabricCanvas, primary, baseState)
      log('[tui-bridge] 已按持久化变换还原底图')
    } else if (baseState?.artboard && baseState.artboard.width > 0 && baseState.artboard.height > 0) {
      const graphics = editorInstance?._graphics
      if (typeof graphics?.setArtboardDimension === 'function') {
        graphics.setArtboardDimension({
          width: Math.round(baseState.artboard.width),
          height: Math.round(baseState.artboard.height),
        })
        if (typeof graphics.adjustCanvasDimension === 'function') {
          graphics.adjustCanvasDimension()
        }
      }
    }

    if (rest.length === 0) {
      fabricCanvas.renderAll()
      return true
    }

    // 2. 获取 fabric 全局对象或通过 editor 实例获取
    const fabricLib =
      (window as any).fabric
      || editorInstance._graphics?.fabric
      || (editorInstance.constructor as any)?.fabric

    if (!fabricLib || !fabricLib.util || typeof fabricLib.util.enlivenObjects !== 'function') {
      warn('[tui-bridge] 未找到 fabric.util.enlivenObjects 方法')
      return false
    }

    // 动态注册缺失的扩展类与 fromObject 工厂函数（保证对 icon、arrowLine、arrow 等完整兼容）
    if (!fabricLib.Icon && fabricLib.Path) {
      const IconKlass = fabricLib.util.createClass(fabricLib.Path, {
        type: 'icon',
      })
      IconKlass.fromObject = function (object: any, callback: (obj: any, isError: boolean) => void) {
        return fabricLib.Path.fromObject(object, (pathObj: any, isError: boolean) => {
          if (pathObj) {
            pathObj.set({ type: 'icon' })
          }
          if (typeof callback === 'function') {
            callback(pathObj, isError)
          }
        })
      }
      fabricLib.Icon = IconKlass
    } else if (fabricLib.Icon && !fabricLib.Icon.fromObject && fabricLib.Path?.fromObject) {
      fabricLib.Icon.fromObject = function (object: any, callback: (obj: any, isError: boolean) => void) {
        return fabricLib.Path.fromObject(object, (pathObj: any, isError: boolean) => {
          if (pathObj) {
            pathObj.set({ type: 'icon' })
          }
          if (typeof callback === 'function') {
            callback(pathObj, isError)
          }
        })
      }
    }

    if (!fabricLib.ArrowLine && fabricLib.Line) {
      fabricLib.ArrowLine = fabricLib.Line
    }
    if (fabricLib.ArrowLine && !fabricLib.ArrowLine.fromObject && fabricLib.Line?.fromObject) {
      fabricLib.ArrowLine.fromObject = fabricLib.Line.fromObject
    }
    if (!fabricLib.Arrow && fabricLib.Line) {
      fabricLib.Arrow = fabricLib.ArrowLine || fabricLib.Line
    }

    // 预处理待反序列化的对象列表，确保所有对象的 type 在 fabric 命名空间中均有合法的构造工厂
    const safeObjects = rest.map((rawObj) => {
      const obj = { ...rawObj }
      if (obj.type === 'icon' && !fabricLib.Icon) {
        obj.type = 'path'
      }
      return obj
    })

    // 3. 批量实例化并注入画布。
    // enlivenObjects 的回调是异步执行的：回调内抛错既不会走外层 catch 也不会
    // reject 本 Promise（会永久悬挂调用方），因此整体包一层 try/catch 兜底 resolve(false)
    return await new Promise<boolean>((resolve) => {
      const applyEnlivened = (enlivenedObjects: any[]) => {
        const annotationMap = new Map<string, any[]>()

        enlivenedObjects.forEach((obj) => {
          // 确保恢复关键交互与样式属性
          obj.set({
            selectable: true,
            evented: true,
            hasControls: true,
            hasBorders: true,
            transparentCorners: false,
            cornerSize: 8,
            borderColor: '#007aff',
            cornerColor: '#007aff',
            hoverCursor: 'move',
            lockMovementX: false,
            lockMovementY: false,
            lockRotation: false,
            lockScalingX: false,
            lockScalingY: false,
          })

          if (obj.type === 'i-text' || obj.type === 'text') {
            obj.set({
              editable: true,
            })
          }

          fabricCanvas.add(obj)

          // 关键：必须调用 setCoords 计算 Fabric 点击测试与控制器包围盒
          if (typeof obj.setCoords === 'function') {
            obj.setCoords()
          }

          // 注册到 TUI 的内部 graphics 管理器中
          if (editorInstance._graphics && typeof editorInstance._graphics._addFabricObject === 'function') {
            editorInstance._graphics._addFabricObject(obj)
          }

          // 收集具备 annotationId 的对象以便配对联动
          if (obj.annotationId) {
            if (!annotationMap.has(obj.annotationId)) {
              annotationMap.set(obj.annotationId, [])
            }
            annotationMap.get(obj.annotationId)!.push(obj)
          }
        })

        // 恢复 Annotation 序号与形状的双向关联
        annotationMap.forEach((pair) => {
          if (pair.length === 2) {
            pair[0].relatedObj = pair[1]
            pair[1].relatedObj = pair[0]
          }
        })

        // 确保所有对象的碰撞包围盒均已重新校准
        enlivenedObjects.forEach((obj) => {
          if (typeof obj.setCoords === 'function') {
            obj.setCoords()
          }
        })

        // 确保停止任何阻碍选取的绘制模式，使 Canvas 进入自由选中与交互状态
        if (typeof editorInstance.stopDrawingMode === 'function') {
          editorInstance.stopDrawingMode()
        }

        fabricCanvas.selection = true
        fabricCanvas.skipTargetFind = false

        if (typeof fabricCanvas.discardActiveObject === 'function') {
          fabricCanvas.discardActiveObject()
        }
        fabricCanvas.renderAll()
        log(`[tui-bridge] 成功还原 ${enlivenedObjects.length} 个矢量对象并重绘画布`)
      }

      fabricLib.util.enlivenObjects(
        safeObjects,
        (enlivenedObjects: any[]) => {
          try {
            if (!Array.isArray(enlivenedObjects)) {
              throw new TypeError(t('errors.enlivenObjectsInvalid'))
            }
            applyEnlivened(enlivenedObjects)
            resolve(true)
          } catch (cbErr) {
            error('[tui-bridge] 还原矢量图层回调执行失败:', cbErr)
            resolve(false)
          }
        },
        null,
      )
    })
  } catch (err) {
    error('[tui-bridge] 还原矢量图层数据失败:', err)
    return false
  }
}
