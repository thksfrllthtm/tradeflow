import { useEffect, useId, useMemo } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { useDialogFocus } from '@/shared/hooks/useDialogFocus'
import { useEscape } from '@/shared/hooks/useEscape'
import { Cargo, StockRow } from '../shipmentsApi'
import { codesText } from './stockModel'
import { fromFilesText, sendFiles } from './stockSend'
import { StockSide } from './stockSide'
import { ShortChange, useStockSelection } from './stockSelection'
import '@/shared/styles/modal.css'

// Строка, у которой не хватило кодов, с наименованием и файлом на момент ответа (после перечитывания её может не быть).
export type Changed = ShortChange & { label: string; fileName: string }

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

type Props = {
  // Сторона склада: получатель и подписи действия.
  side: StockSide
  rows: StockRow[]
  cargo: Cargo
  sending: boolean
  error: string
  // Ответ «на складе меньше кодов»: что изменилось в выборе; null — обычное подтверждение.
  changes: Changed[] | null
  onSend: () => void
  onClose: () => void
}

// Окно отправки (или другого действия стороны — side.act): подтверждение состава, отправка, «на складе меньше кодов».
// Состав и итог — из текущего выбора.
// Фокус заперт в окне; Esc и щелчок по затемнению закрывают его, но не во время отправки.
export function SendDialog({ side, rows, cargo, sending, error, changes, onSend, onClose }: Props) {
  const selection = useStockSelection()
  const ref = useDialogFocus<HTMLDivElement>()
  const titleId = useId()
  useEscape(onClose, !sending)
  const files = useMemo(() => sendFiles(selection, rows), [selection, rows])
  const total = files.reduce((sum, file) => sum + file.codes, 0)
  const to = side.to
  // Коды уходят клиентам заказов (side.toClients): каким — видно, если их несколько.
  const clients = side.toClients ? [...new Set(files.flatMap((file) => file.clientName ? [file.clientName] : []))] : []

  // Tab и Shift+Tab ходят по кругу внутри окна — на уровне документа: фокус, оказавшийся вне окна, возвращается в него.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const panel = ref.current
      if (event.key !== 'Tab' || !panel) return
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
      const first = items[0], last = items[items.length - 1]
      const active = document.activeElement
      const outside = !panel.contains(active)
      if (!first || outside || (event.shiftKey ? active === first || active === panel : active === last)) {
        event.preventDefault()
        ;(!first ? panel : event.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [ref])

  // Кнопки на время отправки недоступны — фокус переходит на само окно, чтобы не выпасть на страницу.
  function send() {
    ref.current?.focus()
    onSend()
  }

  const nothing = changes !== null && total === 0
  // Щелчок по затемнению не уводит фокус из окна (в том числе во время отправки, когда окно не закрывается).
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    if (!sending) onClose()
  }}>
    <div className="modal stk-dialog" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      {changes === null ? <>
        <h2 id={titleId} className="stk-dialog-title">{side.act.verb} {codesText(total)} {fromFilesText(files.length)}{to && ` ${to.dat} ${cargo.name}`}?</h2>
        {clients.length > 1 && <p className="stk-dialog-lead">Коды уйдут клиентам: {clients.join(', ')}</p>}
        <div className="stk-dialog-list">
          <table className="stk-dialog-table" aria-label={to ? `Что уйдёт ${to.dat}` : 'Выбранные коды'}>
            <thead><tr><th scope="col">Файл</th><th scope="col" className="stk-dialog-what">{to ? 'Что отправляем' : 'Что выбрано'}</th><th scope="col" className="stk-dialog-codes">Кодов</th></tr></thead>
            <tbody>{files.map((file) => <tr key={file.fileId}>
              <th scope="row"><span className="stk-dialog-name" title={file.fileName}>{file.fileName}</span></th>
              <td className="stk-dialog-what">{file.what}</td>
              <td className="stk-dialog-codes">{formatRuNumber(file.codes)}</td>
            </tr>)}</tbody>
            <tfoot><tr><th scope="row">Всего</th><td /><td className="stk-dialog-codes">{formatRuNumber(total)}</td></tr></tfoot>
          </table>
        </div>
        <p className="stk-dialog-warn">{side.act.warn}</p>
      </> : <>
        <h2 id={titleId} className="stk-dialog-title">{side.act.short}</h2>
        <p className="stk-dialog-lead">Пока вы выбирали, остаток изменился. Мы уменьшили количество, проверьте его.</p>
        <div className="stk-dialog-list stk-dialog-changed">
          <table className="stk-dialog-table" aria-label="Где изменился остаток">
            {/* Ширины — здесь: шапка таблицы только для диктора и раскладку столбцов не задаёт. */}
            <colgroup><col /><col className="stk-dialog-col-chosen" /><col className="stk-dialog-col-left" /></colgroup>
            <thead className="sr-only"><tr><th scope="col">Товар</th><th scope="col">Вы выбрали</th><th scope="col">Сейчас на складе</th></tr></thead>
            <tbody>{changes.map((change) => <tr key={change.key}>
              <th scope="row">
                <span className="stk-dialog-item">{change.label}</span>
                <span className="stk-dialog-name stk-dialog-file" title={change.fileName}>{change.fileName}</span>
              </th>
              <td className="stk-dialog-chosen">выбрано {formatRuNumber(change.chosen)}</td>
              <td className="stk-dialog-left">{change.stock > 0 ? `на складе ${formatRuNumber(change.stock)}` : 'на складе нет, строка убрана'}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="stk-dialog-sum">{nothing ? 'Этих кодов на складе больше нет, отправлять нечего.' : `Остальные коды без изменений. Всего к отправке ${codesText(total)}.`}</p>
      </>}
      {error && <Alert className="stk-dialog-error">{error}</Alert>}
      <div className="stk-dialog-actions">
        <Button variant="secondary" disabled={sending} onClick={onClose}>{changes === null ? 'Вернуться' : 'Вернуться к выбору'}</Button>
        {!nothing && <Button loading={sending} loadingText={side.act.busy} onClick={send}>{side.act.verb} {codesText(total)}</Button>}
      </div>
    </div>
  </div>
}
