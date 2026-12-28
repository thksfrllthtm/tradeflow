import { describe, expect, it } from 'vitest'
import { groupIssue, groupNtin, groupState, issueText, mixedOktru, rowIssue, rowState } from './BatchTable'
import type { NctRow } from './nctApi'

const row = (id: number, patch: Partial<NctRow> = {}): NctRow => ({
  id, sourceRow: id, source: { name: 'Отбойный молоток', hsCode: '', manufacturer: '' },
  fields: { oktru: 'X', name_ru: 'Отбойный молоток', name_kk: '', short_name_ru: '', country: 'Китай', measure_unit: 'Штука', quantity: '796', tnved: '8467298509', a4282e5d: '', gtin: '' },
  oktruCandidates: [], oktruState: 'done', oktruConfirmed: true, oktruName: '', requestId: null, status: 'draft', ntin: '', productUrl: '',
  statusDetail: {}, duplicates: [], error: '', updatedAt: '', ...patch,
})
const remark = (attributeCode: string, comment: string): Partial<NctRow> =>
  ({ status: 'underRevision', requestId: 1, statusDetail: { revisionDetails: [{ attributeCode, value: '', comment }] } })

describe('rowState и groupState', () => {
  it('шаг строки: ошибка → NTIN → в НКТ → готов → проверить', () => {
    expect(rowState(row(1, { error: 'нет связи' }))).toBe('action')
    expect(rowState(row(1, { status: 'completed', ntin: '02', requestId: 5 }))).toBe('done')
    expect(rowState(row(1, { status: 'onModeration', requestId: 5 }))).toBe('nkt')
    expect(rowState(row(1))).toBe('ready')
    expect(rowState(row(1, { oktruConfirmed: false }))).toBe('check')
  })

  it('группа — самый важный статус строк', () => {
    const ok = row(1, { status: 'completed', ntin: '02', requestId: 5 })
    expect(groupState([ok, row(2, { status: 'onModeration', requestId: 6 }), row(3)])).toBe('nkt')
    expect(groupState([ok, row(2, { oktruConfirmed: false }), row(3, remark('oktru', 'Не тот ОКТРУ'))])).toBe('action')
    expect(groupState([ok, ok])).toBe('done')
  })

  it('готов к публикации — ждёт сотрудника, не НКТ; в группе — после «Нужно действие», перед «Проверить ОКТРУ»', () => {
    const publish = row(2, { status: 'readyToPublish', requestId: 6 })
    expect(rowState(publish)).toBe('publish')
    expect(groupNtin([row(1, { ntin: 'A' }), publish])).toBeNull()
    expect(groupState([row(1, { status: 'onModeration', requestId: 5 }), publish, row(3, { oktruConfirmed: false })])).toBe('publish')
    expect(groupState([publish, row(3, { error: 'нет связи' })])).toBe('action')
  })
})

describe('mixedOktru', () => {
  it('разные ОКТРУ в группе — у строк свой; одинаковые — общий', () => {
    expect(mixedOktru([row(1), row(2), row(3, { oktruConfirmed: false })])).toBe(false)
    expect(mixedOktru([row(1), row(2, { fields: { ...row(2).fields, oktru: 'Y' } })])).toBe(true)
  })
})

describe('groupNtin', () => {
  it('все с NTIN — число кодов; есть в НКТ — ждём ответ с числом заявок; иначе пусто', () => {
    expect(groupNtin([row(1, { ntin: 'A' }), row(2, { ntin: 'B' })])).toEqual({ kind: 'codes', count: 2 })
    expect(groupNtin([row(1, { ntin: 'A' }), row(2, { status: 'onModeration', requestId: 7 }), row(3, { status: 'accepted', requestId: 8 })]))
      .toEqual({ kind: 'waiting', count: 2 })
    expect(groupNtin([row(1, { ntin: 'A' }), row(2)])).toBeNull()
  })
})

describe('rowIssue и issueText', () => {
  it('замечание модератора — первое, строчной после двоеточия; у группы — число заявок', () => {
    const issue = rowIssue(row(1, remark('8a3f', 'Не заполнен обязательный атрибут «Энергия удара, Дж».')))!
    expect(issue).toMatchObject({ kind: 'remark', code: '8a3f' })
    expect(issueText(issue)).toBe('НКТ вернул заявку: не заполнен обязательный атрибут «Энергия удара, Дж».')
    expect(issueText(issue, 2)).toBe('НКТ вернул 2 заявки: не заполнен обязательный атрибут «Энергия удара, Дж».')
    expect(issueText(rowIssue(row(1, remark('tnved', 'ТН ВЭД не совпадает')))!)).toBe('НКТ вернул заявку: ТН ВЭД не совпадает')
  })

  it('похожие карточки — самая похожая', () => {
    const duplicates = [
      { orderNumber: 1, name: 'Лобзик', brand: '', gtin: '', ntin: '0200454411100', similarity: 70 },
      { orderNumber: 2, name: 'Лобзик электрический ', brand: '', gtin: '', ntin: '0200454411209', similarity: 86.4 },
    ]
    const issue = rowIssue(row(1, { status: 'underRevision', requestId: 1, duplicates }))!
    expect(issue).toMatchObject({ kind: 'duplicate', total: 2, duplicate: { ntin: '0200454411209' } })
    expect(issueText(issue)).toBe('НКТ нашёл похожую карточку 0200454411209 «Лобзик электрический» (86%). Возьмите её NTIN или подтвердите, что это другой товар.')
  })

  it('прочее: ошибка отправки, отказ, отозвано; без ошибки — null', () => {
    expect(issueText(rowIssue(row(1, { error: 'НКТ не отвечает' }))!)).toBe('Ошибка отправки: НКТ не отвечает')
    expect(issueText(rowIssue(row(1, { status: 'rejected', requestId: 1, statusDetail: { reason: 'Дубль карточки' } }))!)).toBe('НКТ отклонил заявку: дубль карточки')
    expect(issueText(rowIssue(row(1, { status: 'cancelled', requestId: 1 }))!)).toBe('Заявка отозвана: поправьте поля и отправьте снова.')
    expect(rowIssue(row(1))).toBeNull()
  })
})

describe('groupIssue', () => {
  it('одна и та же ошибка у строк группы — одним блоком с числом строк', () => {
    const same = remark('8a3f', 'Не заполнен атрибут')
    expect(groupIssue([row(1, same), row(2, same), row(3)])).toMatchObject({ row: { id: 1 }, count: 2, issue: { kind: 'remark' } })
  })

  it('разные ошибки и похожие карточки — у своих строк', () => {
    expect(groupIssue([row(1, remark('8a3f', 'А')), row(2, remark('8a3f', 'Б'))])).toBeNull()
    const duplicates = [{ orderNumber: 1, name: 'Лобзик', brand: '', gtin: '', ntin: '02', similarity: 80 }]
    expect(groupIssue([row(1, { status: 'underRevision', requestId: 1, duplicates })])).toBeNull()
    expect(groupIssue([row(1), row(2)])).toBeNull()
  })
})
