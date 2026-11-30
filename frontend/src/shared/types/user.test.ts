import { describe, expect, it } from 'vitest'
import { canCeramics, canEstimate, canExportCheck, canMark, canSeeCodeBase, canTranslate, canUseNCT, canUtilFee, Role, roleLabels, User } from './user'

const as = (role: Role): User => ({ id: 1, name: 'Сотрудник', email: 'user@example.com', role })

describe('canMark', () => {
  it('«Маркировки» — администратору и маркировщику', () => {
    expect(canMark(as('admin'))).toBe(true)
    expect(canMark(as('marker'))).toBe(true)
    for (const role of ['invoicer', 'translator', 'broker', 'accountant'] as const) expect(canMark(as(role))).toBe(false)
  })
})

describe('canUtilFee', () => {
  it('утильсбор — всем, кроме маркировщика', () => {
    expect(canUtilFee(as('marker'))).toBe(false)
    for (const role of ['admin', 'invoicer', 'translator', 'broker', 'accountant'] as const) expect(canUtilFee(as(role))).toBe(true)
  })
})

describe('маркировщик', () => {
  it('видит базу решений и справочник товаров', () => {
    expect(canSeeCodeBase(as('marker'))).toBe(true)
  })
  it('не видит смет, сверки, керамики, утильсбора, переводчика и NTIN', () => {
    const marker = as('marker')
    expect(canEstimate(marker)).toBe(false)
    expect(canExportCheck(marker)).toBe(false)
    expect(canCeramics(marker)).toBe(false)
    expect(canUtilFee(marker)).toBe(false)
    expect(canTranslate(marker)).toBe(false)
    expect(canUseNCT(marker)).toBe(false)
    expect(roleLabels.marker).toBe('Маркировщик')
  })
  it('у администратора и инвойсера эти разделы остаются', () => {
    for (const role of ['admin', 'invoicer'] as const) {
      const user = as(role)
      expect([canEstimate(user), canSeeCodeBase(user), canExportCheck(user), canCeramics(user), canUtilFee(user)]).toEqual([true, true, true, true, true])
    }
  })
})
