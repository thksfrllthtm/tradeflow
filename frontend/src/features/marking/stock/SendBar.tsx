import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { AlertCircleIcon, CheckIcon } from '@/shared/components/icons'
import { navigate } from '@/shared/router/router'
import { SendError, Shipment, StockRow } from '../shipmentsApi'
import { codesText, filesText, rowsText, stockFiles, stockKey } from './stockModel'
import { inFilesText, inRowsText } from './stockSend'
import { filePick, requestSign, selectionErrors, selectionSummary, sendItems, stockSelection, useStockSelection } from './stockSelection'
import { Changed, SendDialog } from './SendDialog'
import { StockSide } from './stockSide'

type Props = {
  // Сторона склада: отправка, проверка по ключу, адреса и подписи.
  side: StockSide
  // Весь склад в порядке сервера: выбор может быть из разных файлов.
  rows: StockRow[]
  // Страница файла — его id; на «Складе» нет.
  fileId?: number
  // Итог последней отправки; хранит страница (уходит вместе с ней), сбрасывает — когда начат новый выбор.
  result: Shipment | null
  onSent: (shipment: Shipment) => void
  // Остатки изменились (ответ 409) — тихо перечитать страницу.
  onStale: () => void
}

// Полоса действия под страницей («Склад» и файл): два шага — что (выбор) и действие стороны (например, «Ввести
// в оборот»); после действия — его итог. Страница ставит её, когда склад загружен; видна полоса, пока есть что
// отправить или виден итог, а открытое окно остаётся, даже если после перечитывания отправлять стало нечего. Выбор —
// общий для обеих страниц (stockSelection). Отправка — одним запросом с ключом повтора: пока не пришёл успех и не
// изменились состав или количество, повтор уходит с тем же ключом. Ответ потерялся (сбой сети) — до новой отправки
// полоса узнаёт у сервера, прошла ли операция с прежним ключом: перед отправкой и тихо, когда полоса появилась или
// склад перечитан.
export function SendBar({ side, rows, fileId, result, onSent, onStale }: Props) {
  const selection = useStockSelection()
  const [dialog, setDialog] = useState(false)
  const [changes, setChanges] = useState<Changed[] | null>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  // Защита от второго запроса (двойной щелчок, Enter) до того, как кнопка станет недоступной.
  const busy = useRef(false)
  const section = useRef<HTMLElement>(null)
  // Окно было открыто — после закрытия фокус не должен остаться на <body>.
  const opened = useRef(false)
  // Идущая проверка потерянного ответа — одна на кнопку и тихую проверку.
  const checking = useRef<Promise<'found' | 'none'> | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const visible = result !== null || rows.some((row) => row.stock > 0)

  // Окно закрылось, а кнопки, открывшей его, больше нет (отправлено — на месте шагов итог; отправлять нечего) — фокус
  // на первую кнопку или ссылку полосы, иначе на саму полосу.
  useEffect(() => {
    if (dialog) { opened.current = true; return }
    if (!opened.current) return
    opened.current = false
    if (document.activeElement && document.activeElement !== document.body) return
    const bar = section.current
    ;(bar?.querySelector<HTMLElement>('a[href], button:not([disabled])') ?? bar)?.focus()
  }, [dialog, result])

  const summary = selectionSummary(selection)
  const picked = summary.rows > 0
  const errors = useMemo(() => selectionErrors(selection, rows), [selection, rows])
  const total = useMemo(() => sendItems(selection, rows).reduce((sum, item) => sum + item.count, 0), [selection, rows])
  const here = useMemo(() => {
    if (fileId === undefined) return ''
    const file = stockFiles(rows).find((one) => one.fileId === fileId)
    const pick = file ? filePick(file, selection) : { rows: 0, codes: 0 }
    return pick.rows > 0 ? `В этом файле ${rowsText(pick.rows)}, ${codesText(pick.codes)}` : 'В этом файле ничего не выбрано'
  }, [fileId, rows, selection])

  // Первая строка с ошибкой (в порядке склада), даже в другом файле или скрытая поиском: страница файла очистит поиск
  // и поставит курсор в её поле.
  function showError() {
    const first = errors[0]
    if (!first) return
    stockSelection.reveal(stockKey(first))
    if (first.fileId !== fileId) navigate(side.fileHref(first.fileId))
  }

  function start() {
    setChanges(null)
    setError('')
    setDialog(true)
  }

  function close() {
    setDialog(false)
    setChanges(null)
    setError('')
  }

  // Операция прошла (ответ на отправку или найдена по ключу): выбор и ключ этой стороны сброшены, окно закрыто,
  // итог — у страницы. Страницы уже нет — только сброс (у стороны запроса, а не у открытой сейчас страницы).
  function finish(shipment: Shipment) {
    stockSelection.sent(side.section)
    if (!alive.current) return
    close()
    onSent(shipment)
  }

  // Прошла ли операция с ключом, ответ на который потерян: найдена — итог; нет — признак снят. Ошибка — бросает,
  // признак остаётся. Одновременно идёт одна проверка.
  function recheck(key: string) {
    checking.current ??= side.byKey(key).then((found) => {
      if (found) { finish(found); return 'found' as const }
      stockSelection.confirm(key, side.section)
      return 'none' as const
    }).finally(() => { checking.current = null })
    return checking.current
  }

  // Тихая проверка: полоса появилась или склад перечитан. Ошибка — молча, проверка повторится перед отправкой.
  useEffect(() => {
    const lost = stockSelection.unconfirmedKey()
    // Не зависит от того, видна ли полоса: потерянная операция могла забрать весь остаток.
    if (lost) recheck(lost).catch(() => undefined)
    // recheck меняется с каждой отрисовкой, проверка — только при новых данных.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows])

  async function send() {
    if (busy.current || !dialog) return
    const current = stockSelection.get()
    const items = sendItems(current, rows)
    if (items.length === 0 || selectionErrors(current, rows).length > 0) return
    busy.current = true
    setSending(true)
    setError('')
    try {
      // Сначала — прошла ли прошлая операция, ответ на которую потерян; найдена — она и есть итог, второй не будет.
      const lost = stockSelection.unconfirmedKey()
      if (lost) {
        const found = await recheck(lost).catch(() => null)
        if (found === null) { setError(side.act.unchecked); return }
        if (found === 'found') return
      }
      // Подпись та же — тот же ключ (вдруг первый запрос ещё дойдёт), изменилась — новый.
      const shipment = await side.send(items, stockSelection.requestKey(requestSign(items), side.section))
      finish(shipment)
    } catch (reason) {
      const failure = reason as SendError
      // Выбор, ключ и признак потерянного ответа — у стороны запроса: страницу могли сменить, не дождавшись ответа.
      const shortChanges = failure.status === 409 && failure.short ? stockSelection.applyShort(failure.short, side.section) : []
      if (shortChanges.length > 0) {
        const byKey = new Map(rows.map((row) => [stockKey(row), row]))
        setChanges(shortChanges.map((change) => {
          const row = byKey.get(change.key)
          return { ...change, label: [row?.name, row?.article].filter(Boolean).join(', '), fileName: row?.fileName ?? '' }
        }))
        // Страницы уже нет — перечитывать нечего (сверка задела бы выбор открытой сейчас страницы).
        if (alive.current) onStale()
      } else if (!failure.status || failure.status >= 500) {
        stockSelection.lose(side.section)
        setError(side.act.network)
      } else {
        setError(failure.message)
      }
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  const current = !picked ? 1 : errors.length > 0 ? 0 : 2
  const step = (n: number) => ({ className: 'stk-step', 'aria-current': current === n ? 'step' as const : undefined })
  const outcome = result && side.act.result(result, rows)

  return <>
    {visible && <section ref={section} tabIndex={-1} className={result ? 'stk-bar ok' : 'stk-bar'} aria-label={side.title}>
      {/* Итог — в области, которая есть всё время: диктор озвучит его появление. */}
      <div className="stk-result" role="status">
        {result && <>
          <span className="stk-mark sent"><CheckIcon size={14} /></span>
          <div className="stk-step-text">
            <div className="stk-step-title">{outcome}</div>
          </div>
        </>}
      </div>
      {!result && <ol className="stk-steps">
        <li {...step(1)}>
          {!picked ? <>
            <Mark state="now" n={1} />
            <div className="stk-step-text">
              <div className="stk-step-title">{fileId === undefined ? 'Отметьте файлы' : 'Отметьте строки'}</div>
              <div className="stk-step-sub">{fileId === undefined ? 'или откройте файл и выберите отдельные строки' : `и укажите, сколько кодов ${side.act.verb.toLowerCase()}`}</div>
            </div>
          </> : errors.length > 0 ? <>
            <Mark state="error" n={1} />
            <div className="stk-step-text">
              <div className="stk-step-title">{rowsText(summary.rows)} {inFilesText(summary.files)}</div>
              <div className="stk-step-sub error">Количество неверно {inRowsText(errors.length)}</div>
            </div>
          </> : <>
            <Mark state="done" n={1} />
            <div className="stk-step-text">
              <div className="stk-step-title">{filesText(summary.files)}, {codesText(summary.codes)}</div>
              {here && <div className="stk-step-sub">{here}</div>}
            </div>
            <Button variant="link" className="stk-reset" onClick={() => stockSelection.clear()}>Сбросить</Button>
          </>}
        </li>
        <li {...step(2)}>
          <Mark state={current === 2 ? 'now' : 'todo'} n={2} />
          {!picked ? <span className="stk-step-hint">{side.act.ask}</span>
            : <div className="stk-step-action">
              {errors.length > 0 ? <Button variant="secondary" onClick={showError}>Показать ошибку</Button>
                : <Button onClick={start}>{side.act.verb} {codesText(total)}</Button>}
            </div>}
        </li>
      </ol>}
    </section>}
    {dialog && <SendDialog side={side} rows={rows} sending={sending} error={error} changes={changes} onSend={() => void send()} onClose={close} />}
  </>
}

// Кружок шага: номер (текущий — зелёный, остальные — серые), галочка «Готово» или значок «Ошибка».
function Mark({ state, n }: { state: 'todo' | 'now' | 'done' | 'error'; n: number }) {
  if (state === 'done') return <span className="stk-mark done"><CheckIcon size={14} /><span className="sr-only">Готово</span></span>
  if (state === 'error') return <span className="stk-mark error"><AlertCircleIcon size={16} /><span className="sr-only">Ошибка</span></span>
  return <span className={`stk-mark ${state}`}>{n}</span>
}
