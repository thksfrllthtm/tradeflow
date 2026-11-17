type Value = string | number | undefined | null

// Колонка для вставки в Excel столбцом: по числу на строку, пустая строка — пустая ячейка.
// Без пробелов-разрядов, дробная часть через запятую — так ждёт русский/казахстанский Excel сотрудников.
export const excelColumn = (values: Value[]) =>
  values.map((value) => String(value ?? '').replace(/\s/g, '').replace('.', ',')).join('\n')

// Та же колонка как HTML для Excel: число берётся из x:num (с точкой) при любых разделителях в настройках Excel,
// иначе «1,3272» при запятой-разделителе тысяч становится 13272. Без xmlns:x Excel атрибут игнорирует.
export const excelColumnHtml = (values: Value[]) => {
  const cells = values.map((value) => {
    const number = String(value ?? '').replace(/\s/g, '')
    return /^-?\d+(\.\d+)?$/.test(number) ? `<td x:num="${number}">${number.replace('.', ',')}</td>` : '<td></td>'
  })
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table>${cells.map((cell) => `<tr>${cell}</tr>`).join('')}</table></body></html>`
}

// Колонка кодов для Excel (NTIN «0200…»): ячейка — число, как цены из смет (без зелёной пометки «число сохранено
// как текст»), а ведущий ноль держит числовой формат из нулей по длине кода. Не цифры — текстом как есть.
// ponytail: в ячейке лежит число без ведущего нуля (ноль — в формате); до 15 цифр — точность чисел Excel.
export const excelCodeColumnHtml = (values: Value[]) => {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const cell = (value: Value) => {
    const text = String(value ?? '').trim()
    if (!text) return '<td></td>'
    return /^\d{1,15}$/.test(text) ? `<td x:num="${Number(text)}" style='mso-number-format:"${'0'.repeat(text.length)}"'>${text}</td>`
      : `<td style="mso-number-format:'\\@'">${escape(text)}</td>`
  }
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table>${values.map((value) => `<tr>${cell(value)}</tr>`).join('')}</table></body></html>`
}
