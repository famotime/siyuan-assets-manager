import {
  log,
  warn,
} from './logger'
import {
  extractVectorDataFromTui,
  getFabricCanvasFromTui,
} from './tui-image-editor-bridge'

export type AnnotationShape = 'circle' | 'rect' | 'triangle'

export function calculateDialogSize(
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): { width: number, height: number } {
  const targetW = imageWidth + 60
  const targetH = imageHeight + 250

  return {
    width: Math.max(700, Math.min(targetW, viewportWidth * 0.9)),
    height: Math.max(500, Math.min(targetH, viewportHeight * 0.9)),
  }
}

export function calculateAnnotationShapeSize(shape: AnnotationShape, fontSize: number): number {
  const baseSize = shape === 'triangle' ? 36 : 32
  return baseSize * (fontSize / 20)
}

export function calculateAnnotationTextTop(
  shape: AnnotationShape,
  y: number,
  shapeSize: number,
  fontSize: number,
): number {
  const shapeAdjustedY = shape === 'triangle'
    ? y + shapeSize / 6
    : y

  return shapeAdjustedY + fontSize * 0.08
}

export interface ImageSize {
  width: number
  height: number
}

interface LoadImageOptions {
  /** 缩略图场景需要跨域匿名读取 */
  crossOrigin?: boolean
  /** 超时告警文案（不传则静默降级） */
  timeoutWarn?: string
}

/**
 * 加载图片并带超时保底：onload 解析 img 元素，onerror / 超时解析 null。
 * 收敛 adjustDataUrlResolution / trimAndScaleDataUrl / captureAssetThumbnail 三段
 * "resolved 旗标 + setTimeout 保底 + img.onload/onerror" 的重复 Promise 骨架；
 * 超时时长按调用方语义参数化（2000 / 3000 / 1500ms）。
 */
function loadImageWithTimeout(
  src: string,
  timeoutMs: number,
  options?: LoadImageOptions,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    let resolved = false
    const finish = (img: HTMLImageElement | null) => {
      if (!resolved) {
        resolved = true
        resolve(img)
      }
    }

    const timer = setTimeout(() => {
      if (options?.timeoutWarn) {
        warn(options.timeoutWarn)
      }
      finish(null)
    }, timeoutMs)

    const img = new Image()
    if (options?.crossOrigin) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => {
      clearTimeout(timer)
      finish(img)
    }
    img.onerror = () => {
      clearTimeout(timer)
      finish(null)
    }
    img.src = src
  })
}

/**
 * 提取 data URL 的 mime 类型（无匹配时默认 image/png）。
 */
export function extractDataUrlMime(dataUrl: string): string {
  const mimeMatch = dataUrl.match(/^data:(image\/[a-zA-Z+-]+);/)
  return mimeMatch ? mimeMatch[1] : 'image/png'
}

export function calculateTargetResolution(
  exportSize: ImageSize,
  originalSize: ImageSize,
  currentImageSize?: ImageSize | null,
): ImageSize {
  const {
    width: exportWidth,
    height: exportHeight,
  } = exportSize
  const {
    width: originalWidth,
    height: originalHeight,
  } = originalSize

  if (originalWidth <= 0 || originalHeight <= 0 || exportWidth <= 0 || exportHeight <= 0) {
    return {
      width: exportWidth,
      height: exportHeight,
    }
  }

  // 1. 如果导出尺寸与原始尺寸完全一致
  if (exportWidth === originalWidth && exportHeight === originalHeight) {
    return {
      width: originalWidth,
      height: originalHeight,
    }
  }

  // 2. 如果存在 currentImageSize，优先判断是否发生了 Crop 裁剪
  if (currentImageSize && currentImageSize.width > 0 && currentImageSize.height > 0) {
    const isFullImage =
      Math.abs(exportWidth - currentImageSize.width) < 2
      && Math.abs(exportHeight - currentImageSize.height) < 2

    if (isFullImage) {
      // 未被裁剪（或全图裁剪）：不管在编辑器里被 Resize 放大还是缩小，始终还原为原始分辨率
      return {
        width: originalWidth,
        height: originalHeight,
      }
    }

    // 已被裁剪：根据当前主图的缩放比例推算原始物理刻度的分辨率
    const scale = currentImageSize.width / originalWidth
    if (scale > 0) {
      const targetWidth = Math.max(1, Math.round(exportWidth / scale))
      const targetHeight = Math.max(1, Math.round(exportHeight / scale))
      return {
        width: targetWidth,
        height: targetHeight,
      }
    }
  }

  // 3. 保底判断（无 currentImageSize 时）：检查宽高比是否一致
  const exportAspect = exportWidth / exportHeight
  const originalAspect = originalWidth / originalHeight
  const isSameAspectRatio = Math.abs(exportAspect - originalAspect) < 0.01

  if (isSameAspectRatio) {
    return {
      width: originalWidth,
      height: originalHeight,
    }
  }

  // 4. 保底情况
  return {
    width: exportWidth,
    height: exportHeight,
  }
}

export async function adjustDataUrlResolution(
  dataUrl: string,
  originalSize: ImageSize,
  currentImageSize?: ImageSize | null,
): Promise<string> {
  if (!dataUrl || !originalSize || originalSize.width <= 0 || originalSize.height <= 0) {
    return dataUrl
  }

  // 2 秒保底超时，防止 HTMLImageElement onload 卡住阻断保存
  const img = await loadImageWithTimeout(dataUrl, 2000, {
    timeoutWarn: 'adjustDataUrlResolution timed out, fallback to raw dataUrl',
  })
  if (!img) {
    return dataUrl
  }

  try {
    const exportSize = {
      width: img.width,
      height: img.height,
    }
    const targetSize = calculateTargetResolution(exportSize, originalSize, currentImageSize)

    if (targetSize.width === exportSize.width && targetSize.height === exportSize.height) {
      return dataUrl
    }

    const canvas = document.createElement('canvas')
    canvas.width = targetSize.width
    canvas.height = targetSize.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return dataUrl
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, targetSize.width, targetSize.height)

    const resDataUrl = canvas.toDataURL(extractDataUrlMime(dataUrl), 0.92)
    return resDataUrl
  } catch (e) {
    return dataUrl
  }
}

export interface CanvasExportBounds {
  left: number
  top: number
  width: number
  height: number
  multiplier: number
}

export interface BoundingBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 取对象在画布上的轴对齐可视范围。
 * 图层模式的底图原点在中心，旋转后 left/top 不再是左上角，必须用 getBoundingRect。
 * 没有 getBoundingRect 的桩对象仍按未旋转的 left/top + width*scale 计算。
 */
export function getFabricObjectExportRect(obj: any): BoundingBox {
  if (obj && typeof obj.getBoundingRect === 'function') {
    try {
      const rect = obj.getBoundingRect(true, true)
      if (rect && rect.width > 0 && rect.height > 0) {
        return {
          left: rect.left || 0,
          top: rect.top || 0,
          width: rect.width,
          height: rect.height,
        }
      }
    } catch {
      // 个别桩对象的 getBoundingRect 会抛错，回退到未旋转矩形
    }
  }

  const scaleX = obj?.scaleX || 1
  const scaleY = obj?.scaleY || 1
  return {
    left: obj?.left || 0,
    top: obj?.top || 0,
    width: (obj?.width || 0) * scaleX,
    height: (obj?.height || 0) * scaleY,
  }
}

/**
 * 导出倍率按底图未旋转的显示宽度计算。
 * 旋转后再贴合时，轴对齐包围盒的宽高会互换，不能拿它和原图宽度比。
 */
export function resolveExportSourceScale(
  bgImage: any,
  bgRect: BoundingBox,
  originalSize: ImageSize,
): number {
  const unrotatedWidth = (bgImage?.width || 0) * (bgImage?.scaleX || 1)
  if (unrotatedWidth > 0 && originalSize.width > 0) {
    return unrotatedWidth / originalSize.width
  }
  if (originalSize.width > 0 && bgRect.width > 0) {
    return bgRect.width / originalSize.width
  }
  return 1
}

/**
 * 根据背景图矩形、标注对象矩形列表及原图物理尺寸，计算精准 100% 原始比例导出的包围盒与倍率。
 * sourceScale 是底图未旋转显示宽度 / 原图像素宽度；旋转后的可视包围盒要单独传入 bgRect。
 */
export function calculateCanvasExportBounds(
  bgRect: BoundingBox,
  objectBounds: BoundingBox[],
  originalSize: ImageSize,
  sourceScale?: number,
): CanvasExportBounds {
  let minLeft = bgRect.left
  let minTop = bgRect.top
  let maxRight = bgRect.left + bgRect.width
  let maxBottom = bgRect.top + bgRect.height

  for (const obj of objectBounds) {
    if (obj.width <= 0 || obj.height <= 0) continue
    minLeft = Math.min(minLeft, obj.left)
    minTop = Math.min(minTop, obj.top)
    maxRight = Math.max(maxRight, obj.left + obj.width)
    maxBottom = Math.max(maxBottom, obj.top + obj.height)
  }

  const exportLeft = minLeft
  const exportTop = minTop
  const exportWidth = maxRight - minLeft
  const exportHeight = maxBottom - minTop

  const scale = sourceScale && sourceScale > 0
    ? sourceScale
    : (originalSize.width > 0 ? bgRect.width / originalSize.width : 1)
  const multiplier = scale > 0 ? 1 / scale : 1

  return {
    left: exportLeft,
    top: exportTop,
    width: exportWidth,
    height: exportHeight,
    multiplier,
  }
}

/**
 * 判断编辑器当前是否处于多图图层模式（存在带 sourceAssetPath 的图片图层或 >=2 张独立图片图层）
 */
export function isMultiLayerEditorCanvas(editorInstance: any): boolean {
  const fabricCanvas = getFabricCanvasFromTui(editorInstance)
  if (!fabricCanvas || typeof fabricCanvas.getObjects !== 'function') {
    return false
  }
  const objects = fabricCanvas.getObjects()
  if (!Array.isArray(objects)) return false

  let imageCount = 0
  for (const obj of objects) {
    if (!obj || obj === fabricCanvas.backgroundImage) continue
    if (obj.type === 'image') {
      if (typeof obj.sourceAssetPath === 'string' && obj.sourceAssetPath.length > 0) {
        return true
      }
      imageCount++
      if (imageCount >= 2) {
        return true
      }
    }
  }
  return false
}

/**
 * 解析当前单图模式下的真实目标导出尺寸：
 * 若用户通过 Resize 工具将底图与画板同步缩放至新尺寸，则以新画板尺寸为准，避免被还原回 originalSize。
 */
export function resolveExportTargetSize(
  editorInstance: any,
  originalSize: ImageSize,
): ImageSize {
  const graphics = editorInstance?._graphics
  const fabricCanvas = graphics?.getCanvas ? graphics.getCanvas() : null
  const artboard = graphics?.getArtboard?.()
  if (!fabricCanvas || !artboard || !(artboard.width > 0) || !(artboard.height > 0)) {
    return originalSize
  }

  const canvasObjects = fabricCanvas.getObjects ? fabricCanvas.getObjects() : []
  const bgImage =
    fabricCanvas.backgroundImage
    || canvasObjects.find((obj: any) => obj?.isBaseLayer && obj?.type === 'image')
    || canvasObjects.find((obj: any) => obj?.type === 'image')
    || null

  if (!bgImage) return originalSize

  const unrotatedW = (bgImage.width || 0) * (bgImage.scaleX || 1)
  const unrotatedH = (bgImage.height || 0) * (bgImage.scaleY || 1)
  const isResizedToArtboard =
    (Math.abs((bgImage.scaleX || 1) - 1) > 0.001 || Math.abs((bgImage.scaleY || 1) - 1) > 0.001)
    && Math.abs(unrotatedW - artboard.width) <= 2
    && Math.abs(unrotatedH - artboard.height) <= 2

  if (isResizedToArtboard) {
    return {
      width: Math.round(artboard.width),
      height: Math.round(artboard.height),
    }
  }

  return originalSize
}

function resolveCompressedDataUrlIfIntact(
  bgImage: any,
  annotationCount: number,
  isArtboardCropped: boolean,
): { directDataUrl?: string, format?: 'jpeg' | 'webp' } {
  const src: string =
    (typeof bgImage?.getSrc === 'function' ? bgImage.getSrc() : '')
    || bgImage?._element?.src
    || bgImage?.src
    || ''
  if (!src.startsWith('data:image/')) {
    return {}
  }

  const mime = extractDataUrlMime(src)
  if (annotationCount === 0 && !isArtboardCropped && !(bgImage?.angle)) {
    return { directDataUrl: src }
  }
  if (mime === 'image/jpeg') {
    return { format: 'jpeg' }
  }
  if (mime === 'image/webp') {
    return { format: 'webp' }
  }
  return {}
}

/**
 * 直接从 TUI Image Editor / Fabric Canvas 按 100% 原始比例且无空白背景导出 DataURL
 */
export function exportEditorCanvasDataUrl(
  editorInstance: any,
  originalSize: ImageSize,
): string | null {
  if (!editorInstance) return null

  try {
    if (isMultiLayerEditorCanvas(editorInstance)) {
      if (typeof editorInstance.toDataURL === 'function') {
        const multiLayerUrl = editorInstance.toDataURL({
          format: 'png',
          quality: 1,
        })
        if (multiLayerUrl) {
          return multiLayerUrl
        }
      }

      const graphics = editorInstance._graphics
      const fabricCanvas = graphics?.getCanvas ? graphics.getCanvas() : null
      if (fabricCanvas && typeof fabricCanvas.toDataURL === 'function') {
        const artboard = graphics?.getArtboard?.()
        const width = artboard?.width > 0 ? artboard.width : (fabricCanvas.getWidth ? fabricCanvas.getWidth() : 0)
        const height = artboard?.height > 0 ? artboard.height : (fabricCanvas.getHeight ? fabricCanvas.getHeight() : 0)
        return fabricCanvas.toDataURL({
          left: 0,
          top: 0,
          width,
          height,
          multiplier: 1,
          format: 'png',
          quality: 1,
        })
      }
    }

    const graphics = editorInstance._graphics
    const fabricCanvas = graphics?.getCanvas ? graphics.getCanvas() : null

    if (fabricCanvas && typeof fabricCanvas.toDataURL === 'function') {
      const canvasObjects = fabricCanvas.getObjects ? fabricCanvas.getObjects() : []
      const bgImage =
        fabricCanvas.backgroundImage
        || canvasObjects.find((obj: any) => obj?.isBaseLayer && obj?.type === 'image')
        || canvasObjects.find((obj: any) => obj?.type === 'image')
        || null

      let bgRect: BoundingBox
      if (bgImage) {
        bgRect = getFabricObjectExportRect(bgImage)
      } else {
        bgRect = {
          left: 0,
          top: 0,
          width: fabricCanvas.getWidth ? fabricCanvas.getWidth() : 0,
          height: fabricCanvas.getHeight ? fabricCanvas.getHeight() : 0,
        }
      }

      const artboard = graphics?.getArtboard?.()
      const isArtboardCropped =
        !fabricCanvas.backgroundImage
        && artboard
        && artboard.width > 0
        && artboard.height > 0
        && (
          bgRect.left < -0.5
          || bgRect.top < -0.5
          || bgRect.left + bgRect.width > artboard.width + 0.5
          || bgRect.top + bgRect.height > artboard.height + 0.5
        )

      const effectiveTargetSize = resolveExportTargetSize(editorInstance, originalSize)
      const sourceScale = bgImage
        ? resolveExportSourceScale(bgImage, bgRect, effectiveTargetSize)
        : undefined

      const allObjects = fabricCanvas.getObjects ? fabricCanvas.getObjects() : []
      const annotationObjects = allObjects.filter((obj: any) => obj !== bgImage && obj?.type !== 'cropzone')
      const compressedHint = bgImage
        ? resolveCompressedDataUrlIfIntact(bgImage, annotationObjects.length, Boolean(isArtboardCropped))
        : {}

      if (compressedHint.directDataUrl) {
        return compressedHint.directDataUrl
      }

      const exportFormat = compressedHint.format || 'png'
      const exportQuality = exportFormat === 'png' ? 1 : 0.92

      if (isArtboardCropped) {
        const multiplier = sourceScale && sourceScale > 0 ? 1 / sourceScale : 1
        const exportOptions = {
          left: 0,
          top: 0,
          width: artboard.width,
          height: artboard.height,
          multiplier,
          format: exportFormat,
          quality: exportQuality,
        }
        if (typeof editorInstance.toDataURL === 'function') {
          const croppedUrl = editorInstance.toDataURL(exportOptions)
          if (croppedUrl) {
            return croppedUrl
          }
        }
        return fabricCanvas.toDataURL(exportOptions)
      }

      const objectBounds: BoundingBox[] = annotationObjects.map((obj: any) => {
        if (typeof obj.getBoundingRect === 'function') {
          return obj.getBoundingRect(true, true)
        }
        return {
          left: obj.left || 0,
          top: obj.top || 0,
          width: obj.width || 0,
          height: obj.height || 0,
        }
      })

      const bounds = calculateCanvasExportBounds(bgRect, objectBounds, effectiveTargetSize, sourceScale)

      return fabricCanvas.toDataURL({
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        multiplier: bounds.multiplier,
        format: exportFormat,
        quality: exportQuality,
      })
    }
  } catch (e) {
    warn('exportEditorCanvasDataUrl via Fabric failed, fallback to raw toDataURL', e)
  }

  return null
}

export interface PixelBoundingBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 通过 ImageData 扫描透明像素（Alpha <= alphaThreshold），精准切除多余空白背景
 */
export function getNonTransparentBoundingBox(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  alphaThreshold: number = 10,
): PixelBoundingBox | null {
  const imgData = ctx.getImageData(0, 0, width, height)
  const data = imgData.data

  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3]
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null
  }

  return {
    left: minX,
    top: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  }
}

/**
 * 计算缩略图目标尺寸：长边超出 maxSize 时等比缩放（短边不小于 1px），否则原样。
 */
export function computeThumbnailSize(
  width: number,
  height: number,
  maxSize: number,
): ImageSize {
  if (width > height) {
    if (width > maxSize) {
      height = Math.max(1, Math.round((height * maxSize) / width))
      width = maxSize
    }
  } else {
    if (height > maxSize) {
      width = Math.max(1, Math.round((width * maxSize) / height))
      height = maxSize
    }
  }
  return {
    width,
    height,
  }
}

/**
 * 为指定图片快速生成轻量 WebP 缩略图 DataURL（供删除后在日志列表中悬浮预览）
 * 宽/高自动等比缩放至最大边 maxSize 像素内（默认 160px），体积仅约 1.5~3KB
 * @param srcUrlOrBlob 图片 URL、DataURL 或二进制 Blob
 * @param maxSize 最大边长像素，默认 160
 */
export async function captureAssetThumbnail(
  srcUrlOrBlob: string | Blob,
  maxSize: number = 160,
): Promise<string | undefined> {
  if (!srcUrlOrBlob) return undefined

  let objectUrlToRevoke: string | null = null
  let srcUrl: string

  if (typeof srcUrlOrBlob === 'string') {
    srcUrl = srcUrlOrBlob
  } else {
    try {
      srcUrl = URL.createObjectURL(srcUrlOrBlob)
      objectUrlToRevoke = srcUrl
    } catch {
      return undefined
    }
  }

  const revokeObjectUrl = () => {
    if (objectUrlToRevoke) {
      try {
        URL.revokeObjectURL(objectUrlToRevoke)
      } catch {}
      objectUrlToRevoke = null
    }
  }

  // 1500ms 超时保护，避免大图或损坏资源悬挂
  let img: HTMLImageElement | null = null
  try {
    img = await loadImageWithTimeout(srcUrl, 1500, { crossOrigin: true })
  } finally {
    // 图片 onload 后解码数据已由 Image 元素持有，先于绘制回收 blob URL 不影响 drawImage
    revokeObjectUrl()
  }
  if (!img) return undefined

  try {
    let {
      naturalWidth: width,
      naturalHeight: height,
    } = img
    if (!width || !height) {
      width = img.width || 0
      height = img.height || 0
    }
    if (width <= 0 || height <= 0) {
      return undefined
    }

    const size = computeThumbnailSize(width, height, maxSize)

    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return undefined
    }

    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'medium'
    ctx.drawImage(img, 0, 0, size.width, size.height)

    // 优先使用高压缩比的 webp，降级为 jpeg
    let dataUrl = ''
    try {
      dataUrl = canvas.toDataURL('image/webp', 0.65)
    } catch {
      dataUrl = canvas.toDataURL('image/jpeg', 0.65)
    }
    return dataUrl || undefined
  } catch {
    return undefined
  }
}

/**
 * 计算裁剪后的目标保存物理尺寸：
 * 长宽比与原图一致且宽差 < 10px（未裁剪且未大幅超出）→ 还原 100% 原始物理分辨率；
 * 否则（发生裁剪或标注线条向外延伸）→ 输出内容包围盒的真实物理像素尺寸。
 * 两个阈值（0.02 / 10）是行为核心，独立成纯函数以便直测。
 */
export function computeTrimTargetSize(contentBox: BoundingBox, originalSize: ImageSize): ImageSize {
  const {
    width: origW,
    height: origH,
  } = originalSize
  const contentAspect = contentBox.width / contentBox.height
  const origAspect = origW / origH

  // 检查长宽比是否与原图一致且尺寸接近原图（允许微小误差）
  if (Math.abs(contentAspect - origAspect) < 0.02 && Math.abs(contentBox.width - origW) < 10) {
    return {
      width: origW,
      height: origH,
    }
  }
  return {
    width: contentBox.width,
    height: contentBox.height,
  }
}

/**
 * 像素级裁剪多余透明像素，并按 100% 原始比例还原重采样
 */
export async function trimAndScaleDataUrl(
  dataUrl: string,
  originalSize: ImageSize,
): Promise<string> {
  if (!dataUrl || !originalSize || originalSize.width <= 0 || originalSize.height <= 0) {
    return dataUrl
  }

  // 无透明通道格式（JPEG/WebP）无需透明像素切边，直接保留原编码结果防止被重编码为无损 PNG 膨胀
  const mime = extractDataUrlMime(dataUrl)
  if (mime === 'image/jpeg' || mime === 'image/webp') {
    return dataUrl
  }

  // 3 秒保底超时（像素扫描耗时高于普通重采样）
  const img = await loadImageWithTimeout(dataUrl, 3000, {
    timeoutWarn: 'trimAndScaleDataUrl timed out, fallback to raw dataUrl',
  })
  if (!img) {
    return dataUrl
  }

  try {
    const srcW = img.width
    const srcH = img.height

    const tempCanvas = document.createElement('canvas')
    tempCanvas.width = srcW
    tempCanvas.height = srcH
    const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true })
    if (!tempCtx) {
      return dataUrl
    }

    tempCtx.drawImage(img, 0, 0)
    const contentBox = getNonTransparentBoundingBox(tempCtx, srcW, srcH)

    // 如果全透明或者无法找到有效边界，直接返回原始 dataUrl
    if (!contentBox || contentBox.width <= 0 || contentBox.height <= 0) {
      return dataUrl
    }

    const targetSize = computeTrimTargetSize(contentBox, originalSize)
    const targetW = targetSize.width
    const targetH = targetSize.height

    // 创建最终精细裁剪并重采样放缩的离屏 Canvas
    const outCanvas = document.createElement('canvas')
    outCanvas.width = targetW
    outCanvas.height = targetH
    const outCtx = outCanvas.getContext('2d')
    if (!outCtx) {
      return dataUrl
    }

    outCtx.imageSmoothingEnabled = true
    outCtx.imageSmoothingQuality = 'high'

    // 核心：精准切除外围透明像素，只绘制 contentBox 内容，放缩至 targetW x targetH
    outCtx.drawImage(
      img,
      contentBox.left,
      contentBox.top,
      contentBox.width,
      contentBox.height,
      0,
      0,
      targetW,
      targetH,
    )

    const resDataUrl = outCanvas.toDataURL(extractDataUrlMime(dataUrl), 0.92)
    return resDataUrl
  } catch (e) {
    warn('trimAndScaleDataUrl failed, fallback to raw dataUrl', e)
    return dataUrl
  }
}

export interface ShortcutAction {
  isUndo: boolean
  isRedo: boolean
}

/**
 * 判断键盘事件是否为图片编辑器的撤销/重做快捷键 (Ctrl+Z / Cmd+Z / Ctrl+Y / Cmd+Y / Ctrl+Shift+Z / Cmd+Shift+Z)
 */
export function getEditorShortcutAction(e: {
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  key?: string
}): ShortcutAction | null {
  const isCtrlOrCmd = Boolean(e.ctrlKey || e.metaKey)
  if (!isCtrlOrCmd || !e.key) return null

  const key = e.key.toLowerCase()
  if (key === 'z') {
    if (e.shiftKey) {
      return {
        isUndo: false,
        isRedo: true,
      }
    } else {
      return {
        isUndo: true,
        isRedo: false,
      }
    }
  }

  if (key === 'y') {
    return {
      isUndo: false,
      isRedo: true,
    }
  }

  return null
}

/**
 * 图层模式下底图是普通 image 对象，不再挂在 backgroundImage 上。
 * 重置标注时保留这块底图，避免把正在编辑的原图一起删掉。
 */
function resolvePreservedBaseImage(fabricCanvas: any): any {
  if (!fabricCanvas) return null
  if (fabricCanvas.backgroundImage) return fabricCanvas.backgroundImage
  const objects = fabricCanvas.getObjects ? fabricCanvas.getObjects() : []
  return objects.find((obj: any) => obj?.isBaseLayer)
    || objects.find((obj: any) => obj?.type === 'image')
    || null
}

/**
 * 编辑器底图是否已经可交互。图层模式没有 backgroundImage，底图在对象列表里。
 */
export function isEditorCanvasImageReady(canvas: any): boolean {
  if (!canvas) return false
  const background = canvas.backgroundImage
  if (background && (background.width || 0) > 0) return true
  const objects = typeof canvas.getObjects === 'function' ? canvas.getObjects() : []
  return objects.some((obj: any) => obj?.type === 'image' && obj !== background && (obj.width || 0) > 0)
}

export function resetCanvasObjects(fabricCanvas: any): number {
  if (!fabricCanvas) return 0

  const preservedBase = resolvePreservedBaseImage(fabricCanvas)
  const objs = fabricCanvas.getObjects ? fabricCanvas.getObjects().slice() : []
  let removedCount = 0
  for (const obj of objs) {
    if (obj === preservedBase || obj?.isBaseLayer || obj?.type === 'cropzone') {
      continue
    }
    if (typeof fabricCanvas.remove === 'function') {
      fabricCanvas.remove(obj)
      removedCount++
    }
  }

  if (typeof fabricCanvas.discardActiveObject === 'function') {
    fabricCanvas.discardActiveObject()
  }

  if (typeof fabricCanvas.renderAll === 'function') {
    fabricCanvas.renderAll()
  }

  return removedCount
}

export interface CanvasExportResult {
  dataUrl: string
  vectorData: any
}

/**
 * 执行完整的图片编辑器导出流水线：
 * 1. 停止任何绘制模式
 * 2. 抽取纯矢量标注图层数据
 * 3. 从 Fabric Canvas 按原图物理比例导出 DataURL（若失败则自动回退至 adjustDataUrlResolution）
 * 4. 进行 Alpha 像素级裁剪与 100% 原始比例重采样
 */
export async function prepareCanvasExport(
  editorInstance: any,
  originalSize: ImageSize,
): Promise<CanvasExportResult> {
  if (!editorInstance) {
    throw new Error('editorInstance is null')
  }

  // 1. 如果有未完成的活动编辑对象（如文本输入状态），先强制退出编辑状态固化文本图层
  try {
    const canvas = getFabricCanvasFromTui(editorInstance)
    const activeObj = canvas?.getActiveObject ? canvas.getActiveObject() : null
    if (activeObj && activeObj.isEditing && typeof activeObj.exitEditing === 'function') {
      activeObj.exitEditing()
      canvas.renderAll()
    }
  } catch (e) {
    warn('[prepareCanvasExport] exitEditing failed:', e)
  }

  // 2. 如果处于裁剪模式，且存在有效的裁剪框（用户拉了裁剪框但未点 Apply），自动应用裁剪
  try {
    if (typeof editorInstance.getCropzoneRect === 'function' && typeof editorInstance.crop === 'function') {
      const cropRect = editorInstance.getCropzoneRect()
      if (cropRect && cropRect.width > 0 && cropRect.height > 0) {
        log('[prepareCanvasExport] 检测到未应用的裁剪区域，自动执行 crop:', cropRect)
        await editorInstance.crop(cropRect)
      }
    }
  } catch (cropErr) {
    warn('[prepareCanvasExport] 自动应用裁剪失败:', cropErr)
  }

  if (typeof editorInstance.stopDrawingMode === 'function') {
    editorInstance.stopDrawingMode()
  }

  // 3. 抽取纯矢量标注图层
  const vectorData = extractVectorDataFromTui(editorInstance)
  const isMultiLayer = isMultiLayerEditorCanvas(editorInstance)
  const effectiveTargetSize = isMultiLayer
    ? originalSize
    : resolveExportTargetSize(editorInstance, originalSize)

  // 4. 导出位图（多图模式按当前 artboard 1:1 导出，单图模式按目标分辨率导出）
  let dataUrl = exportEditorCanvasDataUrl(editorInstance, effectiveTargetSize)
  if (!dataUrl) {
    const rawDataUrl = typeof editorInstance.toDataURL === 'function' ? editorInstance.toDataURL() : ''
    if (isMultiLayer) {
      dataUrl = rawDataUrl
    } else {
      let currentImgSize = null
      try {
        currentImgSize = typeof editorInstance.getImageSize === 'function' ? editorInstance.getImageSize() : null
      } catch (e) {}
      dataUrl = await adjustDataUrlResolution(rawDataUrl, effectiveTargetSize, currentImgSize)
    }
  }

  // 5. 单图模式执行 Alpha 像素切边与目标比例重采样；多图拼接模式保留完整画布结果
  if (!isMultiLayer) {
    dataUrl = await trimAndScaleDataUrl(dataUrl, effectiveTargetSize)
  }

  return {
    dataUrl,
    vectorData,
  }
}

