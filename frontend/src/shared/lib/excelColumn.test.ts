import { describe, expect, it } from 'vitest'
import { excelTextColumnHtml } from './excelColumn'

describe('excelTextColumnHtml', () => {
  it('ячейки текстовые — Excel не отрежет ведущий ноль NTIN; пустая строка остаётся пустой ячейкой', () => {
    const html = excelTextColumnHtml(['0200453754639', '', '<b>'])
    expect(html).toContain(`<td style="mso-number-format:'\\@'">0200453754639</td>`)
    expect(html.match(/<tr>/g)).toHaveLength(3)
    expect(html).toContain('&lt;b&gt;')
  })
})
