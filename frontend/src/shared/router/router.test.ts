// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BeforeNavigate, beforeNavigateEvent, idOf, isOldImporterPath, navigate, parseRoute, paths, usePathname, useRefresh, useRefreshKey, useSearch } from './router'

describe('router: склада клиента нет', () => {
  it('старые адреса склада и передач клиента — неизвестные (приложение перенаправит в список заказов)', () => {
    expect(parseRoute('/marking/stock')).toBeNull()
    expect(parseRoute('/marking/stock/7')).toBeNull()
    expect(parseRoute('/marking/stock/transfers')).toBeNull()
  })
})

describe('router: перчатки', () => {
  it.each([[paths.gloves, null], [paths.glovesNew, 'new'], [paths.glovesBatch(12), 12], ['/gloves/12/', 12]])('%s — партия %s', (path, batch) => {
    expect(parseRoute(path)).toEqual({ page: 'gloves', batch })
  })

  it('не число и не new — неизвестный адрес', () => {
    expect(parseRoute('/gloves/abc')).toBeNull()
  })
})

describe('router: приёмка', () => {
  it('адреса приёмки логиста и импортёра — со строкой запроса', () => {
    expect(paths.acceptance()).toBe('/marking/acceptance')
    expect(paths.acceptance({ status: 'sent' })).toBe('/marking/acceptance?status=sent')
    expect(paths.importerShipments()).toBe('/marking/importer-shipments')
    expect(paths.importerShipments({ id: 5, place: 'take', q: '7', page: 2 })).toBe('/marking/importer-shipments?id=5&place=take&q=7&page=2')
    expect(paths.importerShipments({ place: '', page: 1 })).toBe('/marking/importer-shipments')
  })

  it('«Приёмка» отключённого импортёра для администратора — ?importer= первым, вместе с накладной, местом, поиском и страницей', () => {
    expect(paths.importerShipments({ importer: 5 })).toBe('/marking/importer-shipments?importer=5')
    expect(paths.importerShipments({ importer: 5, id: 7 })).toBe('/marking/importer-shipments?importer=5&id=7')
    expect(paths.importerShipments({ importer: 5, id: 7, place: 'take', q: '7', page: 2 })).toBe('/marking/importer-shipments?importer=5&id=7&place=take&q=7&page=2')
    expect(paths.importerShipments({ importer: undefined, id: 7 })).toBe('/marking/importer-shipments?id=7')
  })

  it.each([
    ['?importer=5', 5], ['?id=7&importer=12', 12], ['?importer=0', 0],
    ['', null], ['?id=5', null], ['?importer=', null], ['?importer=abc', null], ['?importer=5a', null], ['?importer=-5', null], ['?importer=1.5', null], ['?importer=%205', null],
  ])('idOf: importer из «%s» — %s', (search, value) => {
    expect(idOf(new URLSearchParams(search), 'importer')).toBe(value)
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

describe('router: склад маркировок', () => {
  it('страница склада и удалённый заказ; номер — по-прежнему заказ, прочее — неизвестный адрес', () => {
    expect(parseRoute(paths.markingWarehouse)).toEqual({ page: 'markingWarehouse' })
    expect(parseRoute(paths.markingDeleted(7))).toEqual({ page: 'markingDeleted', deletedId: 7 })
    expect(parseRoute('/marking/12')).toEqual({ page: 'marking', fileId: 12 })
    expect(parseRoute('/marking/warehouse/deleted')).toBeNull()
    expect(parseRoute('/marking/warehouse/deleted/x')).toBeNull()
  })
})

describe('router: убранные страницы импортёра', () => {
  it('ввод в оборот и передача клиенту (и файлы) — список заказов; прочее под ними — неизвестный адрес', () => {
    for (const path of ['/marking/importer-stock', '/marking/importer-stock/7/', '/marking/importer-handover', '/marking/importer-handover/7']) {
      expect(parseRoute(path)).toEqual({ page: 'marking', fileId: null })
      expect(isOldImporterPath(path)).toBe(true)
    }
    expect(parseRoute('/marking/importer-stock/x')).toBeNull()
    expect(parseRoute('/marking/importer-handover/7/transfers')).toBeNull()
    expect(isOldImporterPath('/marking/importer-shipments')).toBe(false)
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

  it('refresh — тот же адрес открывается заново: ключ страницы растёт, записи истории нет; страница может отменить', () => {
    window.history.replaceState(null, '', '/marking/importer-shipments?id=4')
    const length = window.history.length
    const { result } = renderHook(() => useRefreshKey())
    const before = result.current

    act(() => navigate('/marking/importer-shipments?id=4', { search: true }))
    expect(result.current).toBe(before)

    act(() => navigate('/marking/importer-shipments?id=4', { search: true, refresh: true }))
    expect(result.current).not.toBe(before)
    expect(window.history.length).toBe(length)

    // Другой адрес с refresh — обычный переход, и страница тоже открывается с нуля.
    const second = result.current
    act(() => navigate('/marking/importer-shipments?id=9', { search: true, refresh: true }))
    expect(window.location.search).toBe('?id=9')
    expect(window.history.length).toBe(length + 1)
    expect(result.current).not.toBe(second)

    // Страницу спрашивают и при том же адресе, с пометкой refresh: с несохранённым она держит переход, пока не сохранит, —
    // иначе её тут же прочитали бы с сервера без последней правки.
    const third = result.current
    const asked: unknown[] = []
    const stay = (event: Event) => { asked.push((event as BeforeNavigate).detail.refresh); event.preventDefault() }
    window.addEventListener(beforeNavigateEvent, stay)
    act(() => navigate('/marking/importer-shipments?id=9', { search: true, refresh: true }))
    window.removeEventListener(beforeNavigateEvent, stay)
    expect(asked).toEqual([true])
    expect(result.current).toBe(third)
  })

  it('useRefresh: страница перечитывает данные при refresh, но не при первом показе и не при обычном переходе', () => {
    window.history.replaceState(null, '', '/marking')
    const reload = vi.fn()
    renderHook(() => useRefresh(reload))
    expect(reload).not.toHaveBeenCalled()

    act(() => navigate('/marking?scope=all', { search: true }))
    expect(reload).not.toHaveBeenCalled()

    act(() => navigate('/marking?scope=all', { search: true, refresh: true }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('useSearch и usePathname следуют за navigate и кнопками «назад/вперёд»', () => {
    window.history.replaceState(null, '', '/marking/importer-shipments?id=4')
    const { result } = renderHook(() => ({ search: useSearch(), pathname: usePathname() }))
    expect(result.current).toEqual({ search: '?id=4', pathname: '/marking/importer-shipments' })

    act(() => navigate('/marking/importer-shipments?id=5&status=rejected', { replace: true, search: true }))
    expect(result.current).toEqual({ search: '?id=5&status=rejected', pathname: '/marking/importer-shipments' })

    act(() => {
      window.history.replaceState(null, '', '/marking/acceptance')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(result.current).toEqual({ search: '', pathname: '/marking/acceptance' })
  })
})
