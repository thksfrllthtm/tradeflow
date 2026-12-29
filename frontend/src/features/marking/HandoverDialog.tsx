import { useEffect, useId, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { CloseIcon, EditIcon, PersonIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { type CirculationLine, goodsRows } from './circulation'
import { binDigits, buyerLabel, buyerOptions, handoverBuyers, handoverDetails, missingHandover, pickLabel, pickedBuyers, pickedRows } from './handover'
import { handOverText } from './importerBill'
import type { BillProgress } from './importerShipmentsApi'
import type { HandoverDetails } from './importerStockApi'
import { type MarkingClient, markingApi } from './markingApi'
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
  // Передаёт администратор за отключённого импортёра: ошибочную накладную он сможет отозвать (handOverText).
  recall?: boolean
  // Запрос идёт — закрыть, править и отправить ещё раз нельзя; error — чем он кончился: введённое остаётся.
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (details: HandoverDetails) => void
}

// Окно «Передать клиенту»: слева товары (только сверить), справа — акт приёма-передачи. Покупатель — клиент
// заказа или другой из списка: коды уйдут ему, заказ останется за своим клиентом. Запомненные ИИН/БИН подставлены, в
// состоянии — только правки человека. Пока заполнено не всё, внизу — что осталось, кнопка недоступна; потом — кому уйдут коды и
// что будет дальше.
export function HandoverDialog({ open, id, lines, rows, seller, sellerBin, recall, busy, error, onClose, onSubmit }: Props) {
  const ids = useId()
  const [edits, setEdits] = useState<Partial<Omit<HandoverDetails, 'buyers'>>>({})
  // Выбранный покупатель — по id клиента заказа.
  const [picks, setPicks] = useState<Record<number, number>>({})
  // Из кого выбирать; null — ещё не пришли или не загрузились: в списке только клиент заказа.
  const [clients, setClients] = useState<MarkingClient[] | null>(null)
  // Правки ИИН/БИН — по id самого покупателя: сменили покупателя — номер прежнего к новому не переедет.
  const [binEdits, setBinEdits] = useState<Record<number, string>>({})
  // Дата введена не до конца («25.12» без года) — браузер отдаёт пустое значение: без проверки акт ушёл бы без даты молча.
  const date = useRef<HTMLInputElement>(null)
  // Не загрузились — сообщение в окне (пока списка нет: запоздалый отказ прежней попытки его не вернёт) и попытка при следующем открытии.
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    if (open && !clients) markingApi.clients().then(setClients, () => setLoadError('Список клиентов не загрузился. Чтобы выбрать другого покупателя, откройте окно заново'))
  }, [open, clients])
  if (!open) return null

  // orderBuyers — клиенты заказов, buyers — кому передают вместо каждого из них, в том же порядке.
  const orderBuyers = handoverBuyers(rows)
  const buyers = pickedBuyers(orderBuyers, picks, clients ?? [])
  const form: HandoverDetails = {
    sellerBin, operationType: 'Реализация', paperNumber: '', paperDate: '', ...edits,
    buyers: buyers.map(({ clientId, orderClientId, bin }) => ({ clientId, orderClientId, bin: binEdits[clientId] ?? bin })),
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
    setBinEdits({ ...binEdits, ...Object.fromEntries(details.buyers.map(({ clientId, bin }, index) => [clientId, bin || String(987654321001 + index)])) })
  }

  return <Modal title="Передать клиенту" subtitle={`Накладная № ${id} · ${size}`} width={1200} className="mk-circ-modal" onClose={close}
    footer={<>
      {(error || (!clients && loadError)) && <Alert className="mk-circ-error">{error || loadError}</Alert>}
      <p className={missing.length > 0 ? 'mk-circ-left warn' : 'mk-circ-left'} role="status">{missing.length > 0 ? `Осталось заполнить: ${missing.join(', ')}` : handOverText(pickedRows(rows, buyers), buyers.length > 0 && buyers.every((buyer) => buyer.orderClientId !== undefined), recall)}</p>
      {(!details.sellerBin || details.buyers.some(({ bin }) => !bin)) && <Button variant="secondary" icon={<EditIcon />} disabled={busy} onClick={fillSample}>Заполнить для пробы</Button>}
      <Button variant="secondary" icon={<CloseIcon />} disabled={busy} onClick={close}>Отмена</Button>
      <Button icon={<PersonIcon />} loading={busy} disabled={missing.length > 0} onClick={() => { if (date.current?.reportValidity() !== false) onSubmit(details) }}>Передать клиенту <span className="mk-bill-count">· {codesText(codes)}</span></Button>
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
        {orderBuyers.map((client, index) => <div className="mk-circ-row" key={client.clientId}>
          <label className="mk-circ-wide">Покупатель
            <select aria-label={pickLabel(client, orderBuyers)} value={buyers[index].clientId} onChange={(event) => setPicks({ ...picks, [client.clientId]: Number(event.target.value) })}>
              {buyerOptions(client, clients ?? []).map(({ id: value, name }) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <label>ИИН/БИН покупателя
            <input className="mk-circ-num" inputMode="numeric" aria-label={buyerLabel(buyers[index], buyers)} aria-describedby={`${ids}-hint`} value={form.buyers[index].bin}
              onChange={(event) => setBinEdits({ ...binEdits, [buyers[index].clientId]: binDigits(event.target.value) })} />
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
