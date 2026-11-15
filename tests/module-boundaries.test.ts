import {
  readdirSync,
  readFileSync,
} from 'node:fs'
import {
  dirname,
  join,
  resolve,
} from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  describe,
  expect,
  it,
} from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '..')
const UTILS_DIR = join(PROJECT_ROOT, 'src', 'utils')
const COMPONENTS_DIR = join(PROJECT_ROOT, 'src', 'components')

/**
 * 匹配指向 Vue 应用根模块的导入（`../main`、`./main`、`@/main`，含 `.ts` 显式后缀变体）。
 * main.ts 会挂载 App.vue，进而牵入整套组件与 tui-image-editor。
 */
const APP_ROOT_IMPORT = /from\s+['"](?:@\/|(?:\.\.?\/)+)main(\.ts)?['"]/

/**
 * 匹配指向应用入口 index 的导入（`../index`、`./index`、`@/index`，含 `.ts` 变体）。
 * index.ts 定义 Plugin 类并导入 AssetsManager.vue——任何层导入它都会拖入全量 UI 运行时。
 */
const APP_INDEX_IMPORT = /from\s+['"](?:@\/|(?:\.\.?\/)+)index(\.ts)?['"]/

/** 匹配指向 siyuan-db 门面的导入（`./siyuan-db`，含深层相对路径变体） */
const SIYUAN_DB_IMPORT = /from\s+['"](?:\.\.?\/)+siyuan-db['"]/

/** asset-model（纯模型层）允许依赖的模块白名单 */
const ASSET_MODEL_ALLOWED_IMPORTS = new Set([
  '../types/reedit',
  '../api',
  './asset-markdown',
])

/**
 * 禁止回 import siyuan-db 门面的模块清单：这些模块位于 siyuan-db 的依赖闭包内
 * （经 asset-model 供 siyuan-db 门面再导出），一旦导入门面即复活三角循环。
 * 新增处于同一闭包层的模块时应加入此清单；更高层模块（如 cleanup-workflow、deduplicate）
 * 经门面消费是预期架构，不受此规则约束。
 */
const SIYUAN_DB_CYCLE_MODULES = [
  'asset-catalog.ts',
  'siyuan-block.ts',
  'attribute-view.ts',
]

function listSourceFiles(dir: string, extensions: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      return listSourceFiles(fullPath, extensions)
    }
    return extensions.some((ext) => entry.name.endsWith(ext)) ? [fullPath] : []
  })
}

function readUtilsFile(fileName: string): string {
  return readFileSync(join(UTILS_DIR, fileName), 'utf8')
}

describe('module boundaries', () => {
  it('keeps src/utils free of imports from the Vue app root (main / index)', () => {
    // src/main.ts 与 src/index.ts 会挂载 App.vue / AssetsManager.vue，
    // 工具模块一旦导入它们，纯逻辑单测就被迫依赖整个 UI 运行时。
    const offenders = listSourceFiles(UTILS_DIR, ['.ts'])
      .filter((file) => {
        const content = readFileSync(file, 'utf8')
        return APP_ROOT_IMPORT.test(content) || APP_INDEX_IMPORT.test(content)
      })
      .map((file) => file.replace(`${PROJECT_ROOT}/`, ''))

    expect(offenders).toEqual([])
  })

  it('keeps src/components free of imports from the app root (main / index)', () => {
    // 组件经 utils（或 plugin-context）获取插件实例与常量；
    // 导入应用根会形成 组件→index→AssetsManager→组件 的依赖环并拖入全量 UI。
    const offenders = listSourceFiles(COMPONENTS_DIR, ['.vue', '.ts'])
      .filter((file) => {
        const content = readFileSync(file, 'utf8')
        return APP_ROOT_IMPORT.test(content) || APP_INDEX_IMPORT.test(content)
      })
      .map((file) => file.replace(`${PROJECT_ROOT}/`, ''))

    expect(offenders).toEqual([])
  })

  it('keeps asset-model free of dependencies on catalog/block/av/db layers', () => {
    // asset-model 是纯领域模型层（类型 + 纯装配 + 基础环境查询）。
    // 它一旦反向依赖上层的 catalog/block/attribute-view/siyuan-db，
    // siyuan-db → asset-catalog → asset-model 的环形导入就会复活。
    const content = readUtilsFile('asset-model.ts')
    const imports = Array.from(content.matchAll(/(?:import|export)\s+(?:type\s+)?(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)?\s*(?:type\s+)?from\s+['"]([^'"]+)['"]/g))
      .map((m) => m[1])
    const offenders = imports.filter((spec) => !ASSET_MODEL_ALLOWED_IMPORTS.has(spec))

    expect(offenders).toEqual([])
  })

  it('breaks the catalog/block/av import cycles via asset-model', () => {
    // 这三个模块曾与 siyuan-db 互相导入形成三角循环。
    // 重构后它们只允许依赖 asset-model，不允许再回头 import siyuan-db 门面。
    for (const fileName of SIYUAN_DB_CYCLE_MODULES) {
      expect(SIYUAN_DB_IMPORT.test(readUtilsFile(fileName)), `${fileName} 不应再导入 ./siyuan-db`).toBe(false)
    }
  })
})
