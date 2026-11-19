import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pruneDrafts, setDraftItem } from './draftStorage'

let store: Map<string, string>

beforeEach(() => {
  store = new Map()
  globalThis.localStorage = {
    get length() { return store.size },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  } as Storage
})

const draftKeys = (id: number) => ['params', 'items', 'result', 'file'].map((name) => `tradeflow.gloves-copy.${name}.${id}`).concat(`tradeflow.review-check.${id}`)

describe('draft storage cleanup', () => {
  it('removes copies of other estimates without unsaved edits', () => {
    for (const id of [1, 2, 3]) draftKeys(id).forEach((key) => store.set(key, 'x'))
    store.set('tradeflow.gloves-copy.localUpdatedAt.2', '1')
    store.set('utilFee.mode', 'table')

    expect(pruneDrafts(1)).toBe(5)
    expect([...store.keys()].sort()).toEqual([...draftKeys(1), ...draftKeys(2), 'tradeflow.gloves-copy.localUpdatedAt.2', 'utilFee.mode'].sort())
  })

  it('frees space and retries when storage is full', () => {
    draftKeys(3).forEach((key) => store.set(key, 'x'))
    const original = localStorage.setItem
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new DOMException('quota', 'QuotaExceededError') }).mockImplementation(original)

    setDraftItem('tradeflow.gloves-copy.params.1', 'p', 1)

    expect(store.get('tradeflow.gloves-copy.params.1')).toBe('p')
    expect(draftKeys(3).some((key) => store.has(key))).toBe(false)
  })

  it('passes the error on when cleanup did not help', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
    expect(() => setDraftItem('tradeflow.gloves-copy.params.1', 'p', 1)).toThrow('quota')
  })
})
