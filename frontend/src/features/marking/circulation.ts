import type { CirculationDetails } from './importerStockApi'
import { cellLines } from './ruleFill'
import type { RowRule, ShipmentInput } from './shipmentsApi'
import { stockKey } from './stock/stockModel'

// Окно «Ввести в оборот» (CirculateDialog) без React: из чего состоит форма, что подставляется само, что ещё не заполнено.

// Строка накладной, коды которой (count) вводят в оборот: no — её номер в таблице накладной, rule — ответы правила маркировок.
export type CirculationLine = ShipmentInput & { no: number; brand: string; article: string; name: string; color: string; sizes: string; rule?: RowRule }
// Строка таблицы «Товары»: часть строки накладной со своим кодом ТН ВЭД; id — ключ правок. № товара в ДТ — как введён.
export type GoodsRow = { id: string; fileId: number; sourceRow: number; sizes: string; tnved: string; declarationItem: string; originCountry: string }

// Год — 20ГГ, как на сервере: «26» в поле даты браузер отдаёт как 0026.
const DATE = /^20\d{2}-\d{2}-\d{2}$/
const COUNTRY = /^[A-Z]{2}$/
const CUSTOMS = /^\d{5,8}$/

// Код таможенного органа и дата регистрации из номера ДТ «код/ДДММГГ/порядковый»; номер не такой или даты нет в календаре — null.
export function declarationParts(number: string): { customsCode: string; registeredAt: string } | null {
  const found = number.trim().match(/^(\d{5,8})\/(\d{2})(\d{2})(\d{2})\/\d{7}$/)
  if (!found) return null
  const [, customsCode, day, month, year] = found
  const registeredAt = `20${year}-${month}-${day}`
  const date = new Date(registeredAt)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(registeredAt) ? { customsCode, registeredAt } : null
}

// Строки таблицы для строки накладной — по частям «размеры: код» правила («?» — пустой код); кодов нет — одна, пустая.
// id — строка и номер части: правка, сделанная до того, как пришли строки заказа с правилом, остаётся у первой части.
export function goodsRows(line: CirculationLine): GoodsRow[] {
  const parts = cellLines(line.rule?.tnved ?? '').map(({ size, code }) => ({ sizes: size, tnved: code }))
  return (parts.length > 0 ? parts : [{ sizes: '', tnved: '' }]).map((part, index) => ({
    id: `${stockKey(line)}|${index}`, fileId: line.fileId, sourceRow: line.sourceRow, ...part, declarationItem: '', originCountry: 'CN',
  }))
}

// Документ соответствия строк: fromRule — поля взяты из правила (нет — документ вписан вручную или его нет, поля пустые);
// conflict — у строк разные документы, одним вводом в оборот их не оформить.
export function rowsDocument(lines: CirculationLine[]): { document: CirculationDetails['document']; fromRule: boolean; conflict: boolean } {
  const parts = lines.find((line) => line.rule?.parts)?.rule?.parts
  return {
    document: { kind: parts?.kind || 'Сертификат', number: parts?.number ?? '', issuedAt: parts?.from ?? '' },
    fromRule: parts !== undefined,
    conflict: new Set(lines.map((line) => (line.rule?.document ?? '').trim())).size > 1,
  }
}

// Форма — в том виде, в каком уходит на сервер: без лишних пробелов, страны заглавными, № товара числом (не число — 0).
export function circulationDetails(declaration: CirculationDetails['declaration'], document: CirculationDetails['document'], goods: GoodsRow[]): CirculationDetails {
  const country = (code: string) => code.trim().toUpperCase()
  return {
    declaration: { ...declaration, number: declaration.number.trim(), customsCode: declaration.customsCode.trim(), exportCountry: country(declaration.exportCountry), packageCode: declaration.packageCode.trim() },
    document: { ...document, number: document.number.trim() },
    goods: goods.map(({ fileId, sourceRow, sizes, tnved, declarationItem, originCountry }) => ({
      fileId, sourceRow, sizes, tnved: tnved.replace(/\s/g, ''), declarationItem: /^\d{1,3}$/.test(declarationItem.trim()) ? Number(declarationItem) : 0, originCountry: country(originCountry),
    })),
  }
}

// Что осталось заполнить или исправить — по порядку окна, каждое один раз; правила — те же, что у сервера. conflict — документы
// разные: их полей в окне нет.
export function missingFields({ declaration, document, goods }: CirculationDetails, conflict = false): string[] {
  const checks: [string, boolean][] = [
    ['номер ДТ', /^\d{5,8}\/\d{6}\/\d{7}$/.test(declaration.number)],
    ['дата регистрации', DATE.test(declaration.registeredAt)],
    ['код таможенного органа', CUSTOMS.test(declaration.customsCode)],
    ['дата и время решения', /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(declaration.decidedAt)],
    ['страна экспорта', COUNTRY.test(declaration.exportCountry)],
    ['номер документа соответствия', conflict || document.number !== ''],
    ['дата выдачи документа', conflict || DATE.test(document.issuedAt)],
    ['ТН ВЭД', goods.every((row) => /^\d{10}$/.test(row.tnved))],
    ['№ товара в ДТ', goods.every((row) => row.declarationItem >= 1)],
    ['страна происхождения', goods.every((row) => COUNTRY.test(row.originCountry))],
  ]
  return checks.flatMap(([label, ok]) => ok ? [] : [label])
}

const regionNames = new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' })
// Название страны по коду: «CN» → «Китай»; код не распознан — пусто.
export function countryName(code: string): string {
  try { return regionNames.of(code) ?? '' } catch { return '' }
}
