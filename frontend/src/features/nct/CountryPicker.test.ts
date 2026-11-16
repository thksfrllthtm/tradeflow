import { describe, expect, it } from 'vitest'
import { countryLabel, countryOptions } from './CountryPicker'

const countries = [{ code: 'AQ', name: 'АНТАРКТИДА' }, { code: 'AU', name: 'АВСТРАЛИЯ' }, { code: 'AR', name: 'АРГЕНТИНА' }, { code: 'CN', name: 'КИТАЙ' }, { code: 'KZ', name: 'КАЗАХСТАН' }]

describe('countryOptions', () => {
  it('Китай первым, остальные по порядку справочника', () => {
    expect(countryOptions(countries, '').map((item) => item.code)).toEqual(['CN', 'AQ', 'AU', 'AR', 'KZ'])
  })
  it('поиск по части названия без регистра и по коду с начала: сначала начинается с запроса; Китай — только если подходит', () => {
    expect(countryOptions(countries, 'ар').map((item) => item.code)).toEqual(['AR', 'AQ'])
    expect(countryOptions(countries, 'ки').map((item) => item.code)).toEqual(['CN'])
    expect(countryOptions(countries, 'k').map((item) => item.code)).toEqual(['KZ'])
    expect(countryOptions(countries, 'ай').map((item) => item.code)).toEqual(['CN'])
  })
})

describe('countryLabel', () => {
  it('заглавные справочника — обычным написанием, союзы строчными; обычное написание не трогает', () => {
    expect(countryLabel('КИТАЙ')).toBe('Китай')
    expect(countryLabel('АНТИГУА И БАРБУДА')).toBe('Антигуа и Барбуда')
    expect(countryLabel('ГВИНЕЯ-БИСАУ')).toBe('Гвинея-Бисау')
    expect(countryLabel('Китай')).toBe('Китай')
  })
})
