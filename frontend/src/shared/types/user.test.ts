import { describe, expect, it } from 'vitest'
import { canCeramics, canChangeAccess, canEstimate, canExportCheck, canMark, canSeeCodeBase, canTranslate, canUseNCT, canUtilFee, noSections, onlyMarking, onlyShipments, Role, roleLabels, User } from './user'

const as = (role: Role): User => ({ id: 1, name: 'Сотрудник', email: 'user@example.com', role })

describe('canMark', () => {
  it('«Маркировки» — администратору, импортеру, модератору и клиенту', () => {
    expect(canMark(as('admin'))).toBe(true)
    expect(canMark(as('importer'))).toBe(true)
    expect(canMark(as('moderator'))).toBe(true)
    expect(canMark(as('client'))).toBe(true)
    for (const role of ['invoicer', 'translator', 'broker', 'accountant'] as const) expect(canMark(as(role))).toBe(false)
  })
})

describe('canUtilFee', () => {
  it('утильсбор — всем, кроме импортера и клиента', () => {
    expect(canUtilFee(as('importer'))).toBe(false)
    expect(canUtilFee(as('client'))).toBe(false)
    for (const role of ['admin', 'invoicer', 'translator', 'broker', 'accountant'] as const) expect(canUtilFee(as(role))).toBe(true)
  })
})

describe('импортер', () => {
  it('видит базу решений и справочник товаров', () => {
    expect(canSeeCodeBase(as('importer'))).toBe(true)
  })
  it('не видит смет, сверки, керамики, утильсбора, переводчика и NTIN', () => {
    const importer = as('importer')
    expect(canEstimate(importer)).toBe(false)
    expect(canExportCheck(importer)).toBe(false)
    expect(canCeramics(importer)).toBe(false)
    expect(canUtilFee(importer)).toBe(false)
    expect(canTranslate(importer)).toBe(false)
    expect(canUseNCT(importer)).toBe(false)
    expect(roleLabels.importer).toBe('Импортер')
  })
  it('у администратора и инвойсера эти разделы остаются', () => {
    for (const role of ['admin', 'invoicer'] as const) {
      const user = as(role)
      expect([canEstimate(user), canSeeCodeBase(user), canExportCheck(user), canCeramics(user), canUtilFee(user)]).toEqual([true, true, true, true, true])
    }
  })
})

describe('модератор', () => {
  it('работает как инвойсер плюс «Маркировки», без переводчика и NTIN', () => {
    const moderator = as('moderator')
    expect([canEstimate(moderator), canSeeCodeBase(moderator), canExportCheck(moderator), canCeramics(moderator), canUtilFee(moderator), canMark(moderator)]).toEqual([true, true, true, true, true, true])
    expect(canTranslate(moderator)).toBe(false)
    expect(canUseNCT(moderator)).toBe(false)
    expect(roleLabels.moderator).toBe('Модератор')
  })
})

describe('клиент', () => {
  it('видит только «Маркировки»', () => {
    const client = as('client')
    expect(canMark(client)).toBe(true)
    expect([canEstimate(client), canCeramics(client), canSeeCodeBase(client), canUtilFee(client), canExportCheck(client), canTranslate(client), canUseNCT(client)]).toEqual([false, false, false, false, false, false, false])
    expect(onlyMarking(client)).toBe(true)
    expect(roleLabels.client).toBe('Клиент')
  })
  it('у остальных ролей onlyMarking нет', () => {
    for (const role of ['admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'cargo'] as const) expect(onlyMarking(as(role))).toBe(false)
  })
})

describe('доступ поверх роли', () => {
  const withAccess = (role: Role, access: User['access']): User => ({ ...as(role), access })

  it('импортеру выданы сметы и утильсбор — керамика и сверка не открываются', () => {
    const importer = withAccess('importer', { estimates: true, util_fee: true })
    expect([canEstimate(importer), canUtilFee(importer), canCeramics(importer), canExportCheck(importer)]).toEqual([true, true, false, false])
  })
  it('инвойсеру закрыты сметы', () => {
    expect(canEstimate(withAccess('invoicer', { estimates: false }))).toBe(false)
  })
  it('администратору закрыть нельзя, клиенту и карго — добавить', () => {
    expect(canEstimate(withAccess('admin', { estimates: false }))).toBe(true)
    expect(canEstimate(withAccess('client', { estimates: true }))).toBe(false)
    expect(canTranslate(withAccess('cargo', { translator: true }))).toBe(false)
    expect(canEstimate(withAccess('supplier', { estimates: true }))).toBe(false)
  })
  it('без записей — как у роли', () => {
    expect([canEstimate(withAccess('broker', null)), canCeramics(withAccess('broker', {})), canTranslate(as('translator')), canUseNCT(as('accountant'))]).toEqual([true, false, true, true])
  })
  it('менять доступ можно всем, кроме администратора, клиента и карго', () => {
    for (const role of ['admin', 'client', 'cargo', 'supplier'] as const) expect(canChangeAccess(role)).toBe(false)
    for (const role of ['invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator'] as const) expect(canChangeAccess(role)).toBe(true)
  })
})

describe('карго', () => {
  it('не видит ни одного раздела, кроме «Передач»', () => {
    const cargo = as('cargo')
    expect([canMark(cargo), canEstimate(cargo), canCeramics(cargo), canSeeCodeBase(cargo), canUtilFee(cargo), canExportCheck(cargo), canTranslate(cargo), canUseNCT(cargo), onlyMarking(cargo)])
      .toEqual([false, false, false, false, false, false, false, false, false])
    expect(onlyShipments(cargo)).toBe(true)
    expect(roleLabels.cargo).toBe('Логистика')
  })
  it('у остальных ролей onlyShipments нет', () => {
    for (const role of ['admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client'] as const) expect(onlyShipments(as(role))).toBe(false)
  })
})

describe('поставщик', () => {
  it('разделов пока нет: ни один не открыт, записи администратора не действуют', () => {
    const supplier = { ...as('supplier'), access: { estimates: true, util_fee: true, ceramics: true, export_check: true, translator: true, nct: true } }
    expect([canMark(supplier), canEstimate(supplier), canCeramics(supplier), canSeeCodeBase(supplier), canUtilFee(supplier), canExportCheck(supplier), canTranslate(supplier), canUseNCT(supplier), onlyMarking(supplier), onlyShipments(supplier)])
      .toEqual([false, false, false, false, false, false, false, false, false, false])
    expect(noSections(supplier)).toBe(true)
    expect(roleLabels.supplier).toBe('Поставщик')
  })
  it('у остальных ролей noSections нет', () => {
    for (const role of ['admin', 'invoicer', 'translator', 'broker', 'accountant', 'importer', 'moderator', 'client', 'cargo'] as const) expect(noSections(as(role))).toBe(false)
  })
})
