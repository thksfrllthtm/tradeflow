import { describe, expect, it } from 'vitest'
import { excelCodeColumnHtml } from './excelColumn'

describe('excelCodeColumnHtml', () => {
  it('код из цифр — числом с форматом по длине кода: ведущий ноль на месте, без пометки «число как текст»', () => {
    const html = excelCodeColumnHtml(['0200453754639', '', '<b>'])
    expect(html).toContain(`<td x:num="200453754639" style='mso-number-format:"0000000000000"'>0200453754639</td>`)
    expect(html).toContain('xmlns:x="urn:schemas-microsoft-com:office:excel"')
    expect(html.match(/<tr>/g)).toHaveLength(3)
    expect(html).toContain('<tr><td></td></tr>')
    // Не цифры — текстом как есть.
    expect(html).toContain(`<td style="mso-number-format:'\\@'">&lt;b&gt;</td>`)
  })
})
