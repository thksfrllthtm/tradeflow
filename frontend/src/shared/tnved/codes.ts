// Код ТН ВЭД группами 4-2-3-1, как его пишут: «6116102000» → «6116 10 200 0»; префиксы — по тем же группам:
// «847130» → «8471 30». Уже разбитый код даёт тот же вид. Не цифры или длиннее 10 — без изменений.
// Один форматтер на весь сайт (китайские коды в сверке экспортной через него не идут).
export function formatCode(code: string) {
  const digits = code.trim().replace(/ /g, '')
  if (!/^\d{1,10}$/.test(digits)) return code
  return [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 9), digits.slice(9)].filter(Boolean).join(' ')
}

// Наименование в выгрузке TWS — последние уровни дерева через «🠺»:
// «перчатки, рукавицы и митенки: 🠺 прочие».
export function nameParts(name: string) {
  return name.split('🠺').map((part) => part.trim()).filter(Boolean)
}
