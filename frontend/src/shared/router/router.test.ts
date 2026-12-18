// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { navigate, parseRoute, paths, usePathname, useSearch } from './router'

describe('router: склада клиента нет', () => {
  it('старые адреса склада и передач клиента — неизвестные (приложение перенаправит в список заказов)', () => {
    expect(parseRoute('/marking/stock')).toBeNull()
    expect(parseRoute('/marking/stock/7')).toBeNull()
    expect(parseRoute('/marking/stock/transfers')).toBeNull()
  })
})

describe('router: склад карго и передачи импортёру', () => {
  it('адреса: склад, файл, передачи импортёрам и от карго — со строкой запроса', () => {
    expect(paths.cargoStock).toBe('/marking/cargo-stock')
    expect(paths.cargoStockFile(7)).toBe('/marking/cargo-stock/7')
    expect(paths.cargoTransfers()).toBe('/marking/cargo-stock/transfers')
    expect(paths.cargoTransfers({ id: 3, status: 'rejected' })).toBe('/marking/cargo-stock/transfers?id=3&status=rejected')
    expect(paths.importerShipments()).toBe('/marking/importer-shipments')
    expect(paths.importerShipments({ status: 'sent' })).toBe('/marking/importer-shipments?status=sent')
  })

  it('разбор', () => {
    expect(parseRoute('/marking/cargo-stock')).toEqual({ page: 'cargoStock', fileId: null })
    expect(parseRoute('/marking/cargo-stock/7')).toEqual({ page: 'cargoStock', fileId: 7 })
    expect(parseRoute('/marking/cargo-stock/transfers')).toEqual({ page: 'cargoTransfers' })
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
    window.history.replaceState(null, '', '/marking/cargo-stock/transfers?status=sent')
    const length = window.history.length
    const changed = vi.fn()
    window.addEventListener('tradeflow-navigate', changed)

    navigate('/marking/cargo-stock/transfers?status=rejected', { replace: true, search: true })
    expect(window.location.pathname + window.location.search).toBe('/marking/cargo-stock/transfers?status=rejected')
    expect(window.history.length).toBe(length)
    expect(changed).toHaveBeenCalledTimes(1)

    navigate('/marking/cargo-stock/transfers?status=rejected', { search: true })
    expect(changed).toHaveBeenCalledTimes(1)

    navigate('/marking/cargo-stock/transfers', { search: true })
    expect(window.location.search).toBe('')
    expect(window.history.length).toBe(length + 1)
    window.removeEventListener('tradeflow-navigate', changed)
  })

  it('useSearch и usePathname следуют за navigate и кнопками «назад/вперёд»', () => {
    window.history.replaceState(null, '', '/marking/cargo-stock/transfers?id=4')
    const { result } = renderHook(() => ({ search: useSearch(), pathname: usePathname() }))
    expect(result.current).toEqual({ search: '?id=4', pathname: '/marking/cargo-stock/transfers' })

    act(() => navigate('/marking/cargo-stock/transfers?id=5&status=rejected', { replace: true, search: true }))
    expect(result.current).toEqual({ search: '?id=5&status=rejected', pathname: '/marking/cargo-stock/transfers' })

    act(() => {
      window.history.replaceState(null, '', '/marking/cargo-stock')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(result.current).toEqual({ search: '', pathname: '/marking/cargo-stock' })
  })
})
