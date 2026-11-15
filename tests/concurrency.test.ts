import {
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  createWriteQueue,
  mapWithConcurrency,
  normalizeConcurrency,
} from '../src/utils/concurrency'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('normalizeConcurrency', () => {
  it('falls back for illegal limits and floors valid ones', () => {
    expect(normalizeConcurrency(undefined, 8)).toBe(8)
    expect(normalizeConcurrency(Number.NaN, 8)).toBe(8)
    expect(normalizeConcurrency(0, 8)).toBe(8)
    expect(normalizeConcurrency(-3, 8)).toBe(8)
    expect(normalizeConcurrency(Infinity, 8)).toBe(8)
    expect(normalizeConcurrency(3.7, 8)).toBe(3)
    expect(normalizeConcurrency(1, 8)).toBe(1)
  })
})

describe('mapWithConcurrency', () => {
  it('preserves input order even when workers resolve out of order', async () => {
    const items = [40, 10, 30, 20]
    const result = await mapWithConcurrency(items, 4, async (ms) => {
      await sleep(ms)
      return ms
    })
    expect(result).toEqual([40, 10, 30, 20])
  })

  it('never exceeds the in-flight limit', async () => {
    let inFlight = 0
    let peak = 0
    const items = Array.from({ length: 20 }, (_, i) => i)

    await mapWithConcurrency(items, 3, async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await sleep(5)
      inFlight--
      return null
    })

    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
  })

  it('stops starting new items once aborted', async () => {
    const abortSignal = { aborted: false }
    const started: number[] = []
    const items = Array.from({ length: 50 }, (_, i) => i)

    await mapWithConcurrency(items, 2, async (i) => {
      started.push(i)
      if (i === 1) abortSignal.aborted = true
      await sleep(2)
      return i
    }, { abortSignal })

    expect(started.length).toBeLessThan(items.length)
  })

  it('reports monotonic progress ending at items.length', async () => {
    const seen: number[] = []
    const items = Array.from({ length: 12 }, (_, i) => i)

    await mapWithConcurrency(items, 3, async (i) => i, {
      onProgress: (done) => seen.push(done),
    })

    expect(seen.length).toBe(12)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThan(seen[i - 1])
    }
    expect(seen[seen.length - 1]).toBe(12)
  })

  it('routes worker errors to onError and keeps the pool running', async () => {
    const onError = vi.fn()
    const items = [1, 2, 3, 4]

    const result = await mapWithConcurrency(items, 2, async (i) => {
      if (i % 2 === 0) throw new Error(`boom-${i}`)
      return i * 10
    }, { onError })

    expect(result).toEqual([10, undefined, 30, undefined])
    expect(onError).toHaveBeenCalledTimes(2)
    expect((onError.mock.calls[0][0] as Error).message).toMatch(/^boom-/)
  })

  it('returns an empty array for empty input without invoking the worker', async () => {
    const worker = vi.fn()
    const result = await mapWithConcurrency([], 4, worker as any)
    expect(result).toEqual([])
    expect(worker).not.toHaveBeenCalled()
  })
})
describe('createWriteQueue', () => {
  it('提交的任务按调用顺序串行执行', async () => {
    const serializeWrite = createWriteQueue()
    const order: number[] = []

    const p1 = serializeWrite(async () => {
      await new Promise((r) => setTimeout(r, 30))
      order.push(1)
    })
    const p2 = serializeWrite(async () => {
      order.push(2)
    })
    const p3 = serializeWrite(async () => {
      order.push(3)
    })

    await Promise.all([p1, p2, p3])
    expect(order).toEqual([1, 2, 3])
  })

  it('单个任务失败不阻断后续任务', async () => {
    const serializeWrite = createWriteQueue()
    const executed: string[] = []

    const failing = serializeWrite(async () => {
      executed.push('failing')
      throw new Error('write boom')
    })
    const following = serializeWrite(async () => {
      executed.push('following')
      return 'ok'
    })

    await expect(failing).rejects.toThrow('write boom')
    await expect(following).resolves.toBe('ok')
    expect(executed).toEqual(['failing', 'following'])
  })

  it('错误任务之后队列仍保持可继续提交（链不断裂）', async () => {
    const serializeWrite = createWriteQueue()
    const boom = serializeWrite(async () => {
      throw new Error('boom-1')
    })
    await expect(boom).rejects.toThrow('boom-1')
    // 失败后再提交 100 个任务全部正常执行
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => serializeWrite(async () => i)),
    )
    expect(results).toEqual(Array.from({ length: 100 }, (_, i) => i))
  })
})
