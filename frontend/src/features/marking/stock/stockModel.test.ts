import { describe, expect, it } from 'vitest'
import { ReturnedCodes } from '../importerShipmentsApi'
import { ShipmentItem } from '../shipmentsApi'
import { cargoLabel, codesText, filesText, importerLabel, itemCountText, missingText, returnedText, rowsText, stockKey } from './stockModel'

it('ключ строки — «fileId:sourceRow»', () => {
  expect(stockKey({ fileId: 4, sourceRow: 12 })).toBe('4:12')
})

describe('подписи с окончаниями', () => {
  it.each([[0, '0 кодов', '0 файлов', '0 строк'], [1, '1 код', '1 файл', '1 строка'], [2, '2 кода', '2 файла', '2 строки'], [5, '5 кодов', '5 файлов', '5 строк'],
    [11, '11 кодов', '11 файлов', '11 строк'], [12, '12 кодов', '12 файлов', '12 строк'], [14, '14 кодов', '14 файлов', '14 строк'],
    [21, '21 код', '21 файл', '21 строка'], [111, '111 кодов', '111 файлов', '111 строк'], [1234, '1 234 кода', '1 234 файла', '1 234 строки']])('%i', (count, codes, files, rows) => {
    expect([codesText(count), filesText(count), rowsText(count)]).toEqual([codes, files, rows])
  })

  it('удалённые карго и импортёр — «Имя (удалён)»', () => {
    expect(importerLabel({ importerName: 'ТОО Импорт', importerDeleted: true })).toBe('ТОО Импорт (удалён)')
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: true })).toBe('Хоргос Карго (удалён)')
    expect(cargoLabel({ cargoName: 'Хоргос Карго', cargoDeleted: false })).toBe('Хоргос Карго')
  })
})

describe('returnedText', () => {
  const returned = (extra: Partial<ReturnedCodes>): ReturnedCodes => ({ boxes: null, count: 12, note: 'Не приехала', bySystem: false, at: '2026-12-17T09:00:00Z', ...extra })

  it.each([
    ['коробки известны', { boxes: ['15271-009', '15271-010'] }, 'Импортёр не получил: 15271-009, 15271-010. Причина: «Не приехала»'],
    ['коробок нет (null)', {}, 'Импортёр вернул 12 кодов. Причина: «Не приехала»'],
    ['коробок нет (пусто)', { boxes: [], count: 1 }, 'Импортёр вернул 1 код. Причина: «Не приехала»'],
    ['причина пустая', { note: '  ' }, 'Импортёр вернул 12 кодов.'],
    ['система', { bySystem: true, note: ' Импортёр удалён ' }, 'Отклонила система: Импортёр удалён'],
    ['система без причины', { bySystem: true, note: '' }, 'Отклонила система'],
  ])('%s', (_, extra, text) => {
    expect(returnedText(returned(extra))).toBe(text)
  })

  it('вернул клиент', () => {
    expect(returnedText(returned({}), 'Клиент')).toBe('Клиент вернул 12 кодов. Причина: «Не приехала»')
    expect(returnedText(returned({ boxes: ['15271-009'] }), 'Клиент')).toBe('Клиент не получил: 15271-009. Причина: «Не приехала»')
  })
})

describe('приехало не всё: itemCountText и missingText', () => {
  const item = (extra: Partial<ShipmentItem>): ShipmentItem => ({ fileId: 1, fileName: 'заказ.xlsx', sourceRow: 2, name: 'Кеды', article: '', sizes: '', count: 120, ...extra })

  it('приехало всё — просто число, пояснения нет', () => {
    for (const one of [item({}), item({ missing: 0, missingBoxes: [], note: 'Брак' })]) expect([itemCountText(one), missingText(one)]).toEqual(['120', ''])
  })

  it('недостача — «принято из отправленных», коробки и причина; коробки не известны — сколько кодов; без причины — без неё', () => {
    const boxes = item({ missing: 12, missingBoxes: ['15271-009', '15271-010'], note: ' Не приехала ' })
    expect([itemCountText(boxes), missingText(boxes)]).toEqual(['108 из 120', 'Приехало не всё: нет 15271-009, 15271-010. Причина: «Не приехала»'])
    expect(missingText(item({ missing: 21 }))).toBe('Приехало не всё: нет 21 кода.')
    expect(missingText(item({ missing: 12, missingBoxes: [] }))).toBe('Приехало не всё: нет 12 кодов.')
  })
})
