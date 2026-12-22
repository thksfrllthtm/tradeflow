// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BeforeNavigate, beforeNavigateEvent, navigate, parseRoute, paths, usePathname, useSearch } from './router'

describe('router: склада клиента нет', () => {
  it('старые адреса склада и передач клиента — неизвестные (приложение перенаправит в список заказов)', () => {
    expect(parseRoute('/marking/stock')).toBeNull()
    expect(parseRoute('/marking/stock/7')).toBeNull()
    expect(parseRoute('/marking/stock/transfers')).toBeNull()
  })
})

describe('router: приёмка', () => {
  it('адреса приёмки логиста и импортёра — со строкой запроса', () => {
    expect(paths.acceptance()).toBe('/marking/acceptance')
    expect(paths.acceptance({ status: 'sent' })).toBe('/marking/acceptance?status=sent')
    expect(paths.importerShipments()).toBe('/marking/importer-shipments')
    expect(paths.importerShipments({ status: 'sent' })).toBe('/marking/importer-shipments?status=sent')
  })

  it('разбор; старые страницы логиста — неизвестные адреса', () => {
    expect(parseRoute('/marking/shipments')).toBeNull()
    expect(parseRoute('/marking/cargo-stock')).toBeNull()
    expect(parseRoute('/marking/cargo-stock/7')).toBeNull()
    expect(parseRoute('/marking/cargo-stock/transfers')).toBeNull()
    expect(parseRoute('/marking/acceptance')).toEqual({ page: 'acceptance' })
    expect(parseRoute('/marking/importer-shipments')).toEqual({ page: 'importerShipments' })
    expect(parseRoute('/marking/importer-shipments/3')).toBeNull()
  })
})

describe('router: ввод в оборот и передача клиенту', () => {
  it('адреса страниц и файлов', () => {
    expect(paths.importerStock).toBe('/marking/importer-stock')
    expect(paths.importerStockFile(7)).toBe('/marking/importer-stock/7')
    expect(paths.importerHandover).toBe('/marking/importer-handover')
    expect(paths.importerHandoverFile(7)).toBe('/marking/importer-handover/7')
  })

  it('разбор', () => {
    expect(parseRoute('/marking/importer-stock')).toEqual({ page: 'importerStock', fileId: null })
    expect(parseRoute('/marking/importer-stock/7/')).toEqual({ page: 'importerStock', fileId: 7 })
    expect(parseRoute('/marking/importer-handover')).toEqual({ page: 'importerHandover', fileId: null })
    expect(parseRoute('/marking/importer-handover/7')).toEqual({ page: 'importerHandover', fileId: 7 })
    expect(parseRoute('/marking/importer-stock/x')).toBeNull()
    expect(parseRoute('/marking/importer-handover/7/transfers')).toBeNull()
  })
})

describe('router: отмена перехода', () => {
  it('событие перед переходом отменено — адрес и история прежние; тот же путь — события нет; без отмены — переход', () => {
    window.history.replaceState(null, '', '/marking/12')
    const length = window.history.length
    const changed = vi.fn()
    const before = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener('tradeflow-navigate', changed)
    window.addEventListener(beforeNavigateEvent, before)

    navigate('/marking/12')
    expect(before).not.toHaveBeenCalled()

    navigate('/marking')
    expect(before).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe('/marking/12')
    expect(window.history.length).toBe(length)
    expect(changed).not.toHaveBeenCalled()

    window.removeEventListener(beforeNavigateEvent, before)
    navigate('/marking')
    expect(window.location.pathname).toBe('/marking')
    expect(changed).toHaveBeenCalledTimes(1)
    window.removeEventListener('tradeflow-navigate', changed)
  })
})

describe('router: «Назад/Вперёд» браузера', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  // Слушатель ставится при загрузке модуля — роутер загружается заново с подставным window.navigation.
  async function load() {
    vi.resetModules()
    const traverseTo = vi.fn(() => ({ committed: Promise.reject(new Error('прерван')), finished: Promise.reject(new Error('прерван')) }))
    const navigation = Object.assign(new EventTarget(), { traverseTo })
    vi.stubGlobal('navigation', navigation)
    await import('./router')
    window.history.replaceState(null, '', '/marking/12')
    const traverse = ({ type = 'traverse', path = '/marking', cancelable = true, sameDocument = true } = {}) => {
      const event = Object.assign(new Event('navigate', { cancelable }), { navigationType: type, destination: { url: window.location.origin + path, key: 'k1', sameDocument } })
      navigation.dispatchEvent(event)
      return event.defaultPrevented
    }
    return { traverse, traverseTo }
  }

  it('страница не пускает — переход отменён, proceed повторяет его по ключу записи истории; страница пускает — не отменён', async () => {
    const { traverse, traverseTo } = await load()
    expect(traverse()).toBe(false)

    const before = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener(beforeNavigateEvent, before)
    try {
      expect(traverse()).toBe(true)
      expect(before).toHaveBeenCalledTimes(1)
      expect(traverseTo).not.toHaveBeenCalled()
      // Отклонённые committed и finished не остаются необработанными — иначе vitest уронил бы прогон.
      ;(before.mock.calls[0][0] as BeforeNavigate).detail.proceed()
      expect(traverseTo).toHaveBeenCalledExactlyOnceWith('k1')
    } finally { window.removeEventListener(beforeNavigateEvent, before) }
  })

  it('не спрашивает: обычный переход, неотменяемый, уход с сайта, тот же путь с другой строкой запроса', async () => {
    const { traverse } = await load()
    const before = vi.fn((event: Event) => event.preventDefault())
    window.addEventListener(beforeNavigateEvent, before)
    try {
      expect([traverse({ type: 'push' }), traverse({ cancelable: false }), traverse({ sameDocument: false }), traverse({ path: '/marking/12?bill=3' })])
        .toEqual([false, false, false, false])
      expect(before).not.toHaveBeenCalled()
    } finally { window.removeEventListener(beforeNavigateEvent, before) }
  })
})

describe('router: строка запроса', () => {
  it('без search — как раньше: тот же путь с другой строкой запроса — ничего (с /x?a=1 на /x адрес не меняется)', () => {
    window.history.replaceState(null, '', '/decisions?status=pending')
    const length = window.history.length
    const changed = vi.fn()
    window.addEventListener('tradeflow-navigate', changed)

    navigate('/decisions')
    navigate('/decisions', { replace: true })
    expect(window.location.pathname + window.location.search).toBe('/decisions?status=pending')
    expect(window.history.length).toBe(length)
    expect(changed).not.toHaveBeenCalled()

    navigate('/marking')
    expect(window.location.pathname + window.location.search).toBe('/marking')
    expect(changed).toHaveBeenCalledTimes(1)
    window.removeEventListener('tradeflow-navigate', changed)
  })

  it('с search — смена одной строки запроса — переход (replace — без новой записи истории), тот же адрес — ничего', () => {
    window.history.replaceState(null, '', '/marking/importer-shipments?status=sent')
    const length = window.history.length
    const changed = vi.fn()
    window.addEventListener('tradeflow-navigate', changed)

    navigate('/marking/importer-shipments?status=rejected', { replace: true, search: true })
    expect(window.location.pathname + window.location.search).toBe('/marking/importer-shipments?status=rejected')
    expect(window.history.length).toBe(length)
    expect(changed).toHaveBeenCalledTimes(1)

    navigate('/marking/importer-shipments?status=rejected', { search: true })
    expect(changed).toHaveBeenCalledTimes(1)

    navigate('/marking/importer-shipments', { search: true })
    expect(window.location.search).toBe('')
    expect(window.history.length).toBe(length + 1)
    window.removeEventListener('tradeflow-navigate', changed)
  })

  it('useSearch и usePathname следуют за navigate и кнопками «назад/вперёд»', () => {
    window.history.replaceState(null, '', '/marking/importer-shipments?id=4')
    const { result } = renderHook(() => ({ search: useSearch(), pathname: usePathname() }))
    expect(result.current).toEqual({ search: '?id=4', pathname: '/marking/importer-shipments' })

    act(() => navigate('/marking/importer-shipments?id=5&status=rejected', { replace: true, search: true }))
    expect(result.current).toEqual({ search: '?id=5&status=rejected', pathname: '/marking/importer-shipments' })

    act(() => {
      window.history.replaceState(null, '', '/marking/importer-stock')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(result.current).toEqual({ search: '', pathname: '/marking/importer-stock' })
  })
})
