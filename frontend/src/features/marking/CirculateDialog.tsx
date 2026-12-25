import { useId, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { CloseIcon, CycleIcon, EditIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { CirculationLine, GoodsRow, circulationDetails, countryName, declarationParts, goodsRows, missingFields, rowsDocument } from './circulation'
import type { CirculationDetails } from './importerStockApi'
import { codesText, rowsText, stockKey } from './stock/stockModel'

type Props = {
  // Окно показано. Закрытое остаётся на странице без разметки: введённое не пропадает от случайного щелчка мимо окна или
  // Esc; сбросить — сменить key (BillPage — по строкам окна).
  open: boolean
  // Номер накладной.
  id: number
  // Строки, коды которых вводят в оборот.
  lines: CirculationLine[]
  // Запрос идёт — закрыть, править и отправить ещё раз нельзя; error — чем он кончился: введённое остаётся.
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (details: CirculationDetails) => void
}

// Код страны двумя буквами и её название рядом.
function Country({ label, value, small, onChange }: { label: string; value: string; small?: boolean; onChange: (value: string) => void }) {
  return <span className="mk-circ-country">
    <input className={small ? 'sm' : undefined} aria-label={label} maxLength={2} value={value} onChange={(event) => onChange(event.target.value.toUpperCase())} />
    <span>{countryName(value)}</span>
  </span>
}

// Окно «Ввести в оборот»: слева товары (ТН ВЭД — из правила, № товара и страна — из ДТ) и документ соответствия, справа —
// декларация на товары. Подставленное (goodsRows, rowsDocument) считается из строк, в состоянии — только правки человека:
// строки заказа могли прийти, когда окно уже открыто. Пока заполнено не всё, внизу — что осталось, кнопка недоступна.
export function CirculateDialog({ open, id, lines, busy, error, onClose, onSubmit }: Props) {
  const ids = useId()
  const [declaration, setDeclaration] = useState<CirculationDetails['declaration']>({ number: '', registeredAt: '', customsCode: '', decisionCode: '10', decidedAt: '', exportCountry: 'CN', packageCode: '' })
  const [documentEdits, setDocumentEdits] = useState<Partial<CirculationDetails['document']>>({})
  // Правки строк таблицы — по GoodsRow.id.
  const [goodsEdits, setGoodsEdits] = useState<Record<string, Partial<GoodsRow>>>({})
  if (!open) return null

  const { document: ruled, fromRule, conflict } = rowsDocument(lines)
  const document = { ...ruled, ...documentEdits }
  const groups = lines.map((line) => ({ line, goods: goodsRows(line).map((row) => ({ ...row, ...goodsEdits[row.id] })) }))
  const details = circulationDetails(declaration, document, groups.flatMap(({ goods }) => goods))
  const missing = missingFields(details, conflict)
  const parts = declarationParts(declaration.number)
  const codes = lines.reduce((sum, line) => sum + line.count, 0)
  const size = `${rowsText(lines.length)} · ${codesText(codes)}`
  const close = () => { if (!busy) onClose() }

  const declare = (next: Partial<CirculationDetails['declaration']>) => setDeclaration({ ...declaration, ...next })
  const editDocument = (next: Partial<CirculationDetails['document']>) => setDocumentEdits({ ...documentEdits, ...next })
  const editGoods = (row: GoodsRow, next: Partial<GoodsRow>) => setGoodsEdits({ ...goodsEdits, [row.id]: { ...goodsEdits[row.id], ...next } })
  // Проба: ввод в оборот — имитация, настоящей ДТ под рукой нет. Пустое заполняется ложными данными (дата — сегодня по UTC),
  // введённое и подставленное из правила остаётся. Убрать, когда вводить в оборот начнут по настоящим декларациям.
  const fillSample = () => {
    const today = new Date().toISOString().slice(0, 10)
    const [year, month, day] = today.split('-')
    setDeclaration({
      ...declaration, number: declaration.number.trim() || `55302/${day}${month}${year.slice(2)}/0000001`, registeredAt: declaration.registeredAt || today,
      customsCode: declaration.customsCode.trim() || '55302', decidedAt: declaration.decidedAt || `${today}T12:00`, exportCountry: declaration.exportCountry.trim() || 'CN',
    })
    setDocumentEdits({ ...documentEdits, number: document.number.trim() || `ЕАЭС N RU Д-CN.РА01.В.00001/${year.slice(2)}`, issuedAt: document.issuedAt || today })
    setGoodsEdits(Object.fromEntries(groups.flatMap(({ goods }) => goods).map((row, index) => [row.id, {
      ...goodsEdits[row.id], tnved: row.tnved.trim() || '6403911600', declarationItem: row.declarationItem.trim() || String(index + 1), originCountry: row.originCountry.trim() || 'CN',
    }])))
  }

  return <Modal title="Ввести в оборот" subtitle={`Накладная № ${id} · ${size}`} width={1200} className="mk-circ-modal" onClose={close}
    footer={<>
      {/* Внизу, а не в прокручиваемом теле: ошибку видно, где бы ни стояла прокрутка. */}
      {error && <Alert className="mk-circ-error">{error}</Alert>}
      <p className={conflict || missing.length > 0 ? 'mk-circ-left warn' : 'mk-circ-left'} role="status">{conflict ? 'Строки с разными документами вместе ввести нельзя.'
        : missing.length > 0 ? `Осталось заполнить: ${missing.join(', ')}` : 'Отменить ввод в оборот нельзя, приёмку после него — тоже.'}</p>
      {!conflict && missing.length > 0 && <Button variant="secondary" icon={<EditIcon />} disabled={busy} onClick={fillSample}>Заполнить для пробы</Button>}
      <Button variant="secondary" icon={<CloseIcon />} disabled={busy} onClick={close}>Отмена</Button>
      <Button icon={<CycleIcon />} loading={busy} disabled={conflict || missing.length > 0} onClick={() => onSubmit(details)}>Ввести в оборот <span className="mk-bill-count">· {codesText(codes)}</span></Button>
    </>}>
    <fieldset className="mk-circ" disabled={busy}>
      <div className="mk-circ-main">
        <section className="mk-circ-part" aria-labelledby={`${ids}-goods`}>
          <div className="mk-circ-title"><h3 id={`${ids}-goods`}>Товары</h3><span>{size}</span></div>
          <div className="mk-circ-scroll">
            <table className="mk-circ-goods" aria-label="Товары">
              <thead><tr>{['№', 'Товар', 'Размеры', 'Кодов', 'ТН ВЭД', '№ товара в ДТ', 'Страна происхождения'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
              {/* Строка накладной — свой tbody: частей с разными кодами ТН ВЭД в ней может быть несколько. */}
              {groups.map(({ line, goods }) => <tbody key={stockKey(line)}>{goods.map((row, index) => {
                const at = `строка ${line.no}${goods.length > 1 && row.sizes ? `, размеры ${row.sizes}` : ''}`
                return <tr key={row.id}>
                  {index === 0 && <>
                    <td className="mk-circ-no" rowSpan={goods.length}>{line.no}</td>
                    <th scope="rowgroup" rowSpan={goods.length}>
                      {line.article && <b>{line.article}</b>}
                      <span className="mk-circ-sub">{[line.brand, [line.name, line.color.toLowerCase()].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                    </th>
                  </>}
                  <td>{row.sizes || line.sizes}</td>
                  {index === 0 && <td className="mk-circ-num" rowSpan={goods.length}>{formatRuNumber(line.count)}</td>}
                  <td><input className="sm" inputMode="numeric" aria-label={`ТН ВЭД, ${at}`} value={row.tnved} onChange={(event) => editGoods(row, { tnved: event.target.value })} /></td>
                  <td><input className="sm" inputMode="numeric" aria-label={`№ товара в ДТ, ${at}`} value={row.declarationItem} onChange={(event) => editGoods(row, { declarationItem: event.target.value })} /></td>
                  <td><Country small label={`Страна происхождения, ${at}`} value={row.originCountry} onChange={(originCountry) => editGoods(row, { originCountry })} /></td>
                </tr>
              })}</tbody>)}
            </table>
          </div>
        </section>
        <section className="mk-circ-part" aria-labelledby={`${ids}-document`}>
          <div className="mk-circ-title"><h3 id={`${ids}-document`}>Документ соответствия</h3>{fromRule && !conflict && <span>из правила маркировок</span>}</div>
          {conflict ? <Alert>В накладной строки с разными документами соответствия. Закройте окно, отметьте строки с одним документом и вводите в оборот по частям.</Alert>
            : <div className="mk-circ-row">
              <label className="mk-circ-kind">Вид документа
                <select value={document.kind} onChange={(event) => editDocument({ kind: event.target.value })}>
                  <option value="Сертификат">Сертификат соответствия</option>
                  <option value="Декларация">Декларация о соответствии</option>
                </select>
              </label>
              <label>Дата выдачи
                <input type="date" value={document.issuedAt} onChange={(event) => editDocument({ issuedAt: event.target.value })} />
              </label>
              {/* Своей строкой во всю ширину: номер длинный («ЕАЭС № BY/112 11.01. ТР017 122.01 32853»), его сверяют целиком. */}
              <label className="mk-circ-full">Номер
                <input className="mk-circ-num" value={document.number} onChange={(event) => editDocument({ number: event.target.value })} />
              </label>
            </div>}
        </section>
      </div>
      <section className="mk-circ-part mk-circ-side" aria-labelledby={`${ids}-declaration`}>
        <div className="mk-circ-title"><h3 id={`${ids}-declaration`}>Декларация на товары</h3><span>перепишите из ДТ</span></div>
        <div>
          <label>Регистрационный номер ДТ
            <input className="mk-circ-num" placeholder="00000/000000/0000000" aria-describedby={`${ids}-hint`} value={declaration.number}
              onChange={(event) => declare({ number: event.target.value, ...declarationParts(event.target.value) })} />
          </label>
          <span id={`${ids}-hint`} className="mk-circ-sub">{parts && parts.registeredAt === declaration.registeredAt && parts.customsCode === declaration.customsCode && 'Дата регистрации и код таможни взяты из номера'}</span>
        </div>
        <div className="mk-circ-row">
          <label>Дата регистрации
            <input type="date" value={declaration.registeredAt} onChange={(event) => declare({ registeredAt: event.target.value })} />
          </label>
          <label>Код таможенного органа
            <input inputMode="numeric" value={declaration.customsCode} onChange={(event) => declare({ customsCode: event.target.value })} />
          </label>
        </div>
        <label>Решение таможни
          <select value={declaration.decisionCode} onChange={(event) => declare({ decisionCode: event.target.value })}>
            <option value="10">10 — выпуск товаров разрешён</option>
            <option value="11">11 — выпуск под обеспечение уплаты пошлин</option>
            <option value="12">12 — выпуск по статье 121 ТК ЕАЭС</option>
            <option value="13">13 — выпуск по статье 122 ТК ЕАЭС</option>
            <option value="14">14 — выпуск по статье 123 ТК ЕАЭС</option>
          </select>
        </label>
        <div className="mk-circ-row">
          <label className="mk-circ-wide"><span className="mk-circ-label">Дата и время решения <small>местное время</small></span>
            <input type="datetime-local" value={declaration.decidedAt} onChange={(event) => declare({ decidedAt: event.target.value })} />
          </label>
          <label>Страна экспорта
            <Country label="Страна экспорта" value={declaration.exportCountry} onChange={(exportCountry) => declare({ exportCountry })} />
          </label>
        </div>
        <label><span className="mk-circ-label">Код упаковки из ДТ — КИГУ или КИТУ <small>необязательно</small></span>
          <input className="mk-circ-num" placeholder="Если в ДТ товары заявлены не по GTIN" value={declaration.packageCode} onChange={(event) => declare({ packageCode: event.target.value })} />
        </label>
      </section>
    </fieldset>
  </Modal>
}
