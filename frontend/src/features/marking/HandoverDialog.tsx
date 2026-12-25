import { useId, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { type CirculationLine, goodsRows } from './circulation'
import { binDigits, buyerLabel, handoverBuyers, handoverDetails, missingHandover } from './handover'
import { handOverText } from './importerBill'
import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'
import { codesText, rowsText, stockKey } from './stock/stockModel'

type Props = {
  // Как у CirculateDialog: закрытое окно остаётся на странице и помнит введённое; сбросить — сменить key.
  open: boolean
  // Номер накладной.
  id: number
  // Строки, коды которых передают, — для сверки.
  lines: CirculationLine[]
  // Те же строки из хода накладной: чьи они и что будет после передачи.
  rows: BillProgress[]
  // Продавец — импортёр; sellerBin — его запомненный ИИН/БИН, нет — пусто.
  seller: string
  sellerBin: string
  // Запрос идёт — закрыть, править и отправить ещё раз нельзя; error — чем он кончился: введённое остаётся.
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (details: HandoverDetails) => void
}

// Окно «Передать клиенту»: слева товары (только сверить), справа — акт приёма-передачи. Запомненные ИИН/БИН подставлены, в
// состоянии — только правки человека. Пока заполнено не всё, внизу — что осталось, кнопка недоступна; потом — кому уйдут коды и
// что будет дальше.
export function HandoverDialog({ open, id, lines, rows, seller, sellerBin, busy, error, onClose, onSubmit }: Props) {
  const ids = useId()
  const [edits, setEdits] = useState<Partial<Omit<HandoverDetails, 'buyers'>>>({})
  // Правки ИИН/БИН покупателей — по clientId.
  const [binEdits, setBinEdits] = useState<Record<number, string>>({})
  // Дата введена не до конца («25.12» без года) — браузер отдаёт пустое значение: без проверки акт ушёл бы без даты молча.
  const date = useRef<HTMLInputElement>(null)
  if (!open) return null

  const buyers = handoverBuyers(rows)
  const form: HandoverDetails = {
    sellerBin, operationType: 'Реализация', paperNumber: '', paperDate: '', ...edits,
    buyers: buyers.map(({ clientId, bin }) => ({ clientId, bin: binEdits[clientId] ?? bin })),
  }
  const details = handoverDetails(form)
  const missing = missingHandover(details, buyers)
  const codes = lines.reduce((sum, line) => sum + line.count, 0)
  const size = `${rowsText(lines.length)} · ${codesText(codes)}`
  const close = () => { if (!busy) onClose() }

  const edit = (next: typeof edits) => setEdits({ ...edits, ...next })
  // Проба: передача — имитация, настоящих ИИН/БИН под рукой нет. Пустое заполняется ложными, введённое и запомненное остаётся.
  // Убрать, когда передавать начнут по-настоящему.
  const fillSample = () => {
    edit({ sellerBin: details.sellerBin || '123456789012' })
    setBinEdits(Object.fromEntries(details.buyers.map(({ clientId, bin }, index) => [clientId, bin || String(987654321001 + index)])))
  }

  return <Modal title="Передать клиенту" subtitle={`Накладная № ${id} · ${size}`} width={1200} className="mk-circ-modal" onClose={close}
    footer={<>
      {error && <Alert className="mk-circ-error">{error}</Alert>}
      <p className={missing.length > 0 ? 'mk-circ-left warn' : 'mk-circ-left'} role="status">{missing.length > 0 ? `Осталось заполнить: ${missing.join(', ')}` : handOverText(rows)}</p>
      {(!details.sellerBin || details.buyers.some(({ bin }) => !bin)) && <Button variant="secondary" disabled={busy} onClick={fillSample}>Заполнить для пробы</Button>}
      <Button variant="secondary" disabled={busy} onClick={close}>Отмена</Button>
      <Button loading={busy} disabled={missing.length > 0} onClick={() => { if (date.current?.reportValidity() !== false) onSubmit(details) }}>Передать клиенту <span className="mk-bill-count">· {codesText(codes)}</span></Button>
    </>}>
    <fieldset className="mk-circ" disabled={busy}>
      <div className="mk-circ-main">
        <section className="mk-circ-part" aria-labelledby={`${ids}-goods`}>
          <div className="mk-circ-title"><h3 id={`${ids}-goods`}>Товары</h3><span>{size}</span></div>
          <div className="mk-circ-scroll">
            <table className="mk-circ-goods mk-circ-check" aria-label="Товары">
              <thead><tr>{['№', 'Товар', 'Размеры', 'Кодов', 'ТН ВЭД'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
              {/* Строка накладной — свой tbody, как в окне «Ввести в оборот». */}
              {lines.map((line) => <tbody key={stockKey(line)}>{goodsRows(line).map((row, index, { length }) => <tr key={row.id}>
                {index === 0 && <>
                  <td className="mk-circ-no" rowSpan={length}>{line.no}</td>
                  <th scope="rowgroup" rowSpan={length}>
                    {line.article && <b>{line.article}</b>}
                    <span className="mk-circ-sub">{[line.brand, [line.name, line.color.toLowerCase()].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                  </th>
                </>}
                <td>{row.sizes || line.sizes}</td>
                {index === 0 && <td className="mk-circ-num" rowSpan={length}>{formatRuNumber(line.count)}</td>}
                <td className="mk-circ-num">{row.tnved || <span className="dir-none" aria-hidden="true">—</span>}</td>
              </tr>)}</tbody>)}
            </table>
          </div>
        </section>
      </div>
      <section className="mk-circ-part mk-circ-side" aria-labelledby={`${ids}-act`}>
        <div className="mk-circ-title"><h3 id={`${ids}-act`}>Акт приёма-передачи</h3></div>
        <div className="mk-circ-row">
          <div className="mk-circ-fact">Продавец<span>{seller}</span></div>
          <label>ИИН/БИН продавца
            <input className="mk-circ-num" inputMode="numeric" aria-describedby={`${ids}-hint`} value={form.sellerBin} onChange={(event) => edit({ sellerBin: binDigits(event.target.value) })} />
          </label>
        </div>
        {buyers.map((buyer, index) => <div className="mk-circ-row" key={buyer.clientId}>
          <div className="mk-circ-fact">Покупатель<span>{buyer.name}</span></div>
          <label>ИИН/БИН покупателя
            <input className="mk-circ-num" inputMode="numeric" aria-label={buyerLabel(buyer, buyers)} aria-describedby={`${ids}-hint`} value={form.buyers[index].bin}
              onChange={(event) => setBinEdits({ ...binEdits, [buyer.clientId]: binDigits(event.target.value) })} />
          </label>
        </div>)}
        <span id={`${ids}-hint`} className="mk-circ-sub">ИИН/БИН вводится один раз — в следующих передачах подставится сам</span>
        <label>Тип операции
          <select value={form.operationType} onChange={(event) => edit({ operationType: event.target.value })}>
            <option value="Реализация">Реализация</option>
          </select>
        </label>
        <div className="mk-circ-row">
          <label className="mk-circ-wide">Номер бумажного документа
            <input className="mk-circ-num" placeholder="Необязательно" value={form.paperNumber} onChange={(event) => edit({ paperNumber: event.target.value })} />
          </label>
          <label>Дата документа
            <input type="date" ref={date} value={form.paperDate} onChange={(event) => edit({ paperDate: event.target.value })} />
          </label>
        </div>
      </section>
    </fieldset>
  </Modal>
}
