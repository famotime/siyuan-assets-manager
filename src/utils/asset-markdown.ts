export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function unescapeHtmlEntities(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * 规范化资源扫描链接目标，对齐思源官方 Go `normalizeAssetScanLinkDest`:
 * 按编辑器的根路径解析本地引用，保留 URL 后缀和文件名编码，安全排除逃逸与外部链接。
 */
export function normalizeAssetScanLinkDest(dest: string): string {
  dest = (dest || '').trim()
  if (!dest || dest.startsWith('//') || dest.includes('\\')) {
    return ''
  }

  // 排除外部协议 (http:, https:, data:, ftp:, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(dest)) {
    return ''
  }

  // 保留历史数据中按字面量存储的百分号文件名，解析仅用于排除外部主机。
  try {
    const testUrl = new URL(dest.replace(/%/g, '%25'), 'http://virtual-local-origin')
    if (testUrl.origin !== 'http://virtual-local-origin' || (testUrl.host && testUrl.host !== 'virtual-local-origin')) {
      return ''
    }
  } catch {
    return ''
  }

  let suffix = ''
  const queryHashIdx = dest.search(/[?#]/)
  if (queryHashIdx >= 0) {
    suffix = dest.slice(queryHashIdx)
    dest = dest.slice(0, queryHashIdx)
  }

  // 浏览器将编码的点路径段视为导航，其他编码留给资源查找处理。
  const parts = dest.split('/')
  for (let i = 0; i < parts.length; i++) {
    try {
      const decoded = decodeURIComponent(parts[i])
      if (decoded === '.' || decoded === '..') {
        parts[i] = decoded
      }
    } catch {}
  }
  dest = parts.join('/')
  const isDirectory = dest.endsWith('/') || dest.endsWith('/.') || dest.endsWith('/..')

  // 对齐 Go 的 path.Clean("/" + dest)，以 "/" 为虚拟根目录进行规范化
  const cleanSegments: string[] = []
  const rawSegments = (`/${dest}`).split('/')
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (cleanSegments.length > 0) {
        cleanSegments.pop()
      }
    } else {
      cleanSegments.push(seg)
    }
  }
  dest = cleanSegments.join('/')
  if (isDirectory) {
    dest += '/'
  }

  if (!dest.startsWith('assets/')) {
    return ''
  }
  return dest + suffix
}

/**
 * 分离 PDF 标注引用的母体 PDF 地址与标注 ID，对齐思源官方 Go `util.SplitFileAnnotationRef`:
 * 保留母体资源地址的查询参数及片段，不改变已有引用的编码。
 */
export function splitFileAnnotationRef(reference: string): { assetLink: string, annotationId: string } | null {
  reference = (reference || '').trim()
  const pathEnd = reference.search(/[?#]/)
  const end = pathEnd < 0 ? reference.length : pathEnd
  const path = reference.slice(0, end)
  const separator = path.lastIndexOf('/')
  if (separator < 0) return null

  const parentPath = path.slice(0, separator)
  const annotationId = path.slice(separator + 1)

  if (!parentPath.toLowerCase().endsWith('.pdf')) {
    return null
  }
  // 思源节点 ID 规范 (ast.IsNodeIDPattern): 14位数字时间戳-7位字母数字 (如 20260912000000-abcdefg)
  if (!/^\d{14}-[a-z0-9]{7}$/i.test(annotationId)) {
    return null
  }

  return {
    assetLink: parentPath + reference.slice(end),
    annotationId,
  }
}

/** 匹配本地 assets 链接的前缀（支持根路径、当前相对路径、上级相对路径、URL 编码点路径） */
const ASSET_PREFIX_REGEX_STR = '(?:(?:\\.\\.\\/|\\.\\/|\\/|%2e%2e\\/|%2E%2E\\/)+)?'

// 模块级预编译：主扫描对每个引用块都要调用 extractAssetNamesFromMarkdown，
// 每次调用现场 new RegExp × 4 在大工作空间上是可观的分配开销。
// 下方统一用 matchAll 消费（内部克隆正则，不共享 lastIndex），模块级复用安全
const QUOTED_PATH_REGEX = new RegExp(`(["'])(${ASSET_PREFIX_REGEX_STR}assets\\/(?:(?!\\1)[^\\r\\n])+?)\\1`, 'gi')
const CSS_URL_REGEX = new RegExp(`url\\(\\s*(?:['"]?)((?:${ASSET_PREFIX_REGEX_STR}|(?:\\/data\\/))assets\\/[^'")]+?)(?:['"]?)\\s*\\)`, 'gi')
const ANNOT_SYNTAX_REGEX = new RegExp(`<<\\s*(${ASSET_PREFIX_REGEX_STR}assets\\/[^\\r\\n>]+)>>`, 'gi')
const BARE_PATH_REGEX = new RegExp(`(?:^|[\\s<])(${ASSET_PREFIX_REGEX_STR}assets\\/[^\\s"'\\]\\?#>]+)`, 'gi')
const ASSET_LIST_SPLIT_REGEX = new RegExp(`[\\s,]+(?=${ASSET_PREFIX_REGEX_STR}assets\\/)`, 'i')

/**
 * 剥离 Markdown 链接目标中的尖括号包裹与可选引号 title（如 `"image title"` / `'single title'`），
 * 同时保留文件名内部合法的字面空格（如 `assets/2024xxx 1-2025yyy-1id1h19.webp`）。
 */
export function stripMarkdownLinkTitle(rawTarget: string): string {
  const trimmed = (rawTarget || '').trim()
  if (!trimmed) return ''

  // CommonMark 尖括号目标：<assets/space name.png> 或 <assets/space name.png> "title"
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>')
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx).trim()
    }
  }

  return trimmed
    .replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*$/, '')
    .trim()
}

/**
 * 拆分多值资源列表属性（如 `custom-data-assets-list="assets/a.png assets/b.png,assets/c.png"`），
 * 仅在空白/逗号后紧跟新的 `assets/` 前缀时才切分，避免拆碎单个含空格或逗号的文件名。
 */
function splitAssetListValue(rawValue: string): string[] {
  if (!rawValue) return []
  return rawValue
    .split(ASSET_LIST_SPLIT_REGEX)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function extractAssetNamesFromMarkdown(markdown: string): string[] {
  if (!markdown) return []
  const assets: string[] = []

  // 1. 常规 Markdown 括号链接：](...)，支持相对前缀、点路径导航、参数、尖括号与含空格文件名
  const mdLinkResult = extractMarkdownLinkAssets(markdown)
  for (const raw of mdLinkResult.assets) {
    assets.push(...cleanAndDecodeAssetName(raw))
  }

  // 解码 HTML 实体（针对 IAL 属性中的 title-img、inline-memo 等）
  // 屏蔽已识别的引号路径、CSS url(...)、PDF 标注与 Markdown 链接目标，
  // 防止第 5 步裸路径正则在已完整提取的含空格路径内部二次匹配出截断残渣（如 `2024xxx`、`my`）
  const normalized = unescapeHtmlEntities(markdown)
  let bareSource = unescapeHtmlEntities(mdLinkResult.maskedMarkdown)

  // 2. 引号包裹的路径（HTML 属性形式，如 src="...assets/x.png", poster="...", data-assets="..."）
  // 允许文件名包含另一种引号（如双引号包裹中含单引号 "assets/it's.png"）与字面空格
  for (const quotedMatch of normalized.matchAll(QUOTED_PATH_REGEX)) {
    // JSON 字符串内转义引号（如 \"assets/x.png\"）会让捕获组末尾多出一个反斜杠
    const rawQuoted = quotedMatch[2].replace(/\\$/, '')
    for (const item of splitAssetListValue(rawQuoted)) {
      assets.push(...cleanAndDecodeAssetName(item))
    }
  }
  bareSource = bareSource.replace(QUOTED_PATH_REGEX, ' ')

  // 3. CSS url(...) 形式（如 background-image: url("...assets/x.png") 或 url(/data/assets/x.png)）
  for (const urlMatch of normalized.matchAll(CSS_URL_REGEX)) {
    assets.push(...cleanAndDecodeAssetName(urlMatch[1]))
  }
  bareSource = bareSource.replace(CSS_URL_REGEX, ' ')

  // 4. 思源标注形如 <<...assets/doc.pdf/... "anchor">>（支持 PDF 文件名含空格，复用 stripMarkdownLinkTitle 剥离锚文本）
  for (const annotMatch of normalized.matchAll(ANNOT_SYNTAX_REGEX)) {
    assets.push(...cleanAndDecodeAssetName(stripMarkdownLinkTitle(annotMatch[1])))
  }
  bareSource = bareSource.replace(ANNOT_SYNTAX_REGEX, ' ')

  // 5. 裸路径：仅认前 4 步未覆盖到的行首/空白/思源标注分隔的情形
  for (const bareMatch of bareSource.matchAll(BARE_PATH_REGEX)) {
    let rawVal = bareMatch[1]
    if (rawVal.startsWith('<')) {
      rawVal = rawVal.replace(/^<+/, '')
    }
    assets.push(...cleanAndDecodeAssetName(rawVal))
  }

  return [...new Set(assets.filter(Boolean))]
}

function cleanAndDecodeAssetName(rawPath: string): string[] {
  if (!rawPath) return []
  let clean = rawPath.trim()

  // 剥离两端可能包裹的引号
  clean = clean.replace(/^['"]+|['"]+$/g, '')

  // 先通过官方归一化处理（若包含相对前缀，归一化为以 assets/ 开头）
  const norm = normalizeAssetScanLinkDest(clean)
  if (norm) {
    clean = norm
  }

  // 检查是否为 PDF 标注锚点引用，提取出真实的母体 PDF 文件名
  const annotRef = splitFileAnnotationRef(clean)
  if (annotRef) {
    clean = annotRef.assetLink
  } else {
    const pdfAnnotationMatch = clean.match(/^(.+?\.pdf)\/(\d{14}-[a-z0-9]{7}|[\w-]+)(?:[?#].*)?$/i)
    if (pdfAnnotationMatch) {
      clean = pdfAnnotationMatch[1]
    }
  }

  // 剥离 query 与 hash 参数
  const isDirectory = clean.endsWith('/')
  clean = clean.split('?')[0].split('#')[0]

  // 剥离开头的 assets/ 或 /data/assets/ 或相对前缀
  clean = clean.replace(/^(?:(?:\.\.\/|\.\/|\/|%2e%2e\/|%2E%2E\/)+|\/data\/)?assets\//i, '')

  // 剥离尾部标点（保留目录的尾斜杠）
  if (!isDirectory) {
    clean = clean.replace(/[),.;:]+$/, '')
  }
  if (!clean) return []

  const names = [clean]
  try {
    const decoded = decodeURIComponent(clean)
    if (decoded && decoded !== clean) {
      names.push(decoded)
    }
  } catch (e) {}

  return names
}

/**
 * 判断链接目标是否为外部链接（协议前缀如 `https:`、`data:`，或协议相对 `//`），
 * 与 {@link normalizeAssetScanLinkDest} 的排除口径一致。
 * 外链 URL 中段出现的 `assets/...` 子串不是本地资源引用。
 */
function isExternalLinkTarget(target: string): boolean {
  return target.startsWith('//') || /^[a-z][a-z0-9+.\-]*:/i.test(target)
}

function extractMarkdownLinkAssets(markdown: string): { assets: string[], maskedMarkdown: string } {
  const assets: string[] = []
  let maskedMarkdown = ''
  let copyFrom = 0
  let searchFrom = 0

  while (searchFrom < markdown.length) {
    const start = markdown.indexOf('](', searchFrom)
    if (start === -1) break

    const assetStart = start + 2
    const end = findMarkdownLinkTargetEnd(markdown, assetStart)
    if (end !== -1) {
      const rawContent = markdown.slice(assetStart, end)
      const rawTarget = stripMarkdownLinkTitle(rawContent)
      const norm = normalizeAssetScanLinkDest(rawTarget)
      let matchedAsset = false
      if (norm) {
        assets.push(norm)
        matchedAsset = true
      } else if (rawTarget.includes('assets/') && !isExternalLinkTarget(rawTarget)) {
        // 兜底仅用于 normalize 拒绝的本地形态（如反斜杠路径）；
        // 外链 URL（协议前缀 / 协议相对）中段的 `assets/...` 不是本地引用，不能提取为资产名
        assets.push(rawTarget)
        matchedAsset = true
      }
      if (matchedAsset) {
        maskedMarkdown += `${markdown.slice(copyFrom, assetStart)} `
        copyFrom = end
      }
      searchFrom = end + 1
    } else {
      searchFrom = assetStart
    }
  }

  maskedMarkdown += markdown.slice(copyFrom)
  return {
    assets,
    maskedMarkdown,
  }
}

/**
 * 定位 Markdown 链接目标的结束位置（即 `](` 之后第一个"未被括号配平"的 `)`）。
 *
 * 不能简单地取"后一个字符是空白/`{`/结尾"的 `)`：思源导出的 Markdown 里，
 * 行内图片后面可以直接跟文字、标点或另一张图片（如 `这是![图](assets/x.png)文字`、`![a](assets/x.png)![b](assets/y.png)`），
 * 这类引用会被整条漏掉。
 *
 * 同时兼容：
 * - 文件名自身包含成对括号（如 `a(1).png`）
 * - 文件名自身包含字面空格（如 `2024xxx 1-2025yyy-1id1h19.webp`）
 * - CommonMark 尖括号包裹目标（如 `<assets/space name.png>`）
 * - 链接目标后跟引号包裹的 title（如 `assets/x.png "title (1)"`）
 */
function findMarkdownLinkTargetEnd(markdown: string, assetStart: number): number {
  let depth = 0
  let inQuote: '"' | "'" | null = null
  let inAngleBracket = markdown[assetStart] === '<'

  for (let i = inAngleBracket ? assetStart + 1 : assetStart; i < markdown.length; i++) {
    const char = markdown[i]

    if (char === '\r' || char === '\n') {
      return -1
    }

    if (inAngleBracket) {
      if (char === '>') {
        inAngleBracket = false
      }
      continue
    }

    if (inQuote) {
      if (char === '\\') {
        i++
      } else if (char === inQuote) {
        inQuote = null
      }
      continue
    }

    if ((char === '"' || char === "'") && i > assetStart && /\s/.test(markdown[i - 1])) {
      inQuote = char
      continue
    }

    if (char === '(') {
      depth++
    } else if (char === ')') {
      if (depth === 0) {
        return i
      }
      depth--
    }
  }

  return -1
}

/**
 * 资源路径合法终止符断言：必须紧跟闭合括号、引号、空白、URL 参数/哈希、属性块、HTML 标签结束、中英文标点或文本结尾。
 * 避免如 `pic.png` 误替换 `pic.png.bak` 或 `pic.png_thumb.jpg` 等具有相同前缀的文件名。
 */
const ASSET_PATH_TERMINATOR = '(?=[)"\'\\s?#{}\\]>，。、；：！？,!;:|/]|$)'

/**
 * 外链 URL 上下文负向环视：`assets/...` 紧跟在 `协议://主机/路径/` 中段时不算本地引用
 * （对齐 {@link normalizeAssetScanLinkDest} 的协议拒绝口径）。
 * 本地根相对路径 `/assets/x.png`、相对路径 `../assets/x.png` 前方均无 `://`，不受影响。
 */
const EXTERNAL_URL_CONTEXT_LOOKBEHIND = '(?<![a-zA-Z][a-zA-Z0-9+.\\-]*://[^\\s"\'()<>]*/)'

/**
 * 构造资源路径匹配正则；替换、计数、限量替换、删除必须共用同一套匹配语义：
 * 终止符断言（同前缀文件名保护）+ 外链上下文排除（外链 URL 中段保护）。
 */
export function buildAssetPathRegex(assetName: string): RegExp {
  return new RegExp(`${EXTERNAL_URL_CONTEXT_LOOKBEHIND}assets/${escapeRegExp(assetName)}${ASSET_PATH_TERMINATOR}`, 'g')
}

export function safeEncodeURIComponent(value: string): string {
  try {
    return encodeURIComponent(value)
  } catch (e) {
    return value
  }
}

/**
 * 构造"文本是否包含某资源引用"的保守判定器（原始名 + URI 编码名）。
 *
 * 检测口径 ⊇ 引用计数口径：子串包含判定会命中外链 URL 中段与同前缀文件名（保守方向，宁可多检测）；
 * 改写精度由 {@link buildAssetPathRegex}（终止符 + 外链上下文排除）单独保证——
 * 检测命中而改写未命中的位置（外链、同前缀文件名）内容不会被改动，
 * 因此调用方在改写后必须以"内容是否实际变化"决定是否落盘。
 */
export function makeAssetInChecker(assetName: string): (text: string) => boolean {
  const encoded = safeEncodeURIComponent(assetName)
  return (text: string) =>
    text.includes(`assets/${assetName}`) || (encoded !== assetName && text.includes(`assets/${encoded}`))
}

/**
 * 从 Markdown 生成纯文本摘要（仅用于引用块的展示兜底）。
 * 引用扫描大 SQL 已裁掉 content 列以减小传输（大库上可省近半流量），
 * 引用详情中显示的块文本由此函数从 markdown 提取。
 */
export function markdownExcerpt(markdown: string, maxLength: number = 80): string {
  if (!markdown) return ''
  const text = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength)}…`
}

export function replaceAssetInMarkdown(markdown: string, oldAssetName: string, newAssetName: string): string {
  let res = markdown
  // 若包含中文或特殊字符，同步支持被 URI 编码过的旧名称替换
  const encodedOld = safeEncodeURIComponent(oldAssetName)
  if (encodedOld !== oldAssetName) {
    res = res.replace(buildAssetPathRegex(encodedOld), `assets/${newAssetName}`)
  }
  return res.replace(buildAssetPathRegex(oldAssetName), `assets/${newAssetName}`)
}

/**
 * 统计文本中某资源的引用处数（原始名 + URI 编码名，与 {@link replaceAssetInMarkdown} 同语义）
 */
export function countAssetOccurrences(text: string, assetName: string): number {
  if (!text || !assetName) return 0

  let count = 0
  const encoded = safeEncodeURIComponent(assetName)
  if (encoded !== assetName) {
    count += (text.match(buildAssetPathRegex(encoded)) || []).length
  }
  count += (text.match(buildAssetPathRegex(assetName)) || []).length
  return count
}

/**
 * 限量替换：只替换前 `limit` 处引用。
 *
 * 用于"目标文本已被用户改动过"时的近似逆向还原：逆向只能按原文中的引用处数
 * 逐个改回，避免把文本里本来就存在的同名引用一并改错（过还原）。
 */
export function replaceAssetInMarkdownLimited(
  markdown: string,
  oldAssetName: string,
  newAssetName: string,
  limit: number,
): string {
  if (!markdown || !oldAssetName || limit <= 0) return markdown

  let remaining = limit
  const replaceUpTo = (text: string, name: string): string => {
    if (remaining <= 0) return text
    return text.replace(buildAssetPathRegex(name), (match) => {
      if (remaining <= 0) return match
      remaining--
      return `assets/${newAssetName}`
    })
  }

  let res = markdown
  const encodedOld = safeEncodeURIComponent(oldAssetName)
  if (encodedOld !== oldAssetName) {
    res = replaceUpTo(res, encodedOld)
  }
  return replaceUpTo(res, oldAssetName)
}

function removeAssetFromMarkdownSingle(markdown: string, assetName: string): string {
  const escapedName = escapeRegExp(assetName)

  // 思源把视频/音频/HTML 块导出为 <video src="assets/x.mp4"></video> 这类标签，
  // 只靠 pathRegex 抹路径会在正文里留下 <video src=""></video> 这样的空播放器。
  // 这里在 src 命中资源时整段移除元素；data-src 只是思源记录的原始文件名，
  // 用 (?<![-\w]) 把它排除在外，删掉原始底图时不应连播放器一起删。
  // 成对标签内部允许存在 fallback 说明文字（如“浏览器不支持播放”）或子元素，整段移除。
  const htmlSrcAttr = `(?<![-\\w])src=["']assets/${escapedName}["']`
  const htmlPairedRegex = new RegExp(
    `<([a-zA-Z][\\w-]*)\\b[^>]*?${htmlSrcAttr}[^>]*>[\\s\\S]*?</\\1>`,
    'g',
  )
  const htmlVoidRegex = new RegExp(`<[a-zA-Z][\\w-]*\\b[^>]*?${htmlSrcAttr}[^>]*/?>`, 'g')

  // 思源 PDF 标注引用形如 <<assets/doc.pdf#annotations=xx "锚文本">>，
  // 资源被删除后整个标注 token 失效，需整段移除，而不是只抹路径留下 <<#...>> 残渣。
  // 同样套用共享终止符断言，避免同前缀 pdf（如 doc.pdf.bak）的标注被误删
  const annotTokenRegex = new RegExp(
    `<<[^>]*assets/${escapedName}${ASSET_PATH_TERMINATOR}[^>]*>>`,
    'g',
  )

  // 锚文本约束（[^\\]]*?）：懒惰通配会跨链接边界回溯，把目标引用前面的无关图片/链接
  // 一并整段吞掉（如删除 pic.png 时 `![a](x.png)![b](assets/pic.png)` 整体消失）。
  // 锚文本不允许越过 `]`，使每处引用独立匹配。
  const imgRegex = new RegExp(`!\\[([^\\]]*?)\\]\\(assets/${escapedName}\\)(\\{.*?\\})?`, 'g')
  const linkRegex = new RegExp(`\\[([^\\]]*?)\\]\\(assets/${escapedName}\\)(\\{.*?\\})?`, 'g')
  // 与替换/计数共用同一套匹配语义：终止符断言 + 外链上下文排除
  const pathRegex = buildAssetPathRegex(assetName)

  return markdown
    .replace(htmlPairedRegex, '')
    .replace(htmlVoidRegex, '')
    .replace(annotTokenRegex, '')
    .replace(imgRegex, '')
    .replace(linkRegex, '')
    .replace(pathRegex, '')
}

export function removeAssetFromMarkdown(markdown: string, assetName: string): string {
  let res = removeAssetFromMarkdownSingle(markdown, assetName)
  const encoded = safeEncodeURIComponent(assetName)
  if (encoded !== assetName) {
    res = removeAssetFromMarkdownSingle(res, encoded)
  }
  return res
}
