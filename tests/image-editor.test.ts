import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  cleanTuiSvgArtifacts,
  lockHostScroll,
  removeTuiSvgArtifacts,
  resetHostViewport,
  unlockHostScroll,
} from '../src/utils/host-isolation'
import {
  adjustDataUrlResolution,
  calculateAnnotationShapeSize,
  calculateAnnotationTextTop,
  calculateCanvasExportBounds,
  calculateDialogSize,
  calculateTargetResolution,
  captureAssetThumbnail,
  computeThumbnailSize,
  computeTrimTargetSize,
  exportEditorCanvasDataUrl,
  extractDataUrlMime,
  getEditorShortcutAction,
  getNonTransparentBoundingBox,
  isEditorCanvasImageReady,
  prepareCanvasExport,
  resetCanvasObjects,
  trimAndScaleDataUrl,
} from '../src/utils/image-editor'
import { resolveImageEditorConstructor } from '../src/utils/tui-image-editor-bridge'

/**
 * 可控 Image 桩：jsdom 不会为 data: URL 触发 onload，
 * 由用例手动触发 onload/onerror 驱动异步管线走到指定分支。
 */
const stub = {
  instances: [] as Array<{
    crossOrigin: string | boolean
    onload: (() => void) | null
    onerror: (() => void) | null
    src: string
    width: number
    height: number
    naturalWidth: number
    naturalHeight: number
  }>,
}

function stubControllableImage() {
  stub.instances = []
  vi.stubGlobal('Image', class {
    crossOrigin: string | boolean = ''
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    src = ''
    width = 0
    height = 0
    naturalWidth = 0
    naturalHeight = 0
    constructor() {
      stub.instances.push(this as never)
    }
  })
}

/** jsdom 未实现 URL.createObjectURL：临时注入并在用例结束后还原 */
function stubUrlObjectLifecycle(): ReturnType<typeof vi.fn> {
  const revokeSpy = vi.fn()
  ;(URL as any).createObjectURL = vi.fn(() => `blob:mock-${stub.instances.length}`)
  ;(URL as any).revokeObjectURL = revokeSpy
  return revokeSpy
}

afterEach(() => {
  delete (URL as any).createObjectURL
  delete (URL as any).revokeObjectURL
  vi.unstubAllGlobals()
})

describe('image editor helpers', () => {
  it('calculates dialog size within viewport bounds', () => {
    expect(calculateDialogSize(200, 100, 1200, 900)).toEqual({
      width: 700,
      height: 500,
    })
    expect(calculateDialogSize(2000, 1600, 1200, 900)).toEqual({
      width: 1080,
      height: 810,
    })
  })

  it('calculates annotation shape sizes by shape and font size', () => {
    expect(calculateAnnotationShapeSize('circle', 20)).toBe(32)
    expect(calculateAnnotationShapeSize('rect', 30)).toBe(48)
    expect(calculateAnnotationShapeSize('triangle', 20)).toBe(36)
  })

  it('applies triangle text center compensation and font baseline compensation', () => {
    expect(calculateAnnotationTextTop('circle', 100, 32, 20)).toBe(101.6)
    expect(calculateAnnotationTextTop('triangle', 100, 36, 20)).toBe(107.6)
  })

  it('resolves image editor constructor from default interop shapes', () => {
    class ImageEditorMock {}

    expect(resolveImageEditorConstructor(ImageEditorMock)).toBe(ImageEditorMock)
    expect(resolveImageEditorConstructor({ default: ImageEditorMock })).toBe(ImageEditorMock)
    expect(resolveImageEditorConstructor({ default: { default: ImageEditorMock } })).toBe(ImageEditorMock)
  })

  describe('getEditorShortcutAction', () => {
    it('identifies Ctrl+Z or Cmd+Z as Undo', () => {
      expect(getEditorShortcutAction({
        ctrlKey: true,
        key: 'z',
      })).toEqual({
        isUndo: true,
        isRedo: false,
      })
      expect(getEditorShortcutAction({
        metaKey: true,
        key: 'Z',
      })).toEqual({
        isUndo: true,
        isRedo: false,
      })
    })

    it('identifies Ctrl+Shift+Z / Cmd+Shift+Z or Ctrl+Y / Cmd+Y as Redo', () => {
      expect(getEditorShortcutAction({
        ctrlKey: true,
        shiftKey: true,
        key: 'z',
      })).toEqual({
        isUndo: false,
        isRedo: true,
      })
      expect(getEditorShortcutAction({
        metaKey: true,
        key: 'y',
      })).toEqual({
        isUndo: false,
        isRedo: true,
      })
    })

    it('returns null for unrelated keys or non-modifier shortcuts', () => {
      expect(getEditorShortcutAction({ key: 'z' })).toBeNull()
      expect(getEditorShortcutAction({
        ctrlKey: true,
        key: 'a',
      })).toBeNull()
      expect(getEditorShortcutAction({})).toBeNull()
    })
  })

  describe('calculateTargetResolution', () => {
    it('restores original resolution when image is enlarged without cropping', () => {
      const res = calculateTargetResolution(
        {
          width: 3000,
          height: 2000,
        },
        {
          width: 1500,
          height: 1000,
        },
        {
          width: 3000,
          height: 2000,
        },
      )
      expect(res).toEqual({
        width: 1500,
        height: 1000,
      })
    })

    it('restores original resolution when image is shrunk without cropping', () => {
      const res = calculateTargetResolution(
        {
          width: 500,
          height: 500,
        },
        {
          width: 2000,
          height: 2000,
        },
        {
          width: 500,
          height: 500,
        },
      )
      expect(res).toEqual({
        width: 2000,
        height: 2000,
      })
    })

    it('keeps original resolution when exported size matches original size', () => {
      const res = calculateTargetResolution(
        {
          width: 800,
          height: 600,
        },
        {
          width: 800,
          height: 600,
        },
      )
      expect(res).toEqual({
        width: 800,
        height: 600,
      })
    })

    it('calculates physical resolution correctly when cropped while enlarged', () => {
      const res = calculateTargetResolution(
        {
          width: 800,
          height: 600,
        }, // 裁剪区域
        {
          width: 1000,
          height: 1000,
        }, // 原图大小
        {
          width: 2000,
          height: 2000,
        }, // 放大 2 倍后的画布整体图片大小
      )
      expect(res).toEqual({
        width: 400,
        height: 300,
      })
    })

    it('calculates physical resolution correctly when cropped while shrunk', () => {
      const res = calculateTargetResolution(
        {
          width: 200,
          height: 200,
        }, // 裁剪区域
        {
          width: 1000,
          height: 1000,
        }, // 原图大小
        {
          width: 500,
          height: 500,
        }, // 缩小 0.5 倍后的画布整体图片大小
      )
      expect(res).toEqual({
        width: 400,
        height: 400,
      })
    })
  })

  describe('calculateCanvasExportBounds', () => {
    it('returns exact bg rect and correct multiplier when annotations are within image bounds', () => {
      const bgRect = {
        left: 100,
        top: 100,
        width: 500,
        height: 400,
      }
      const objectBounds = [
        {
          left: 150,
          top: 150,
          width: 50,
          height: 50,
        },
        {
          left: 200,
          top: 200,
          width: 100,
          height: 100,
        },
      ]
      const originalSize = {
        width: 1000,
        height: 800,
      }

      const bounds = calculateCanvasExportBounds(bgRect, objectBounds, originalSize)
      expect(bounds).toEqual({
        left: 100,
        top: 100,
        width: 500,
        height: 400,
        multiplier: 2, // 1 / 0.5 = 2
      })
    })

    it('expands export bounds when drawing lines extend outside original image', () => {
      const bgRect = {
        left: 100,
        top: 100,
        width: 500,
        height: 400,
      }
      const objectBounds = [
        {
          left: 50,
          top: 80,
          width: 100,
          height: 100,
        }, // 超出左侧 50，上方 20
      ]
      const originalSize = {
        width: 1000,
        height: 800,
      }

      const bounds = calculateCanvasExportBounds(bgRect, objectBounds, originalSize)
      expect(bounds).toEqual({
        left: 50,
        top: 80,
        width: 550, // (100+500) - 50 = 550
        height: 420, // (100+400) - 80 = 420
        multiplier: 2,
      })
    })

    it('keeps pixel density from the unrotated image when the visual box was rotated', () => {
      const bounds = calculateCanvasExportBounds(
        {
          left: 0,
          top: 0,
          width: 600,
          height: 800,
        },
        [],
        {
          width: 800,
          height: 600,
        },
        1,
      )
      expect(bounds).toEqual({
        left: 0,
        top: 0,
        width: 600,
        height: 800,
        multiplier: 1,
      })
    })
  })

  describe('getNonTransparentBoundingBox', () => {
    it('detects precise bounding box from canvas ImageData', () => {
      const mockCtx = {
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4)
          // 设置 (10, 10) 到 (19, 19) 为非透明像素
          for (let y = 10; y <= 19; y++) {
            for (let x = 10; x <= 19; x++) {
              const idx = (y * w + x) * 4
              data[idx + 3] = 255
            }
          }
          return { data }
        },
      } as any

      const box = getNonTransparentBoundingBox(mockCtx, 100, 100)
      expect(box).toEqual({
        left: 10,
        top: 10,
        width: 10,
        height: 10,
      })
    })
  })

  describe('exportEditorCanvasDataUrl', () => {
    it('filters out unapplied cropzone objects when exporting canvas', () => {
      const bgImage = {
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        scaleX: 1,
        scaleY: 1,
      }
      const cropzoneObj = {
        type: 'cropzone',
        left: 50,
        top: 50,
        width: 200,
        height: 200,
        getBoundingRect: () => ({
          left: 50,
          top: 50,
          width: 200,
          height: 200,
        }),
      }
      let passedOptions: any = null

      const mockEditorInstance = {
        _graphics: {
          getCanvas: () => ({
            backgroundImage: bgImage,
            getObjects: () => [bgImage, cropzoneObj],
            toDataURL: (opts: any) => {
              passedOptions = opts
              return 'data:image/png;base64,mock'
            },
          }),
        },
      }

      const res = exportEditorCanvasDataUrl(mockEditorInstance, {
        width: 800,
        height: 600,
      })
      expect(res).toBe('data:image/png;base64,mock')
      expect(passedOptions).toEqual({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        multiplier: 1,
        format: 'png',
        quality: 1,
      })
    })

    it('exports the fitted bounding box of a center-origin rotated image', () => {
      const baseImage = {
        type: 'image',
        isBaseLayer: true,
        left: 300,
        top: 400,
        width: 800,
        height: 600,
        scaleX: 1,
        scaleY: 1,
        angle: 90,
        originX: 'center',
        originY: 'center',
        getBoundingRect: () => ({
          left: 0,
          top: 0,
          width: 600,
          height: 800,
        }),
      }
      let passedOptions: any = null
      const mockEditorInstance = {
        _graphics: {
          getCanvas: () => ({
            backgroundImage: null,
            getObjects: () => [baseImage],
            toDataURL: (opts: any) => {
              passedOptions = opts
              return 'data:image/png;base64,rotated'
            },
          }),
        },
      }

      const res = exportEditorCanvasDataUrl(mockEditorInstance, {
        width: 800,
        height: 600,
      })
      expect(res).toBe('data:image/png;base64,rotated')
      expect(passedOptions).toEqual({
        left: 0,
        top: 0,
        width: 600,
        height: 800,
        multiplier: 1,
        format: 'png',
        quality: 1,
      })
    })
  })

  describe('resetCanvasObjects', () => {
    it('removes all vector objects while keeping background image and cropzone', () => {
      const bgImage = { type: 'image' }
      const cropzone = { type: 'cropzone' }
      const rectObj = { type: 'rect' }
      const textObj = { type: 'i-text' }

      let activeDiscarded = false
      let rendered = false
      const objects = [bgImage, cropzone, rectObj, textObj]
      const removed: any[] = []

      const mockCanvas = {
        backgroundImage: bgImage,
        getObjects: () => objects.slice(),
        remove: (obj: any) => {
          removed.push(obj)
          const idx = objects.indexOf(obj)
          if (idx !== -1) objects.splice(idx, 1)
        },
        discardActiveObject: () => {
          activeDiscarded = true
        },
        renderAll: () => {
          rendered = true
        },
      }

      const count = resetCanvasObjects(mockCanvas)
      expect(count).toBe(2)
      expect(removed).toEqual([rectObj, textObj])
      expect(objects).toEqual([bgImage, cropzone])
      expect(activeDiscarded).toBe(true)
      expect(rendered).toBe(true)
    })

    it('keeps the layer-mode base image while removing stickers and annotations', () => {
      const base = {
        type: 'image',
        isBaseLayer: true,
      }
      const sticker = { type: 'image' }
      const rect = { type: 'rect' }
      const objects = [base, sticker, rect]
      const removed: any[] = []
      const canvas = {
        backgroundImage: null,
        getObjects: () => objects.slice(),
        remove: (obj: any) => {
          removed.push(obj)
          const idx = objects.indexOf(obj)
          if (idx !== -1) objects.splice(idx, 1)
        },
        discardActiveObject: () => {},
        renderAll: () => {},
      }

      expect(resetCanvasObjects(canvas)).toBe(2)
      expect(removed).toEqual([sticker, rect])
      expect(objects).toEqual([base])
    })
  })

  describe('isEditorCanvasImageReady', () => {
    it('accepts either a background image or a layer-mode base image', () => {
      expect(isEditorCanvasImageReady(null)).toBe(false)
      expect(isEditorCanvasImageReady({
        backgroundImage: { width: 10 },
      })).toBe(true)
      expect(isEditorCanvasImageReady({
        backgroundImage: null,
        getObjects: () => [{
          type: 'image',
          width: 20,
        }],
      })).toBe(true)
      expect(isEditorCanvasImageReady({
        backgroundImage: null,
        getObjects: () => [{
          type: 'rect',
          width: 20,
        }],
      })).toBe(false)
    })
  })

  describe('resetHostViewport', () => {
    it('resets document.body and document.documentElement scrollTop and scrollLeft', () => {
      document.body.scrollTop = 180
      document.body.scrollLeft = 50
      document.documentElement.scrollTop = 120
      document.documentElement.scrollLeft = 30
      let scrolledTo: [number, number] | null = null
      const originalScrollTo = window.scrollTo
      window.scrollTo = (x: number, y: number) => {
        scrolledTo = [x, y]
      }

      try {
        resetHostViewport()
        expect(document.body.scrollTop).toBe(0)
        expect(document.body.scrollLeft).toBe(0)
        expect(document.documentElement.scrollTop).toBe(0)
        expect(document.documentElement.scrollLeft).toBe(0)
        expect(scrolledTo).toEqual([0, 0])
      } finally {
        window.scrollTo = originalScrollTo
      }
    })

    it('handles environments safely when scroll properties are zero', () => {
      document.body.scrollTop = 0
      document.documentElement.scrollTop = 0
      expect(() => resetHostViewport()).not.toThrow()
    })
  })

  describe('lockHostScroll and unlockHostScroll', () => {
    it('locks body and html overflow to hidden and restores original overflow upon unlock', () => {
      document.body.style.overflow = 'auto'
      document.documentElement.style.overflow = 'visible'

      lockHostScroll()
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.documentElement.style.overflow).toBe('hidden')

      unlockHostScroll()
      expect(document.body.style.overflow).toBe('auto')
      expect(document.documentElement.style.overflow).toBe('visible')
    })

    it('supports nested lock and unlock calls safely', () => {
      document.body.style.overflow = 'scroll'

      lockHostScroll()
      lockHostScroll()
      expect(document.body.style.overflow).toBe('hidden')

      unlockHostScroll()
      // 仍然有一次 lock 未释放
      expect(document.body.style.overflow).toBe('hidden')

      unlockHostScroll()
      // 全部释放，恢复原样
      expect(document.body.style.overflow).toBe('scroll')
    })
  })

  describe('cleanTuiSvgArtifacts and removeTuiSvgArtifacts', () => {
    it('isolates injected TUI SVG to out-of-flow zero dimensions', () => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('display', 'none')
      const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs')
      defs.id = 'tui-image-editor-svg-default-icons'
      svg.appendChild(defs)
      document.body.appendChild(svg)

      try {
        cleanTuiSvgArtifacts()
        expect(svg.style.position).toBe('absolute')
        expect(svg.style.width).toBe('0px')
        expect(svg.style.height).toBe('0px')
      } finally {
        removeTuiSvgArtifacts()
        expect(document.getElementById('tui-image-editor-svg-default-icons')).toBeNull()
      }
    })
  })

  describe('captureAssetThumbnail', () => {
    it('returns undefined for empty input gracefully', async () => {
      const res = await captureAssetThumbnail('')
      expect(res).toBeUndefined()
    })

    it('returns undefined when image load fails gracefully without throwing', async () => {
      const res = await captureAssetThumbnail('http://invalid-url-that-does-not-exist.local/img.png')
      expect(res).toBeUndefined()
    })

    it('revokes the object URL when the blob image has zero dimensions', async () => {
      stubControllableImage()
      const revokeSpy = stubUrlObjectLifecycle()
      const blob = new Blob(['fake'], { type: 'image/png' })

      const pending = captureAssetThumbnail(blob, 160)
      const img = stub.instances[stub.instances.length - 1]
      img.onload?.()

      expect(await pending).toBeUndefined()
      expect(revokeSpy).toHaveBeenCalledTimes(1)
    })

    it('revokes the object URL when loading times out', async () => {
      stubControllableImage()
      const revokeSpy = stubUrlObjectLifecycle()
      vi.useFakeTimers()
      try {
        const blob = new Blob(['fake'], { type: 'image/png' })
        const pending = captureAssetThumbnail(blob, 160)
        await vi.advanceTimersByTimeAsync(1500)

        expect(await pending).toBeUndefined()
        expect(revokeSpy).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('returns undefined (instead of a dataUrl) when canvas context is unavailable', async () => {
      stubControllableImage()
      stubUrlObjectLifecycle()
      // jsdom 无 2D 栅格实现：getContext('2d') 返回 null，走降级路径

      const pending = captureAssetThumbnail('/assets/pic.png', 160)
      const img = stub.instances[stub.instances.length - 1]
      img.naturalWidth = 320
      img.naturalHeight = 240
      img.onload?.()

      expect(await pending).toBeUndefined()
    })
  })

  describe('async dataUrl pipeline fallback chains', () => {
    it('adjustDataUrlResolution returns input for empty/invalid args', async () => {
      expect(await adjustDataUrlResolution('', {
        width: 100,
        height: 80,
      })).toBe('')
      expect(await adjustDataUrlResolution('data:image/png;base64,AAA', null as any)).toBe('data:image/png;base64,AAA')
      expect(await adjustDataUrlResolution('data:image/png;base64,AAA', {
        width: 0,
        height: 80,
      })).toBe('data:image/png;base64,AAA')
    })

    it('adjustDataUrlResolution falls back to the raw dataUrl on load timeout', async () => {
      stubControllableImage()
      vi.useFakeTimers()
      try {
        const pending = adjustDataUrlResolution('data:image/png;base64,AAA', {
          width: 100,
          height: 80,
        })
        await vi.advanceTimersByTimeAsync(2000)
        expect(await pending).toBe('data:image/png;base64,AAA')
      } finally {
        vi.useRealTimers()
      }
    })

    it('adjustDataUrlResolution falls back to the raw dataUrl on image error', async () => {
      stubControllableImage()
      const pending = adjustDataUrlResolution('data:image/png;base64,AAA', {
        width: 100,
        height: 80,
      })
      const img = stub.instances[stub.instances.length - 1]
      img.onerror?.()
      expect(await pending).toBe('data:image/png;base64,AAA')
    })

    it('adjustDataUrlResolution keeps the dataUrl when no rescale is needed', async () => {
      stubControllableImage()
      const pending = adjustDataUrlResolution('data:image/png;base64,AAA', {
        width: 100,
        height: 80,
      })
      const img = stub.instances[stub.instances.length - 1]
      img.width = 100
      img.height = 80
      img.onload?.()
      expect(await pending).toBe('data:image/png;base64,AAA')
    })

    it('adjustDataUrlResolution falls back to the raw dataUrl when canvas context is unavailable', async () => {
      stubControllableImage()
      // jsdom 无 2D 栅格实现：需要缩放但 getContext 返回 null → 降级返回原样
      const pending = adjustDataUrlResolution('data:image/png;base64,AAA', {
        width: 100,
        height: 80,
      })
      const img = stub.instances[stub.instances.length - 1]
      img.width = 200
      img.height = 160
      img.onload?.()
      expect(await pending).toBe('data:image/png;base64,AAA')
    })

    it('trimAndScaleDataUrl returns input for empty/invalid args', async () => {
      expect(await trimAndScaleDataUrl('', {
        width: 100,
        height: 80,
      })).toBe('')
      expect(await trimAndScaleDataUrl('data:image/png;base64,AAA', {
        width: 0,
        height: 0,
      })).toBe('data:image/png;base64,AAA')
    })

    it('trimAndScaleDataUrl falls back to the raw dataUrl on load timeout', async () => {
      stubControllableImage()
      vi.useFakeTimers()
      try {
        const pending = trimAndScaleDataUrl('data:image/png;base64,AAA', {
          width: 100,
          height: 80,
        })
        await vi.advanceTimersByTimeAsync(3000)
        expect(await pending).toBe('data:image/png;base64,AAA')
      } finally {
        vi.useRealTimers()
      }
    })

    it('trimAndScaleDataUrl falls back to the raw dataUrl on image error', async () => {
      stubControllableImage()
      const pending = trimAndScaleDataUrl('data:image/png;base64,AAA', {
        width: 100,
        height: 80,
      })
      const img = stub.instances[stub.instances.length - 1]
      img.onerror?.()
      expect(await pending).toBe('data:image/png;base64,AAA')
    })

    it('trimAndScaleDataUrl falls back to the raw dataUrl when canvas context is unavailable', async () => {
      stubControllableImage()
      const pending = trimAndScaleDataUrl('data:image/png;base64,AAA', {
        width: 100,
        height: 80,
      })
      const img = stub.instances[stub.instances.length - 1]
      img.width = 100
      img.height = 80
      img.onload?.()
      expect(await pending).toBe('data:image/png;base64,AAA')
    })

    it('prepareCanvasExport throws for a null editor instance', async () => {
      await expect(prepareCanvasExport(null, {
        width: 100,
        height: 80,
      })).rejects.toThrow('editorInstance is null')
    })

    it('prepareCanvasExport 在多图拼接模式下应直接通过 editorInstance.toDataURL 1:1 导出，不被首图缩放或旧 originalSize 裁切', async () => {
      const toDataURL = vi.fn().mockReturnValue('data:image/png;base64,STITCHED_RESULT')
      const mockCanvas = {
        backgroundImage: null,
        getObjects: () => [
          {
            type: 'image',
            sourceAssetPath: 'assets/a.png',
            left: 100,
            top: 100,
            width: 200,
            height: 200,
            scaleX: 1,
            scaleY: 1,
          },
          {
            type: 'image',
            sourceAssetPath: 'assets/b.png',
            left: 100,
            top: 300,
            width: 200,
            height: 200,
            scaleX: 1,
            scaleY: 1,
          },
        ],
      }
      const mockEditor = {
        toDataURL,
        stopDrawingMode: vi.fn(),
        _graphics: {
          getCanvas: () => mockCanvas,
          getArtboard: () => ({
            width: 200,
            height: 400,
          }),
        },
      }

      const result = await prepareCanvasExport(mockEditor, {
        width: 400,
        height: 200,
      })
      expect(toDataURL).toHaveBeenCalledWith({
        format: 'png',
        quality: 1,
      })
      expect(result.dataUrl).toBe('data:image/png;base64,STITCHED_RESULT')
      expect(result.vectorData?.imageLayers).toHaveLength(2)
    })

    it('exportEditorCanvasDataUrl 在单图画板裁剪（UPDATE_ARTBOARD）后应按裁剪后 artboard 区域导出而非整张原图', () => {
      const toDataURL = vi.fn().mockReturnValue('data:image/png;base64,CROPPED_ARTBOARD')
      const mockBgImage = {
        type: 'image',
        isBaseLayer: true,
        width: 1000,
        height: 800,
        scaleX: 1,
        scaleY: 1,
        getBoundingRect: () => ({
          left: -150,
          top: -100,
          width: 1000,
          height: 800,
        }),
      }
      const mockCanvas = {
        backgroundImage: null,
        getObjects: () => [mockBgImage],
        toDataURL: vi.fn(),
      }
      const mockEditor = {
        toDataURL,
        _graphics: {
          getCanvas: () => mockCanvas,
          getArtboard: () => ({
            width: 320,
            height: 240,
          }),
        },
      }

      const res = exportEditorCanvasDataUrl(mockEditor, {
        width: 1000,
        height: 800,
      })
      expect(toDataURL).toHaveBeenCalledWith({
        left: 0,
        top: 0,
        width: 320,
        height: 240,
        multiplier: 1,
        format: 'png',
        quality: 1,
      })
      expect(res).toBe('data:image/png;base64,CROPPED_ARTBOARD')
    })

    it('exportEditorCanvasDataUrl 在单图 Resize 调整大小后应按调整后的 artboard 尺寸导出而非还原回原图尺寸', () => {
      let passedOptions: any = null
      const mockBgImage = {
        type: 'image',
        isBaseLayer: true,
        width: 800,
        height: 600,
        scaleX: 0.5,
        scaleY: 0.5,
        getBoundingRect: () => ({
          left: 0,
          top: 0,
          width: 400,
          height: 300,
        }),
      }
      const mockCanvas = {
        backgroundImage: null,
        getObjects: () => [mockBgImage],
        toDataURL: (opts: any) => {
          passedOptions = opts
          return 'data:image/png;base64,RESIZED'
        },
      }
      const mockEditor = {
        _graphics: {
          getCanvas: () => mockCanvas,
          getArtboard: () => ({
            width: 400,
            height: 300,
          }),
        },
      }

      const res = exportEditorCanvasDataUrl(mockEditor, {
        width: 800,
        height: 600,
      })
      expect(res).toBe('data:image/png;base64,RESIZED')
      expect(passedOptions).toEqual({
        left: 0,
        top: 0,
        width: 400,
        height: 300,
        multiplier: 1,
        format: 'png',
        quality: 1,
      })
    })

    it('prepareCanvasExport 在单图 Compress 压缩后无标注时应直接保留压缩后的 JPEG dataUrl', async () => {
      const compressedJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
      const mockBgImage = {
        type: 'image',
        isBaseLayer: true,
        width: 800,
        height: 600,
        scaleX: 1,
        scaleY: 1,
        getSrc: () => compressedJpeg,
        getBoundingRect: () => ({
          left: 0,
          top: 0,
          width: 800,
          height: 600,
        }),
      }
      const mockCanvas = {
        backgroundImage: null,
        getObjects: () => [mockBgImage],
        toDataURL: vi.fn(),
      }
      const mockEditor = {
        stopDrawingMode: vi.fn(),
        _graphics: {
          getCanvas: () => mockCanvas,
          getArtboard: () => ({
            width: 800,
            height: 600,
          }),
        },
      }

      const result = await prepareCanvasExport(mockEditor, {
        width: 800,
        height: 600,
      })
      expect(result.dataUrl).toBe(compressedJpeg)
      expect(mockCanvas.toDataURL).not.toHaveBeenCalled()
    })

    it('prepareCanvasExport survives exitEditing failures and still returns export data', async () => {
      stubControllableImage()
      vi.useFakeTimers()
      try {
        const mockEditor = {
          // fabric canvas 不可用（返回 null）：导出走 raw toDataURL 回退链
          _graphics: {
            getCanvas: () => null,
          },
          getCropzoneRect: () => ({
            width: 10,
            height: 10,
            left: 0,
            top: 0,
          }),
          crop: async () => {},
          toDataURL: () => 'data:image/png;base64,RAW',
          getImageSize: () => ({
            width: 100,
            height: 80,
          }),
        }

        const pending = prepareCanvasExport(mockEditor as any, {
          width: 100,
          height: 80,
        })
        // exportEditorCanvasDataUrl 返回 null → adjustDataUrlResolution 超时兜底(2s) → trim 超时兜底(3s)
        await vi.advanceTimersByTimeAsync(2000 + 3000)
        const result = await pending
        expect(result.dataUrl).toBe('data:image/png;base64,RAW')
        expect(result.vectorData).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('pure decision helpers extracted from the async pipeline', () => {
    it('computeThumbnailSize scales proportionally within maxSize', () => {
      // 横图缩放
      expect(computeThumbnailSize(320, 240, 160)).toEqual({
        width: 160,
        height: 120,
      })
      // 竖图缩放
      expect(computeThumbnailSize(240, 480, 160)).toEqual({
        width: 80,
        height: 160,
      })
      // 未超限原样
      expect(computeThumbnailSize(100, 80, 160)).toEqual({
        width: 100,
        height: 80,
      })
      // 极端比例下短边不小于 1
      expect(computeThumbnailSize(10000, 20, 160)).toEqual({
        width: 160,
        height: 1,
      })
    })

    it('computeTrimTargetSize restores original size when content matches the original closely', () => {
      // 长宽比一致且宽差 < 10 → 还原 100% 原始物理分辨率
      expect(computeTrimTargetSize({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }, {
        width: 800,
        height: 600,
      }))
        .toEqual({
          width: 800,
          height: 600,
        })
      expect(computeTrimTargetSize({
        left: 2,
        top: 3,
        width: 795,
        height: 598,
      }, {
        width: 800,
        height: 600,
      }))
        .toEqual({
          width: 800,
          height: 600,
        })
    })

    it('computeTrimTargetSize keeps the content box when cropped or extended', () => {
      // 宽差 ≥ 10（发生裁剪）→ 输出内容包围盒真实尺寸
      expect(computeTrimTargetSize({
        left: 50,
        top: 50,
        width: 400,
        height: 300,
      }, {
        width: 800,
        height: 600,
      }))
        .toEqual({
          width: 400,
          height: 300,
        })
      // 长宽比差 ≥ 0.02 → 输出内容包围盒真实尺寸
      expect(computeTrimTargetSize({
        left: 0,
        top: 0,
        width: 700,
        height: 600,
      }, {
        width: 800,
        height: 600,
      }))
        .toEqual({
          width: 700,
          height: 600,
        })
    })

    it('extractDataUrlMime reads the mime type or defaults to png', () => {
      expect(extractDataUrlMime('data:image/webp;base64,AAA')).toBe('image/webp')
      expect(extractDataUrlMime('data:image/jpeg;base64,AAA')).toBe('image/jpeg')
      expect(extractDataUrlMime('data:image/png;base64,AAA')).toBe('image/png')
      expect(extractDataUrlMime('not-a-data-url')).toBe('image/png')
    })
  })
})



