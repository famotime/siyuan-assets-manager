// @vitest-environment jsdom
import {
  describe,
  expect,
  it,
} from 'vitest'
import {
  computeSuperBlockLayoutPositions,
  extractSuperBlockImages,
  findOutermostSuperBlock,
} from '../src/utils/superblock-images'

describe('superblock-images', () => {
  it('findOutermostSuperBlock 应穿透嵌套超级块返回最外层超级块', () => {
    document.body.innerHTML = `
      <div class="protyle-wysiwyg">
        <div id="outer" data-type="NodeSuperBlock" data-sb-layout="col" data-node-id="sb-outer">
          <div id="inner" data-type="NodeSuperBlock" data-sb-layout="row" data-node-id="sb-inner">
            <div data-type="NodeParagraph" data-node-id="p-1">
              <span data-type="img" class="img"><img id="target-img" src="assets/a.png" /></span>
            </div>
          </div>
        </div>
        <div id="plain-p" data-type="NodeParagraph" data-node-id="p-plain">
          <span data-type="img" class="img"><img id="plain-img" src="assets/b.png" /></span>
        </div>
      </div>
    `
    const targetImg = document.getElementById('target-img')
    const plainImg = document.getElementById('plain-img')

    expect(findOutermostSuperBlock(targetImg)?.id).toBe('outer')
    expect(findOutermostSuperBlock(plainImg)).toBeNull()
  })

  it('extractSuperBlockImages 应提取最外层超级块内的本地与外链图片及布局树', () => {
    document.body.innerHTML = `
      <div id="outer" data-type="NodeSuperBlock" data-sb-layout="col" data-node-id="sb-1">
        <div data-type="NodeParagraph" data-node-id="p-1">
          <span data-type="img" class="img"><img data-src="assets/first.png" /></span>
        </div>
        <div id="inner" data-type="NodeSuperBlock" data-sb-layout="row" data-node-id="sb-2">
          <div data-type="NodeParagraph" data-node-id="p-2">
            <span data-type="img" class="img"><img src="https://example.com/pic2.jpg" /></span>
          </div>
          <div data-type="NodeParagraph" data-node-id="p-3">
            <span data-type="img" class="img"><img src="assets/third.webp" /></span>
          </div>
        </div>
      </div>
    `
    const outer = document.getElementById('outer') as HTMLElement
    const result = extractSuperBlockImages(outer)

    expect(result).not.toBeNull()
    expect(result!.superBlockId).toBe('sb-1')
    expect(result!.images).toHaveLength(3)
    expect(result!.images[0]).toMatchObject({
      name: 'first.png',
      sourceType: 'asset',
      sourcePath: 'assets/first.png',
      assetName: 'first.png',
    })
    expect(result!.images[1]).toMatchObject({
      name: 'pic2.jpg',
      sourceType: 'external',
      sourcePath: 'https://example.com/pic2.jpg',
    })
    expect(result!.images[2]).toMatchObject({
      name: 'third.webp',
      sourceType: 'asset',
      sourcePath: 'assets/third.webp',
      assetName: 'third.webp',
    })

    const sizeMap = new Map([
      [result!.images[0].key, {
        width: 200,
        height: 100,
      }],
      [result!.images[1].key, {
        width: 100,
        height: 150,
      }],
      [result!.images[2].key, {
        width: 120,
        height: 50,
      }],
    ])

    // 内层 row 宽=max(100,120)=120, 高=150+50=200
    // 外层 col 宽=200+120=320, 高=max(100,200)=200
    const layout = computeSuperBlockLayoutPositions(result!.layoutTree, sizeMap)
    expect(layout.artboardWidth).toBe(320)
    expect(layout.artboardHeight).toBe(200)
    expect(layout.placements).toHaveLength(3)

    // 第一张在左列垂直居中：x=[0,200], y=[50,150] -> center (100, 100)
    expect(layout.placements[0]).toMatchObject({
      left: 100,
      top: 100,
      width: 200,
      height: 100,
    })
    // 第二张在右列上方水平居中：x=200+(120-100)/2=210, centerX=260; y=[0,150], centerY=75
    expect(layout.placements[1]).toMatchObject({
      left: 260,
      top: 75,
      width: 100,
      height: 150,
    })
    // 第三张在右列下方水平居中：x=200, centerX=260; y=[150,200], centerY=175
    expect(layout.placements[2]).toMatchObject({
      left: 260,
      top: 175,
      width: 120,
      height: 50,
    })
  })

  it('超级块内少于 2 张有效图片时应返回 null', () => {
    document.body.innerHTML = `
      <div id="single" data-type="NodeSuperBlock" data-sb-layout="row" data-node-id="sb-single">
        <div data-type="NodeParagraph" data-node-id="p-1">
          <span data-type="img" class="img"><img src="assets/only-one.png" /></span>
        </div>
      </div>
    `
    const single = document.getElementById('single') as HTMLElement
    expect(extractSuperBlockImages(single)).toBeNull()
  })
})
