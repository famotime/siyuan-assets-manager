import {
  describe,
  expect,
  it,
} from 'vitest'
import {
  countAssetOccurrences,
  extractAssetNamesFromMarkdown,
  removeAssetFromMarkdown,
  replaceAssetInMarkdown,
  replaceAssetInMarkdownLimited,
} from '../src/utils/asset-markdown'

describe('asset markdown helpers', () => {
  it('extracts unique asset names from markdown references', () => {
    const markdown = [
      '![one](assets/a.png)',
      '[download](assets/docs/report.pdf)',
      'plain assets/a.png',
      '![query](assets/photo.jpg?x=1)',
      '![special](assets/a+b(1).png)',
      '![with-title](assets/titled.png "image title")',
      '![with-single-title](assets/single.png \'single title\')',
      '![encoded](assets/%E6%B5%8B%E8%AF%95%E5%9B%BE%E7%89%87.png)',
    ].join('\n')

    expect(extractAssetNamesFromMarkdown(markdown)).toEqual([
      'a.png',
      'docs/report.pdf',
      'photo.jpg',
      'a+b(1).png',
      'titled.png',
      'single.png',
      '%E6%B5%8B%E8%AF%95%E5%9B%BE%E7%89%87.png',
      '测试图片.png',
    ])
  })

  it('extracts references whose closing paren is not followed by whitespace', () => {
    expect(extractAssetNamesFromMarkdown('这是![截图](assets/inline.png)说明文字')).toEqual(['inline.png'])
    expect(extractAssetNamesFromMarkdown('![img](assets/period.png)。')).toEqual(['period.png'])
    expect(extractAssetNamesFromMarkdown('![img](assets/bold.png)**加粗**')).toEqual(['bold.png'])
    expect(extractAssetNamesFromMarkdown('![img](assets/comma.png),接着是文字')).toEqual(['comma.png'])
  })

  it('extracts every reference when images are adjacent without a separator', () => {
    expect(extractAssetNamesFromMarkdown('![a](assets/first.png)![b](assets/second.png)')).toEqual([
      'first.png',
      'second.png',
    ])
  })

  it('extracts the image that is wrapped in a link', () => {
    expect(extractAssetNamesFromMarkdown('[![a](assets/wrapped.png)](https://example.com)')).toEqual([
      'wrapped.png',
    ])
  })

  it('keeps bracketed file names that are followed by text', () => {
    expect(extractAssetNamesFromMarkdown('![img](assets/%E5%B1%8F%E5%B9%95(1).png)后面')).toEqual([
      '%E5%B1%8F%E5%B9%95(1).png',
      '屏幕(1).png',
    ])
  })

  it('extracts quoted attribute paths whose names contain apostrophes or brackets', () => {
    expect(extractAssetNamesFromMarkdown('<img src="assets/it\'s.png" />')).toEqual(["it's.png"])
    expect(extractAssetNamesFromMarkdown('<video src="assets/take[1].mp4"></video>')).toEqual([
      'take[1].mp4',
    ])
    expect(extractAssetNamesFromMarkdown("<audio src='assets/clip.mp3'></audio>")).toEqual([
      'clip.mp3',
    ])
  })

  it('replaces encoded and decoded asset names gracefully', () => {
    const markdown = '![img](assets/%E6%B5%8B%E8%AF%95.png) and ![plain](assets/测试.png)'
    expect(replaceAssetInMarkdown(markdown, '测试.png', 'new.png')).toBe(
      '![img](assets/new.png) and ![plain](assets/new.png)',
    )
  })

  it('replaces asset names that contain regexp special characters', () => {
    const markdown = '![img](assets/a+b(1).png) and assets/a+b(1).png'

    expect(replaceAssetInMarkdown(markdown, 'a+b(1).png', 'renamed.png')).toBe(
      '![img](assets/renamed.png) and assets/renamed.png',
    )
  })

  it('removes image, link, and plain path references for an asset', () => {
    const markdown = [
      'before ![alt](assets/a+b(1).png){width="10"} after',
      '[file](assets/a+b(1).png)',
      'plain assets/a+b(1).png',
    ].join('\n')

    expect(removeAssetFromMarkdown(markdown, 'a+b(1).png')).toBe([
      'before  after',
      '',
      'plain ',
    ].join('\n'))
  })

  it('removes the whole HTML element that embeds the asset via src', () => {
    expect(
      removeAssetFromMarkdown('<video controls="controls" src="assets/movie.mp4"></video>', 'movie.mp4'),
    ).toBe('')
    expect(
      removeAssetFromMarkdown('<audio controls="controls" src="assets/song.mp3"></audio>', 'song.mp3'),
    ).toBe('')
    expect(removeAssetFromMarkdown('<img src="assets/pic.png" />', 'pic.png')).toBe('')
  })

  it('removes the whole PDF annotation token referencing the asset without touching others', () => {
    const markdown = [
      'before <<assets/doc.pdf#annotations="abc" "锚文本">> after',
      'keep <<assets/other.pdf#x "保留">>',
    ].join('\n')
    const result = removeAssetFromMarkdown(markdown, 'doc.pdf')
    expect(result).toBe([
      'before  after',
      'keep <<assets/other.pdf#x "保留">>',
    ].join('\n'))
  })

  it('keeps the element when only data-src points at the removed asset', () => {
    // data-src 只是思源记录的原始文件名，删掉它不应该连整个播放器一起移除
    const markdown = '<video src="assets/movie.mp4" data-src="assets/orig.mp4"></video>'
    expect(removeAssetFromMarkdown(markdown, 'orig.mp4')).toBe(
      '<video src="assets/movie.mp4" data-src=""></video>',
    )
  })

  it('does not replace assets whose names merely start with the target as a prefix', () => {
    const markdown = '![img](assets/pic.png) and ![bak](assets/pic.png.bak) and assets/pic.png_thumb.jpg'
    expect(replaceAssetInMarkdown(markdown, 'pic.png', 'new_pic.png')).toBe(
      '![img](assets/new_pic.png) and ![bak](assets/pic.png.bak) and assets/pic.png_thumb.jpg',
    )
  })

  it('removes paired HTML elements even when they contain fallback text or multiline content', () => {
    const markdown = [
      '<video controls="controls" src="assets/movie.mp4">您的浏览器不支持播放该视频</video>',
      '<video controls src="assets/movie.mp4">',
      '  <span>不支持视频</span>',
      '</video>',
    ].join('\n')

    expect(removeAssetFromMarkdown(markdown, 'movie.mp4').trim()).toBe('')
  })

  it('extracts parent PDF asset name from PDF annotation references', () => {
    const markdown = [
      '<span data-type="file-annotation-ref" data-id="assets/my-guide.pdf/20240101000000-abcdefg">标注文本</span>',
      '<<assets/manual.pdf/20240101000001-bcdefgh "annotation">>',
      '<span data-type="file-annotation-ref" data-id="assets/with_params.pdf/20240101000002-cdefghi?box=2021">锚点</span>',
    ].join('\n')

    expect(extractAssetNamesFromMarkdown(markdown)).toEqual([
      'my-guide.pdf',
      'with_params.pdf',
      'manual.pdf',
    ])
  })

  it('extracts title image and CSS url references with or without quotes and with HTML entities', () => {
    const markdown = [
      'title-img="background-image: url(&quot;assets/cover_img.png&quot;)"',
      'style="background-image: url(assets/cover_noquote.jpg)"',
      'style="background-image: url(\'/data/assets/cover_data.png\')"',
    ].join('\n')

    expect(extractAssetNamesFromMarkdown(markdown)).toEqual([
      'cover_img.png',
      'cover_noquote.jpg',
      'cover_data.png',
    ])
  })

  it('replaces PDF asset name in annotation references while keeping the annotation id subpath', () => {
    const markdown = '<span data-type="file-annotation-ref" data-id="assets/old_book.pdf/20240101-123456">批注</span>'
    expect(replaceAssetInMarkdown(markdown, 'old_book.pdf', 'new_book.pdf')).toBe(
      '<span data-type="file-annotation-ref" data-id="assets/new_book.pdf/20240101-123456">批注</span>',
    )
  })

  it('counts occurrences with the same reference semantics as replacement', () => {
    const markdown = '![a](assets/keep.png) 文字 ![b](assets/keep.png)'
    expect(countAssetOccurrences(markdown, 'keep.png')).toBe(2)
    // 前缀相同但不同文件不计入
    expect(countAssetOccurrences('![c](assets/keep.png.bak)', 'keep.png')).toBe(0)
    expect(countAssetOccurrences('', 'keep.png')).toBe(0)
  })

  it('counts URI encoded occurrences for non-ascii asset names', () => {
    const name = '图片 一.png'
    const markdown = `![a](assets/${encodeURIComponent(name)}) ![b](assets/${name})`
    expect(countAssetOccurrences(markdown, name)).toBe(2)
  })

  it('replaces at most the requested number of occurrences', () => {
    const markdown = '![a](assets/keep.png) ![b](assets/keep.png) ![c](assets/keep.png)'
    expect(replaceAssetInMarkdownLimited(markdown, 'keep.png', 'dup.png', 2)).toBe(
      '![a](assets/dup.png) ![b](assets/dup.png) ![c](assets/keep.png)',
    )
    // limit 为 0 或负数时不改动
    expect(replaceAssetInMarkdownLimited(markdown, 'keep.png', 'dup.png', 0)).toBe(markdown)
    // limit 超过实际出现次数时全部替换
    expect(replaceAssetInMarkdownLimited(markdown, 'keep.png', 'dup.png', 99)).toBe(
      '![a](assets/dup.png) ![b](assets/dup.png) ![c](assets/dup.png)',
    )
  })

  it('limits replacement across both raw and URI encoded forms', () => {
    const name = '图片 一.png'
    const markdown = `![a](assets/${encodeURIComponent(name)}) ![b](assets/${name})`
    // 与正向替换一致：先处理 URI 编码形态，再处理原始名形态，总量受 limit 约束
    expect(replaceAssetInMarkdownLimited(markdown, name, 'dup.png', 1)).toBe(
      `![a](assets/dup.png) ![b](assets/${name})`,
    )
  })

  it('normalizes asset link dests matching SiYuan official normalizeAssetScanLinkDest rules', async () => {
    const { normalizeAssetScanLinkDest } = await import('../src/utils/asset-markdown')
    const cases = [
      {
        input: '/assets/a.png?x=1#part',
        want: 'assets/a.png?x=1#part',
      },
      {
        input: '../assets/sub/../a.png',
        want: 'assets/a.png',
      },
      {
        input: '%2e%2e/assets/a.png',
        want: 'assets/a.png',
      },
      {
        input: 'assets/%2e%2e/a.png',
        want: '',
      },
      {
        input: 'assets/../a.png',
        want: '',
      },
      {
        input: '//assets/a.png',
        want: '',
      },
      {
        input: 'https://example.com/assets/a.png',
        want: '',
      },
      {
        input: 'data:assets/a.png',
        want: '',
      },
      {
        input: '..\\assets/a.png',
        want: '',
      },
      {
        input: './assets/folder/',
        want: 'assets/folder/',
      },
      {
        input: './assets/a%23b.png#part',
        want: 'assets/a%23b.png#part',
      },
      {
        input: '../assets/100%.png',
        want: 'assets/100%.png',
      },
    ]
    for (const {
      input,
      want,
    } of cases) {
      expect(normalizeAssetScanLinkDest(input)).toBe(want)
    }
  })

  it('splits file annotation refs matching SiYuan official SplitFileAnnotationRef rules', async () => {
    const { splitFileAnnotationRef } = await import('../src/utils/asset-markdown')
    const id = '20260912000000-abcdefg'
    const validAssets = [
      'assets/a.pdf',
      'assets/文档.PDF',
      'assets/folder/a%20b.pdf',
      'assets/a-20260912000001-abcdefg.pdf',
      '/assets/document.pdf',
    ]
    const suffixes = [
      '',
      '?box=20260912000001-hijklmn&dataPath=/docs/a.sy',
      '?dataPath=%2Fa%20b.sy#view',
    ]

    for (const asset of validAssets) {
      for (const suffix of suffixes) {
        const ref = `${asset}/${id}${suffix}`
        const result = splitFileAnnotationRef(ref)
        expect(result).not.toBeNull()
        expect(result?.assetLink).toBe(asset + suffix)
        expect(result?.annotationId).toBe(id)
      }
    }

    const invalidRefs = [
      '',
      'assets/a.pdf',
      `assets/a.txt/${id}`,
      'assets/a.pdf/not-an-id',
      `assets/a.pdf/${id}/extra`,
    ]
    for (const ref of invalidRefs) {
      expect(splitFileAnnotationRef(ref)).toBeNull()
    }
  })

  it('extracts asset names with varied relative and root path prefixes', () => {
    const markdown = [
      '![root](/assets/root_image.png)',
      '![rel](./assets/rel_image.png)',
      '![parent](../assets/parent_image.png)',
      '![grandparent](../../assets/grand_image.png)',
      '![encoded](%2e%2e/assets/encoded_dot.png)',
      '<img src="../assets/html_parent.png" />',
      '<video poster="./assets/poster.jpg" src="/assets/movie.mp4"></video>',
      '<<../assets/manual.pdf/20260912000000-abcdefg?box=2021 "annotation">>',
      'title-img="background-image: url(&quot;../assets/cover.png&quot;)"',
    ].join('\n')

    const extracted = extractAssetNamesFromMarkdown(markdown)
    expect(extracted).toContain('root_image.png')
    expect(extracted).toContain('rel_image.png')
    expect(extracted).toContain('parent_image.png')
    expect(extracted).toContain('grand_image.png')
    expect(extracted).toContain('encoded_dot.png')
    expect(extracted).toContain('html_parent.png')
    expect(extracted).toContain('poster.jpg')
    expect(extracted).toContain('movie.mp4')
    expect(extracted).toContain('manual.pdf')
    expect(extracted).toContain('cover.png')
  })
})

// RF-001：引用匹配口径统一。外链 URL（协议前缀）中的 `assets/...` 中段不是本地引用，
// 同前缀文件名（.bak / _thumb）必须与 replace 侧一样受终止符断言保护。
describe('external URL boundary and prefix safety', () => {
  it('keeps same-prefix file names intact when removing an asset (align with replace side)', () => {
    const markdown = '![bak](assets/pic.png.bak) 与 ![thumb](assets/pic.png_thumb.jpg)'
    expect(removeAssetFromMarkdown(markdown, 'pic.png')).toBe(markdown)
  })

  it('keeps the PDF annotation token of a same-prefix pdf when removing an asset', () => {
    const markdown = '<<assets/doc.pdf.bak#annotations=20260101120000-abcdefg "锚">>'
    expect(removeAssetFromMarkdown(markdown, 'doc.pdf')).toBe(markdown)
  })

  it('still removes exact references when same-prefix names exist alongside', () => {
    const markdown = '![bak](assets/pic.png.bak) ![img](assets/pic.png)'
    expect(removeAssetFromMarkdown(markdown, 'pic.png')).toBe('![bak](assets/pic.png.bak) ')
  })

  it('does not swallow an unrelated image adjacent to the removed reference', () => {
    expect(removeAssetFromMarkdown('![a](x.png)![b](assets/pic.png)', 'pic.png')).toBe('![a](x.png)')
    expect(removeAssetFromMarkdown('![a](x.png) 后文 ![b](assets/pic.png)', 'pic.png')).toBe('![a](x.png) 后文 ')
  })

  it('does not swallow an unrelated link adjacent to the removed reference', () => {
    expect(removeAssetFromMarkdown('[text](x.png)[b](assets/pic.png)', 'pic.png')).toBe('[text](x.png)')
  })

  it('does not rewrite an external URL in markdown links on replace', () => {
    const markdown = '![x](https://cdn.example.com/assets/foo.png)'
    expect(replaceAssetInMarkdown(markdown, 'foo.png', 'bar.png')).toBe(markdown)
  })

  it('does not strip an external URL segment in bare text on remove', () => {
    const markdown = '参考 https://cdn.example.com/assets/foo.png 说明'
    expect(removeAssetFromMarkdown(markdown, 'foo.png')).toBe(markdown)
  })

  it('does not count an external URL as an occurrence', () => {
    const markdown = '![x](https://cdn.example.com/assets/foo.png)'
    expect(countAssetOccurrences(markdown, 'foo.png')).toBe(0)
  })

  it('still replaces and counts the local reference in a mixed text with an external URL', () => {
    const markdown = '见 https://cdn.example.com/assets/foo.png 和 ![t](assets/foo.png)'
    expect(replaceAssetInMarkdown(markdown, 'foo.png', 'bar.png')).toBe(
      '见 https://cdn.example.com/assets/foo.png 和 ![t](assets/bar.png)',
    )
    expect(countAssetOccurrences(markdown, 'foo.png')).toBe(1)
  })

  it('does not extract an external URL markdown target as an asset name', () => {
    const extracted = extractAssetNamesFromMarkdown('![x](https://cdn.example.com/assets/foo.png)')
    expect(extracted).toEqual([])
  })

  it('does not extract a protocol-relative URL target as an asset name', () => {
    const extracted = extractAssetNamesFromMarkdown('![x](//cdn.example.com/assets/foo.png)')
    expect(extracted).toEqual([])
  })

  it('keeps encoded local references working after the external URL boundary fix', () => {
    const markdown = '![img](assets/%E4%B8%AD%E6%96%87.png)'
    expect(replaceAssetInMarkdown(markdown, '中文.png', 'bar.png')).toBe('![img](assets/bar.png)')
    expect(removeAssetFromMarkdown(markdown, '中文.png')).toBe('')
    expect(countAssetOccurrences(markdown, '中文.png')).toBe(1)
  })
})

describe('asset filenames containing literal spaces', () => {
  const spacedName = '2024xxx 1-2025yyy-1id1h19.webp'

  it('extracts full filenames with literal spaces across markdown, HTML, IAL, AV JSON, CSS, and PDF annotations', () => {
    expect(extractAssetNamesFromMarkdown(`![img](assets/${spacedName})`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`![img](assets/${spacedName} "my title")`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`![img](assets/${spacedName} "title (with paren)")`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`![img](assets/${spacedName} 'single title')`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`![img](<assets/${spacedName}>)`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`![img](<assets/${spacedName}> "my title")`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`<img src="assets/${spacedName}" />`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`{: custom-data-assets="assets/${spacedName}"}`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`{"content":"assets/${spacedName}","type":"image"}`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`style="background-image: url(\\"assets/${spacedName}\\")"`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`style='background-image: url("assets/${spacedName}")'`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`style="background-image: url(assets/${spacedName})"`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown(`title-img="background-image: url(&quot;assets/${spacedName}&quot;)"`)).toEqual([spacedName])
    expect(extractAssetNamesFromMarkdown('<<assets/my doc 1.pdf/20240101000000-abcdefg "anchor">>')).toEqual(['my doc 1.pdf'])
  })

  it('keeps percent-encoded spaces, apostrophes, commas, and parenthesized suffixes intact', () => {
    expect(extractAssetNamesFromMarkdown('![img](assets/2024xxx%201-2025yyy-1id1h19.webp)')).toEqual([
      '2024xxx%201-2025yyy-1id1h19.webp',
      spacedName,
    ])
    expect(extractAssetNamesFromMarkdown('![img](assets/it\'s a file.png)')).toEqual(["it's a file.png"])
    expect(extractAssetNamesFromMarkdown('![img](assets/report (1).png)')).toEqual(['report (1).png'])
    expect(extractAssetNamesFromMarkdown('{: custom-data-assets="assets/my file, v1.png"}')).toEqual(['my file, v1.png'])
  })

  it('splits multi-value asset list attributes without breaking spaced filenames', () => {
    expect(extractAssetNamesFromMarkdown('{: custom-data-assets-list="assets/a.png assets/b.png,assets/c.png"}')).toEqual([
      'a.png',
      'b.png',
      'c.png',
    ])
    expect(extractAssetNamesFromMarkdown('{: custom-data-assets-list="assets/space 1.png assets/space 2.png"}')).toEqual([
      'space 1.png',
      'space 2.png',
    ])
  })

  it('does not leak broken markdown links across lines when scanning bare paths', () => {
    expect(extractAssetNamesFromMarkdown('![broken](assets/a.png\nplain assets/b.png')).toEqual([
      'b.png',
    ])
  })

  it('counts, replaces, and removes filenames with literal spaces', () => {
    const md = `![img](assets/${spacedName})`
    expect(countAssetOccurrences(md, spacedName)).toBe(1)
    expect(replaceAssetInMarkdown(md, spacedName, 'new.webp')).toBe('![img](assets/new.webp)')
    expect(removeAssetFromMarkdown(md, spacedName)).toBe('')
  })
})
