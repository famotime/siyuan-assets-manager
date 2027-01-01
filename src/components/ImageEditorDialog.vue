<template>
  <div
    v-if="visible"
    class="am-dialog-overlay"
    style="z-index: 1000;"
  >
    <div
      class="am-dialog image-editor-dialog-content"
      :style="{
        width: dialogWidth,
        height: dialogHeight,
      }"
    >
      <div class="am-dialog__header">
        <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; margin-right: 12px;">
          <h3
            class="editor-header-title"
            :title="dialogTitle"
          >
            {{ dialogTitle }}
          </h3>
          <span
            v-if="isReEditMode"
            class="reedit-badge b3-tooltips b3-tooltips__s"
            :aria-label="t('editor.reeditBadgeAria')"
          >{{ t('editor.reeditBadge') }}</span>
        </div>
        <div
          class="header-actions"
          style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;"
        >
          <button
            v-if="isReEditMode"
            class="am-btn am-btn--icon am-btn--icon-danger b3-tooltips b3-tooltips__sw"
            :aria-label="t('editor.resetOriginalAria')"
            @click="handleResetOriginal"
          >
            <RotateCcw
              :size="16"
              style="fill: none !important;"
            />
          </button>
          <button
            v-if="isReEditMode"
            class="am-btn am-btn--icon am-btn--icon-danger b3-tooltips b3-tooltips__sw"
            :aria-label="t('editor.flattenLayersAria')"
            @click="handleFlattenLayers"
          >
            <Layers
              :size="16"
              style="fill: none !important;"
            />
          </button>
          <button
            class="am-dialog__close b3-tooltips b3-tooltips__sw"
            :aria-label="t('editor.closeWindowEsc')"
            :disabled="isSaving"
            @click="close"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              stroke="currentColor"
              stroke-width="2"
              fill="none"
              style="fill: none !important;"
            >
              <line
                x1="18"
                y1="6"
                x2="6"
                y2="18"
              />
              <line
                x1="6"
                y1="6"
                x2="18"
                y2="18"
              />
            </svg>
          </button>
        </div>
      </div>
      <div
        class="am-dialog__body"
        style="position: relative; background: #1f1f23; padding: 16px; display: flex;"
      >
        <div
          ref="tuiEditorContainer"
          style="width: 100%; height: 100%;"
        ></div>
      </div>
      <div class="am-dialog__footer">
        <button
          class="am-btn am-btn--outline b3-tooltips b3-tooltips__n"
          style="margin-right: 8px; display: inline-flex; align-items: center; gap: 4px;"
          :aria-label="t('editor.saveAsLocalAria')"
          @click="downloadLocal"
        >
          <Download
            :size="14"
            style="fill: none !important;"
          />
          <span>{{ t('editor.saveAs') }}</span>
        </button>
        <button
          class="am-btn am-btn--ghost b3-tooltips b3-tooltips__n"
          style="display: inline-flex; align-items: center; gap: 4px;"
          :aria-label="t('editor.cancelEditAria')"
          :disabled="isSaving"
          @click="close"
        >
          <X
            :size="14"
            style="fill: none !important;"
          />
          <span>{{ t('common.cancel') }}</span>
        </button>
        <button
          class="am-btn am-btn--primary b3-tooltips b3-tooltips__n"
          style="display: inline-flex; align-items: center; gap: 4px;"
          :aria-label="t('editor.saveAria')"
          :disabled="isSaving"
          @click="save"
        >
          <Check
            :size="14"
            style="fill: none !important;"
          />
          <span>{{ t('editor.save') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type {
  IAssetReEditMetadata,
  IMultiLayerImageSpec,
  ISuperBlockEditSession,
  IVectorLayerData,
} from '../types/reedit'
import {
  Check,
  Download,
  Layers,
  RotateCcw,
  X,
} from 'lucide-vue-next'
import {
  computed,
  nextTick,
  onUnmounted,
  ref,
  watch,
} from 'vue'
import { pushMsg } from '../api'
import {
  isZhUi,
  t,
} from '../i18n'
import localeZhCN from '../i18n/tui-locale-zh'
import { showConfirm } from '../utils/confirm'
import { DEFAULT_IMAGE_EDITOR_TOOLS } from '../utils/editor-tools'
import {
  readAssetFile,
  readAssetMetadataFile,
  readOriginalImage,
  saveAssetMetadataFile,
} from '../utils/file-system'
import {
  cleanTuiSvgArtifacts,
  lockHostScroll,
  removeTuiSvgArtifacts,
  resetHostViewport,
  unlockHostScroll,
} from '../utils/host-isolation'
import {
  calculateDialogSize,
  getEditorShortcutAction,
  isEditorCanvasImageReady,
  prepareCanvasExport,
  resetCanvasObjects,
  trimAndScaleDataUrl,
} from '../utils/image-editor'
import {
  error,
  log,
  warn,
} from '../utils/logger'
import { usePlugin } from '../utils/plugin-context'
import { resolveReEditMetadata } from '../utils/reedit-data'
import {
  getImageBlockReEditData,
  removeImageBlockReEditData,
} from '../utils/siyuan-block'
import { getAssetInfoByName } from '../utils/siyuan-db'
import {
  computeSuperBlockLayoutPositions,
  resolveSuperBlockLayerInputs,
} from '../utils/superblock-images'
import {
  applyVectorDataToTui,
  extractVectorDataFromTui,
  getEnabledEditorMenus,
  getFabricCanvasFromTui,
  getImageEditor,
} from '../utils/tui-image-editor-bridge'
import 'tui-image-editor/dist/tui-image-editor.css'

const props = defineProps<{
  visible: boolean
  assetName: string
  blockId?: string
  superBlockSession?: ISuperBlockEditSession | null
}>()

const emit = defineEmits(['update:visible', 'save-edited'])

const dialogTitle = computed(() => {
  if (props.superBlockSession && props.superBlockSession.images.length > 1) {
    return t('editor.superblockTitle', { count: props.superBlockSession.images.length })
  }
  return t('editor.editImageTitle', { name: props.assetName })
})

const tuiEditorContainer = ref<HTMLElement | null>(null)
let editorInstance: any = null
// 打开会话代次：关闭/重开都递增；打开链上的异步续体（元数据解析、底图读取、
// img.onload/onerror）凭代次校验自身是否仍然有效——否则快速关开时旧资产的
// 底图/矢量图层/二次编辑谱系会注入新资产的编辑器
let openSessionToken = 0
// 当前打开链创建的 Blob ObjectURL：关闭时必须 revoke（否则每次打开泄漏一个位图 URL）
let activeObjectUrl: string | null = null
let activeObjectUrls: string[] = []

function revokeActiveObjectUrls() {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl)
    activeObjectUrl = null
  }
  for (const url of activeObjectUrls) {
    URL.revokeObjectURL(url)
  }
  activeObjectUrls = []
}
// 保存进行中标志：导出流水线使用 editorInstance，期间关闭/重开会产生
// 半销毁画布导出或双发 save-edited
const isSaving = ref(false)

const dialogWidth = ref('900px')
const dialogHeight = ref('600px')
const originalSize = ref<{ width: number, height: number }>({
  width: 0,
  height: 0,
})

// 二次编辑模式状态
const isReEditMode = ref(false)
const reEditMetadata = ref<IAssetReEditMetadata | null>(null)
const originalStoragePath = ref('')

/**
 * 拦截键盘快捷键，支持 Esc 退出，并防止事件冒泡至思源笔记触发思源全局撤销/重做或快捷键
 */
function handleKeyDown(e: KeyboardEvent) {
  if (!editorInstance) return

  // 按 Esc 键退出图片编辑器（如果在文本编辑状态，先退出文本编辑）
  if (e.key === 'Escape') {
    if (isSaving.value) {
      // 保存进行中不可关闭：导出流水线仍在使用编辑器实例，中途销毁会丢失导出数据
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      return
    }
    const canvas = getFabricCanvasFromTui(editorInstance)
    const activeObj = canvas?.getActiveObject ? canvas.getActiveObject() : null
    if (activeObj && activeObj.isEditing && typeof activeObj.exitEditing === 'function') {
      activeObj.exitEditing()
      canvas.renderAll()
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    close()
    return
  }

  const action = getEditorShortcutAction(e)
  if (action && (action.isUndo || action.isRedo)) {
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()

    if (action.isUndo) {
      if (typeof editorInstance.undo === 'function') {
        editorInstance.undo().catch(() => {})
      }
    } else if (action.isRedo) {
      if (typeof editorInstance.redo === 'function') {
        editorInstance.redo().catch(() => {})
      }
    }
    return
  }

  // 阻断修饰键（Ctrl/Meta/Alt）组合键向宿主思源冒泡，避免误触思源全局面板或快捷操作
  if (e.ctrlKey || e.metaKey || e.altKey) {
    e.stopPropagation()
  }
}

/** 拆卸编辑器外围：清理 TUI 注入的 SVG、解锁宿主滚动、复位视口（rAF 后再补一次，防止布局残留） */
function teardownEditorChrome() {
  removeTuiSvgArtifacts()
  unlockHostScroll()
  resetHostViewport()
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      resetHostViewport()
      cleanTuiSvgArtifacts()
    })
  }
}

watch(() => props.visible, async (newVal) => {
  if (newVal && props.assetName) {
    const token = ++openSessionToken
    // 进入编辑器界面：立即锁定宿主滚动、清理并隔离可能存在的 TUI SVG 节点，重置视口
    lockHostScroll()
    cleanTuiSvgArtifacts()
    resetHostViewport()

    window.addEventListener('keydown', handleKeyDown, true)
    isReEditMode.value = false
    reEditMetadata.value = null
    originalStoragePath.value = ''
    revokeActiveObjectUrls()

    // 超级块多图编辑模式：一次性导入所有图片为一个个独立图层，按超级块方向自动平铺
    if (props.superBlockSession && props.superBlockSession.images.length > 1) {
      const {
        resolved,
        failed,
      } = await resolveSuperBlockLayerInputs(props.superBlockSession.images)
      if (token !== openSessionToken) {
        resolved.forEach((r) => {
          if (r.objectUrlToRevoke) URL.revokeObjectURL(r.objectUrlToRevoke)
        })
        return
      }
      for (const r of resolved) {
        if (r.objectUrlToRevoke) activeObjectUrls.push(r.objectUrlToRevoke)
      }
      if (failed.length > 0) {
        pushMsg(
          t('editor.superblockPartialSkipped', {
            count: failed.length,
            names: failed.map((f) => f.name).join(', '),
          }),
          4000,
        )
      }
      if (resolved.length === 0) {
        pushMsg(t('editor.superblockLoadFailed'), 3000)
        close()
        return
      }

      const sizeMap = new Map(resolved.map((r) => [r.item.key, {
        width: r.width,
        height: r.height,
      }]))
      const layout = computeSuperBlockLayoutPositions(props.superBlockSession.layoutTree, sizeMap)
      const artboardWidth = layout.artboardWidth || resolved[0].width
      const artboardHeight = layout.artboardHeight || resolved[0].height

      originalSize.value = {
        width: artboardWidth,
        height: artboardHeight,
      }
      const dialogSize = calculateDialogSize(artboardWidth, artboardHeight, window.innerWidth, window.innerHeight)
      dialogWidth.value = `${dialogSize.width}px`
      dialogHeight.value = `${dialogSize.height}px`

      const resolvedByKey = new Map(resolved.map((r) => [r.item.key, r]))
      const layerItems = layout.placements.map((p) => {
        const loaded = resolvedByKey.get(p.item.key)!
        return {
          url: loaded.url,
          name: p.item.name,
          left: p.left,
          top: p.top,
          originX: 'center',
          originY: 'center',
          sourceAssetPath: p.item.sourcePath,
        }
      })

      await nextTick()
      if (token !== openSessionToken) return
      cleanTuiSvgArtifacts()
      resetHostViewport()
      initEditor(layerItems[0].url, async () => {
        if (token !== openSessionToken || !editorInstance) return
        if (typeof editorInstance.loadImageLayers === 'function') {
          // tui-image-editor 按传入顺序压入 canvas 栈（底→顶），而图层面板与拼图工具按栈顶→栈底顺序读取；
          // 因此反转入栈顺序，确保图层面板及再次横向/纵向拼接时保持超级块原有的排列顺序。
          await editorInstance.loadImageLayers([...layerItems].reverse(), {
            artboardWidth,
            artboardHeight,
            reset: true,
          })
        }
        cleanTuiSvgArtifacts()
        resetHostViewport()
      })
      return
    }

    let imageBlob: Blob | null = null
    let initialUrl = ''

    // 二次编辑元数据解析编排（Sidecar 优先 → 块属性回退 → 自愈迁移）已收敛至 reedit-data
    const meta = await resolveReEditMetadata(props.assetName, props.blockId, {
      readMetadataFile: readAssetMetadataFile,
      saveMetadataFile: saveAssetMetadataFile,
      findReEditBlockId: async (name) => {
        try {
          const assetInfo = await getAssetInfoByName(name)
          if (assetInfo?.reEditBlockId) {
            return assetInfo.reEditBlockId
          }
          if (assetInfo?.references && assetInfo.references.length === 1) {
            return assetInfo.references[0].id
          }
        } catch (e) {}
        return undefined
      },
      getBlockReEditData: getImageBlockReEditData,
    })
    // 打开链已被新会话顶替（快速关开）：丢弃本次解析结果，绝不写会话状态
    if (token !== openSessionToken) return

    // 3. 加载二次编辑底图（区分多图合成图还原与单图还原）
    if (meta) {
      isReEditMode.value = true
      reEditMetadata.value = meta
      originalStoragePath.value = meta.originalStoragePath

      const savedImageLayers: IMultiLayerImageSpec[] | undefined = meta.vectorData?.imageLayers
      if (Array.isArray(savedImageLayers) && savedImageLayers.length > 0) {
        const layerSpecs = savedImageLayers.map((spec, idx) => ({
          key: `reedit_layer_${idx}`,
          name: spec.name,
          sourceType: spec.sourceType,
          sourcePath: spec.sourcePath,
          assetName: spec.assetName,
        }))
        const {
          resolved,
          failed,
        } = await resolveSuperBlockLayerInputs(layerSpecs)
        if (token !== openSessionToken) {
          resolved.forEach((r) => {
            if (r.objectUrlToRevoke) URL.revokeObjectURL(r.objectUrlToRevoke)
          })
          return
        }
        for (const r of resolved) {
          if (r.objectUrlToRevoke) activeObjectUrls.push(r.objectUrlToRevoke)
        }
        if (failed.length > 0) {
          pushMsg(
            t('editor.superblockPartialSkipped', {
              count: failed.length,
              names: failed.map((f) => f.name).join(', '),
            }),
            4000,
          )
        }
        if (resolved.length > 0) {
          const resolvedByKey = new Map(resolved.map((r) => [r.item.key, r]))
          const artboardWidth = meta.canvasSize?.width || resolved[0].width
          const artboardHeight = meta.canvasSize?.height || resolved[0].height
          originalSize.value = {
            width: artboardWidth,
            height: artboardHeight,
          }
          const dialogSize = calculateDialogSize(artboardWidth, artboardHeight, window.innerWidth, window.innerHeight)
          dialogWidth.value = `${dialogSize.width}px`
          dialogHeight.value = `${dialogSize.height}px`

          const layerItems = savedImageLayers
            .map((spec, idx) => {
              const loaded = resolvedByKey.get(`reedit_layer_${idx}`)
              if (!loaded) return null
              return {
                url: loaded.url,
                name: spec.name,
                left: spec.left,
                top: spec.top,
                scaleX: spec.scaleX,
                scaleY: spec.scaleY,
                angle: spec.angle,
                originX: spec.originX || 'center',
                originY: spec.originY || 'center',
                sourceAssetPath: spec.sourcePath,
              }
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)

          await nextTick()
          if (token !== openSessionToken) return
          cleanTuiSvgArtifacts()
          resetHostViewport()
          initEditor(layerItems[0].url, async () => {
            if (token !== openSessionToken || !editorInstance) return
            if (typeof editorInstance.loadImageLayers === 'function') {
              await editorInstance.loadImageLayers(layerItems, {
                artboardWidth,
                artboardHeight,
                reset: true,
              })
            }
            if (meta.vectorData) {
              await applyVectorDataToTui(editorInstance, meta.vectorData)
            }
            cleanTuiSvgArtifacts()
            resetHostViewport()
          })
          return
        }
      }

      // 尝试从隔离存储中读取干净原始底图
      if (meta.originalStoragePath) {
        imageBlob = await readOriginalImage(meta.originalStoragePath)
        if (!imageBlob) {
          warn(`[ImageEditorDialog] 未能从隔离目录读取底图 ${meta.originalStoragePath}，尝试降级读取当前 assets`)
        }
      }
      if (token !== openSessionToken) return
    }

    // 2. 如果不是二次编辑模式或读取隔离底图失败，读取当前 assets 图片
    if (!imageBlob) {
      imageBlob = await readAssetFile(props.assetName)
      if (token !== openSessionToken) return
    }

    if (imageBlob) {
      activeObjectUrl = URL.createObjectURL(imageBlob)
      initialUrl = activeObjectUrl
    } else {
      initialUrl = `/assets/${props.assetName}`
    }

    const img = new Image()
    img.onload = async () => {
      if (token !== openSessionToken) return
      originalSize.value = {
        width: img.width,
        height: img.height,
      }
      const dialogSize = calculateDialogSize(img.width, img.height, window.innerWidth, window.innerHeight)

      dialogWidth.value = `${dialogSize.width}px`
      dialogHeight.value = `${dialogSize.height}px`

      await nextTick()
      if (token !== openSessionToken) return
      cleanTuiSvgArtifacts()
      resetHostViewport()
      initEditor(initialUrl, async () => {
        if (token !== openSessionToken) return
        cleanTuiSvgArtifacts()
        resetHostViewport()
        // 如果有二次编辑矢量图层，在编辑器底图完全就绪后注入恢复
        if (isReEditMode.value && reEditMetadata.value?.vectorData) {
          log('[ImageEditorDialog] 正在还原历史矢量标注图层...')
          await applyVectorDataToTui(editorInstance, reEditMetadata.value.vectorData)
        }
        cleanTuiSvgArtifacts()
        resetHostViewport()
      })
    }
    img.onerror = async () => {
      if (token !== openSessionToken) return
      await nextTick()
      if (token !== openSessionToken) return
      cleanTuiSvgArtifacts()
      resetHostViewport()
      initEditor(initialUrl)
    }
    img.src = initialUrl
  } else {
    openSessionToken++
    window.removeEventListener('keydown', handleKeyDown, true)
    if (editorInstance) {
      editorInstance.destroy()
      editorInstance = null
    }
    revokeActiveObjectUrls()
    teardownEditorChrome()
  }
})

onUnmounted(() => {
  openSessionToken++
  window.removeEventListener('keydown', handleKeyDown, true)
  if (editorInstance) {
    editorInstance.destroy()
    editorInstance = null
  }
  revokeActiveObjectUrls()
  teardownEditorChrome()
})

async function waitForEditorImageLoaded(editor: any, maxWaitMs = 3000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < maxWaitMs) {
    const canvas = getFabricCanvasFromTui(editor)
    if (isEditorCanvasImageReady(canvas)) {
      await new Promise((r) => setTimeout(r, 80))
      return true
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

function initEditor(url: string, onReady?: () => Promise<void>, options?: { skipInitialLoad?: boolean }) {
  if (!tuiEditorContainer.value) return

  if (editorInstance) {
    editorInstance.destroy()
  }

  cleanTuiSvgArtifacts()
  resetHostViewport()

  const ImageEditorConstructor = getImageEditor()
  log('Resolved constructor dynamically:', ImageEditorConstructor)

  const plugin = usePlugin() as any
  const configuredTools = plugin?.settings?.imageEditorTools
  const rawMenuTools = Array.isArray(configuredTools) && configuredTools.length > 0
    ? configuredTools
    : [...DEFAULT_IMAGE_EDITOR_TOOLS]
  const menuTools = getEnabledEditorMenus(rawMenuTools)

  const initMenu = menuTools.includes('crop') ? 'crop' : (menuTools[0] || '')

  editorInstance = new ImageEditorConstructor(tuiEditorContainer.value, {
    includeUI: {
      ...(options?.skipInitialLoad
        ? {}
        : {
            loadImage: {
              path: url,
              name: props.assetName,
            },
          }),
      theme: {
        // 默认暗色主题
        'common.bi.image': '',
        'common.bisize.width': '0px',
        'common.bisize.height': '0px',
      },
      ...(isZhUi() ? { locale: localeZhCN } : {}),
      menu: menuTools,
      // 默认初始化打开裁剪操作菜单（若已禁用裁剪则自动切换为首个可用菜单）
      initMenu,
      uiSize: {
        width: '100%',
        height: '100%',
      },
      menuBarPosition: 'bottom',
    },
    cssMaxWidth: window.innerWidth * 0.9,
    cssMaxHeight: window.innerHeight * 0.9,
    selectionStyle: {
      cornerSize: 8,
      rotatingPointOffset: 30,
    },
  })

  // TUI Theme 构造后会向 body 挂载 default-icons，立即执行清理隔离与视口复位
  cleanTuiSvgArtifacts()
  resetHostViewport()

  // 跳过初始单图加载时，initCanvas 不会自动触发 activeMenuEvent，需立即绑定工具栏事件
  if (options?.skipInitialLoad && typeof editorInstance?.ui?.activeMenuEvent === 'function') {
    editorInstance.ui.activeMenuEvent()
  }

  if (onReady) {
    (async () => {
      if (!options?.skipInitialLoad) {
        await waitForEditorImageLoaded(editorInstance)
      }
      cleanTuiSvgArtifacts()
      resetHostViewport()
      try {
        await onReady()
      } catch (e) {
        warn('[ImageEditorDialog] onReady callback execution error:', e)
      }
      cleanTuiSvgArtifacts()
      resetHostViewport()
    })()
  }
}

function close() {
  emit('update:visible', false)
  teardownEditorChrome()
}

async function handleResetOriginal() {
  if (!editorInstance) return
  const confirmed = await showConfirm({
    title: t('editor.resetOriginalTitle'),
    message: t('editor.resetOriginalMsg'),
    confirmText: t('editor.confirmReset'),
    danger: true,
  })
  if (!confirmed) return

  const canvas = getFabricCanvasFromTui(editorInstance)
  if (canvas) {
    resetCanvasObjects(canvas)
    pushMsg(t('editor.resetDone'))
  }
}

async function handleFlattenLayers() {
  const confirmed = await showConfirm({
    title: t('editor.flattenLayersTitle'),
    message: t('editor.flattenLayersMsg'),
    confirmText: t('editor.confirmFlatten'),
    danger: true,
  })
  if (!confirmed) return

  isReEditMode.value = false
  originalStoragePath.value = ''
  if (props.blockId) {
    await removeImageBlockReEditData(props.blockId)
  }
  pushMsg(t('editor.flattenDone'))
}

async function downloadLocal() {
  if (!editorInstance) return
  try {
    const { dataUrl } = await prepareCanvasExport(editorInstance, originalSize.value)

    const a = document.createElement('a')
    a.href = dataUrl
    a.download = props.assetName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  } catch (e) {
    error("Failed to download image", e)
  }
}

/** 构造 save-edited 事件负载（成功导出与降级导出共用同一形状） */
function buildSaveEditedPayload(dataUrl: string, vectorData: IVectorLayerData | null) {
  return {
    oldName: props.assetName,
    dataUrl,
    blockId: props.blockId,
    vectorData,
    isReEditMode: isReEditMode.value,
    originalStoragePath: originalStoragePath.value,
    originalSize: originalSize.value,
    ...(props.superBlockSession?.superBlockId ? { superBlockId: props.superBlockSession.superBlockId } : {}),
  }
}

async function save() {
  if (!editorInstance) {
    warn("save clicked but editorInstance is null")
    return
  }
  if (isSaving.value) return
  isSaving.value = true
  try {
    log("save clicked, export starting...")
    try {
      const {
        dataUrl,
        vectorData,
      } = await prepareCanvasExport(editorInstance, originalSize.value)

      emit('save-edited', buildSaveEditedPayload(dataUrl, vectorData))
      close()
    } catch (e) {
      error("Failed during save resolution adjustment", e)
      try {
        if (typeof editorInstance.stopDrawingMode === 'function') {
          editorInstance.stopDrawingMode()
        }
        let rawDataUrl = editorInstance.toDataURL ? editorInstance.toDataURL() : ''
        rawDataUrl = await trimAndScaleDataUrl(rawDataUrl, originalSize.value)
        const vectorData = extractVectorDataFromTui(editorInstance)
        emit('save-edited', buildSaveEditedPayload(rawDataUrl, vectorData))
        close()
      } catch (err) {
        error("Fatal error saving image", err)
      }
    }
  } finally {
    isSaving.value = false
  }
}
</script>

<style scoped>
.image-editor-dialog-content {
  resize: both;
  min-width: 600px;
  min-height: 400px;
  max-width: 95vw;
  max-height: 95vh;
}

.editor-header-title {
  margin: 0;
  font-size: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 480px;
}

.reedit-badge {
  font-size: 11px;
  background-color: var(--b3-theme-primary);
  color: #fff;
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: normal;
  line-height: 1.2;
}

.am-btn--sm {
  padding: 4px 8px;
  font-size: 12px;
  height: 26px;
  line-height: 1;
}

/* 修复 tui-color-picker 被思源全局 CSS 覆盖导致色块变成一条线的问题 */
:deep(.tui-colorpicker-palette-button) {
  width: 16px !important;
  height: 16px !important;
  min-width: 16px !important;
  min-height: 16px !important;
  padding: 0 !important;
  margin: 0 !important;
  border: 1px solid #ccc !important;
  border-radius: 0 !important;
  box-sizing: border-box !important;
  display: block !important;
}
:deep(.tui-colorpicker-palette-button.tui-colorpicker-selected) {
  border: 2px solid #000 !important;
}
:deep(.tui-colorpicker-palette-container li) {
  margin: 0 !important;
  padding: 0 3px 3px 0 !important;
  list-style: none !important;
  float: left !important;
}

:deep(.tui-image-editor-submenu) {
  overflow: visible !important;
}

/* 按钮的通用状态修饰与 SVG 一致性过渡 */
:deep(.tui-image-editor-button) {
  cursor: pointer;
  transition: all 0.2s;
}

:deep(.tui-image-editor-button svg) {
  stroke: var(--b3-theme-on-surface, #8c8c8c);
  fill: none !important;
  transition: stroke 0.2s;
}

:deep(.tui-image-editor-button.active svg) {
  stroke: var(--b3-theme-primary, #007aff) !important;
}

:deep(.tui-image-editor-button:hover svg) {
  stroke: var(--b3-theme-primary, #007aff) !important;
}

/* 确保顶栏帮助菜单中各按钮（含下载、加载、查看原图等）底色与布局整洁 */
:deep(.tui-image-editor-help-menu .tui-image-editor-download-btn) {
  background-color: transparent !important;
  border: none !important;
}

/* 确保主菜单与帮助菜单图标尺寸一致，且不受宿主可能存在的全局样式干扰 */
:deep(.tui-image-editor-help-menu svg),
:deep(.tui-image-editor-menu svg) {
  width: 24px !important;
  height: 24px !important;
}

/* 颜色选择 li 容器 */
.custom-annotation-color-button {
  display: inline-flex !important;
  align-items: center;
  height: 48px;
  vertical-align: top;
}

/* 颜色选择项包裹，采用垂直布局，以和形状按钮对齐 */
.color-item-wrapper {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

/* 颜色预览框的定位容器，用于统一中线高度为 24px */
.color-preview-container {
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.color-preview-circle {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.4);
  cursor: pointer;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.2s, border-color 0.2s;
}

.color-preview-circle:hover {
  transform: scale(1.15);
  border-color: #fff;
}

.color-preview-inner {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.2);
  background-color: transparent;
}

/* 预设色板弹窗 */
.preset-colors-popup {
  position: absolute;
  bottom: 56px;
  left: 50%;
  transform: translateX(-50%);
  background: #1e1e1e;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  padding: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
  z-index: 1000;
  width: 110px;
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  justify-items: center;
  align-items: center;
}

.preset-color-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  cursor: pointer;
  border: 1px solid #555;
  box-sizing: border-box;
  transition: transform 0.15s;
}

.preset-color-dot:hover {
  transform: scale(1.2);
}

.preset-color-custom {
  font-size: 13px;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.15s;
  width: 16px;
  height: 16px;
}

.preset-color-custom:hover {
  transform: scale(1.2);
}

/* 自定义滑块轨道与手柄，适配 TUI 原生视觉样式 */
.custom-slider-container {
  display: inline-block;
  width: 100px;
  margin: 0 10px;
  vertical-align: middle;
}

.custom-tui-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 3px;
  background: #444;
  border-radius: 1px;
  outline: none;
  border: none;
  margin: 0;
  padding: 0;
}

.custom-tui-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #151515;
  border: 2px solid #007aff;
  cursor: pointer;
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.5);
  transition: border-color 0.15s;
}

.custom-tui-slider::-webkit-slider-thumb:hover {
  border-color: #0099ff;
}

.custom-tui-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #151515;
  border: 2px solid #007aff;
  cursor: pointer;
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.5);
  transition: border-color 0.15s;
}

.custom-tui-slider::-moz-range-thumb:hover {
  border-color: #0099ff;
}

/* 下次序号外部包裹项 */
.custom-annotation-step-wrap {
  display: inline-flex !important;
  align-items: center;
  height: 48px;
  vertical-align: top;
}

/* 下次序号组件包裹，采用垂直布局，以和形状按钮对齐 */
.step-control-wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

/* 下次序号的控件行容器，用于统一中线高度为 24px */
.step-control-row {
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.step-value-input {
  width: 40px !important;
  text-align: center;
}

.custom-reset-btn {
  margin-left: 8px;
  color: var(--b3-theme-primary);
  cursor: pointer;
  font-size: 11px;
  font-weight: bold;
  padding: 3px 8px;
  border: 1px solid #3c3c3c;
  border-radius: 3px;
  background: #252525;
  transition: background-color 0.2s, border-color 0.2s, color 0.2s;
  white-space: nowrap;
}

.custom-reset-btn:hover {
  background: #303030;
  border-color: var(--b3-theme-primary);
  color: #fff;
}

/* 下方说明标签统一规范，继承 TUI 原生 label 风格 */
.custom-label {
  display: block;
  font-size: 11px;
  color: #8c8c8c;
  margin-top: 6px;
  cursor: default;
  user-select: none;
  font-family: "Noto Sans", sans-serif;
  text-align: center;
}
</style>
