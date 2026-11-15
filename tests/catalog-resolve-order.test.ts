import {
  describe,
  expect,
  it,
} from 'vitest'
import { resolveCatalogPipelineFromEntries } from '../src/utils/catalog-resolve'

/**
 * 装配段序回归（SM-P1-04）：1.2 伴生保活必须晚于 1.3/1.3.1（AI 会话、画布全局引用）。
 * 母体 PDF 仅被画布引用时，伴生文件 .pdf.sya 必须继承引用，不得成为"未引用"清理候选。
 */

function makeFile(name: string, size = 100) {
  return {
    name,
    size,
    updated: 1700000000000,
    isDir: false,
  }
}

describe('catalog 装配段序：伴生文件保活晚于画布/AI 引用挂载', () => {
  it('母体 PDF 仅被画布引用时，.pdf.sya 伴生文件继承引用（不被判未引用）', () => {
    const canvasRef = {
      id: 'canvas-node-1',
      root_id: 'canvas-doc-1',
      box: '',
      content: 'canvas:paper.pdf',
      markdown: '',
      path: '/storage/petal/siyuan-canvas/paper.syncanvas',
      readablePath: '画布',
    }

    const inventory = resolveCatalogPipelineFromEntries(
      [makeFile('paper.pdf'), makeFile('paper.pdf.sya', 50)],
      [], // 无文档块引用
      [],
      [],
      new Map(),
      [],
      new Map(),
      new Set(),
      new Map([['paper.pdf', [canvasRef]]]),
    )

    const sya = inventory.allAssets.find((a) => a.name === 'paper.pdf.sya')
    expect(sya).toBeDefined()
    // 段序修复前：1.2 早于 1.3.1 执行，母体 docCount 仍为 0，伴生拿不到引用
    expect(sya!.references.length).toBeGreaterThan(0)
    expect(sya!.docCount).toBeGreaterThan(0)
    expect(sya!.isCompanion).toBe(true)
  })

  it('母体 PDF 无任何引用时，.pdf.sya 伴生文件不保活（维持既有未引用判定）', () => {
    const inventory = resolveCatalogPipelineFromEntries(
      [makeFile('orphan.pdf'), makeFile('orphan.pdf.sya', 50)],
      [],
      [],
      [],
      new Map(),
      [],
      new Map(),
      new Set(),
      new Map(),
    )

    const sya = inventory.allAssets.find((a) => a.name === 'orphan.pdf.sya')
    expect(sya).toBeDefined()
    expect(sya!.docCount).toBe(0)
    expect(sya!.isCompanion).toBe(true)
  })
})
