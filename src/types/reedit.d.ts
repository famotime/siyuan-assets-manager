/**
 * 图像块二次编辑元数据结构定义
 */
export interface IAssetReEditMetadata {
  /** 元数据协议版本号，默认 1 */
  version: number
  /** 插件专属存储目录中的原始底图相对路径，如 originals/foo-original.png */
  originalStoragePath: string
  /** 原始底图的 Hash 校验（可选，用于一致性校验） */
  originalHash?: string
  /** 当前渲染输出并插入文档的 assets 文件名（如 foo-edited-20260815.png） */
  renderedAssetName: string
  /** 标注所在的原始画布/图片尺寸 */
  canvasSize: {
    width: number
    height: number
  }
  /** 是否使用了 lz-string 压缩 */
  compressed: boolean
  /**
   * 矢量图层数据
   * 若 compressed 为 false，为 { objects: any[], version?: string }
   * 若 compressed 为 true，为经过 lz-string 编码的紧凑字符串
   * 严禁在 vectorData 中塞入底图 Base64，仅包含矢量元素
   */
  vectorData: any | string
  /** 最后更新时间戳 (毫秒) */
  updatedAt: number
}

/**
 * 底图图层的可逆变换。只记录几何与画板尺寸，不记录像素或会话 blob 地址。
 * 再次编辑时用原始底图套用这份变换，而不是重新加载一张图片。
 */
export interface IBaseImageState {
  left: number
  top: number
  width?: number
  height?: number
  scaleX: number
  scaleY: number
  angle: number
  originX?: string
  originY?: string
  flipX?: boolean
  flipY?: boolean
  cropX?: number
  cropY?: number
  artboard?: {
    width: number
    height: number
  }
}

/**
 * 多图图层编辑模式下的单个图片图层描述符（用于保存与二次编辑还原）
 */
export interface IMultiLayerImageSpec {
  /** 图层显示名称 */
  name: string
  /** 图片来源类型：本地 assets 资产或外部 URL */
  sourceType: 'asset' | 'external'
  /** 本地资产路径（如 assets/foo.png）或外部 URL */
  sourcePath: string
  /** 原始资产名（sourceType === 'asset' 时有值） */
  assetName?: string
  /** 图层几何变换 */
  left: number
  top: number
  width?: number
  height?: number
  scaleX: number
  scaleY: number
  angle: number
  originX?: string
  originY?: string
  flipX?: boolean
  flipY?: boolean
  cropX?: number
  cropY?: number
  opacity?: number
}

/**
 * 矢量图层载荷结构
 */
export interface IVectorLayerData {
  objects: any[]
  version?: string
  /** 底图旋转、缩放、贴合画板后的变换；没有底图图层时省略 */
  baseImage?: IBaseImageState
  /** 多图图层模式下各图片图层的还原信息 */
  imageLayers?: IMultiLayerImageSpec[]
}

/**
 * 超级块多图编辑会话描述
 */
export interface ISuperBlockEditSession {
  /** 最外层超级块 ID */
  superBlockId: string
  /** 触发点击时选中的图片展示名 */
  triggerName: string
  /** 解析出的图片条目列表 */
  images: Array<{
    key: string
    name: string
    sourceType: 'asset' | 'external'
    sourcePath: string
    assetName?: string
  }>
  /** 布局树（用于按超级块横排/竖排自动平铺） */
  layoutTree: any
}

/**
 * 二次编辑保存载荷
 */
export interface IReEditSavePayload {
  oldName: string
  dataUrl: string
  blockId?: string
  vectorData?: IVectorLayerData | null
  isReEditMode?: boolean
  originalStoragePath?: string
  /** 超级块多图编辑模式：保存时插入到该超级块下方并保留原超级块 */
  superBlockId?: string
}
