import { KeyboardEvent, MouseEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/shared/components/Button/Button'
import { AlertCircleIcon, CheckIcon, ChevronDownIcon } from '@/shared/components/icons'
import { useDismiss } from '@/shared/hooks/useDismiss'
import { Link } from '@/shared/router/Link'
import { navigate } from '@/shared/router/router'
import { Cargo, SendError, Shipment, StockRow } from '../shipmentsApi'
import { codesText, filesText, rowsText, stockFiles, stockKey } from './stockModel'
import { Recipient, inFilesText, inRowsText, sendResult } from './stockSend'
import { filePick, requestSign, selectionErrors, selectionSummary, sendItems, stockSelection, useStockCargo, useStockSelection } from './stockSelection'
import { Changed, SendDialog } from './SendDialog'
import { StockSide, clientSide } from './stockSide'

// Получатель стороны, где его не выбирают.
const NOBODY: Cargo = { id: 0, name: '' }

// «импортёров» → «Импортёров».
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

type Props = {
  // Сторона склада: получатели, отправка, проверка по ключу, адреса и подписи; без неё — клиент.
  side?: StockSide
  // Весь склад клиента в порядке сервера: выбор может быть из разных файлов.
  rows: StockRow[]
  // Страница файла — его id; на «Складе» нет.
  fileId?: number
  // Итог последней отправки; хранит страница (уходит вместе с ней), сбрасывает — когда начат новый выбор.
  result: Shipment | null
  onSent: (shipment: Shipment) => void
  // Остатки изменились (ответ 409) — тихо перечитать страницу.
  onStale: () => void
}

type Mode = '' | 'pick' | 'need'

// Полоса отправки под страницей («Склад» и файл): три шага — что (выбор), кому (карго), отправить (получателя не
// выбирают — два: что и действие стороны, например «Ввести в оборот»); после отправки —
// её итог. Страница ставит её, когда склад загружен; видна полоса, пока есть что отправить или виден итог, а открытое
// окно остаётся, даже если после перечитывания отправлять стало нечего. Выбор и карго — общие для обеих страниц
// (stockSelection). Отправка — одним запросом с ключом повтора: пока не пришёл успех и не изменились карго, состав или
// количество, повтор уходит с тем же ключом. Ответ потерялся (сбой сети) — до новой отправки полоса узнаёт у сервера,
// создана ли передача с прежним ключом: перед отправкой и тихо, когда полоса появилась или склад перечитан.
export function SendBar({ side = clientSide, rows, fileId, result, onSent, onStale }: Props) {
  const to = side.to
  const selection = useStockSelection()
  const cargo = useStockCargo()
  // Получатель отправки: без выбора получателя (у стороны нет to) — «никто», id 0.
  const target = to ? cargo : NOBODY
  const [cargos, setCargos] = useState<Cargo[] | null>(null)
  const [cargosFailed, setCargosFailed] = useState(false)
  const [mode, setMode] = useState<Mode>('')
  // Открытое окно — с карго на момент открытия (заголовок не пропадёт, если карго сбросят во время ошибки).
  const [dialog, setDialog] = useState<Cargo | null>(null)
  const [changes, setChanges] = useState<Changed[] | null>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  // Защита от второго запроса (двойной щелчок, Enter) до того, как кнопка станет недоступной.
  const busy = useRef(false)
  const section = useRef<HTMLElement>(null)
  // Окно было открыто — после закрытия фокус не должен остаться на <body>.
  const opened = useRef(false)
  const asked = useRef(false)
  // Идущая проверка потерянного ответа — одна на кнопку и тихую проверку.
  const checking = useRef<Promise<'found' | 'none'> | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const visible = result !== null || rows.some((row) => row.stock > 0)

  const loadCargos = useCallback(() => {
    setCargosFailed(false)
    side.recipients?.().then(setCargos, () => setCargosFailed(true))
  }, [side])
  // Список карго — один раз, когда полоса появилась (если получателя выбирают).
  useEffect(() => {
    if (!visible || asked.current || !side.recipients) return
    asked.current = true
    loadCargos()
  }, [visible, loadCargos])

  // Окно закрылось, а кнопки, открывшей его, больше нет (отправлено — на месте шагов итог; отправлять нечего) — фокус
  // на первую кнопку или ссылку полосы (после успеха — «Открыть передачу»), иначе на саму полосу.
  useEffect(() => {
    if (dialog) { opened.current = true; return }
    if (!opened.current) return
    opened.current = false
    if (document.activeElement && document.activeElement !== document.body) return
    const bar = section.current
    ;(bar?.querySelector<HTMLElement>('a[href], button:not([disabled])') ?? bar)?.focus()
  }, [dialog, result])

  // Выбранного карго больше нет в списке — сброс; карго в системе один — выбран сразу.
  useEffect(() => {
    if (!cargos) return
    const known = cargo && cargos.find((one) => one.id === cargo.id)
    stockSelection.setCargo(known || (cargos.length === 1 ? cargos[0] : null))
  }, [cargos, cargo])

  const summary = selectionSummary(selection)
  const picked = summary.rows > 0
  const errors = useMemo(() => selectionErrors(selection, rows), [selection, rows])
  const total = useMemo(() => sendItems(selection, rows).reduce((sum, item) => sum + item.count, 0), [selection, rows])
  const noCargos = cargos?.length === 0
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
    if (!target) { setMode('need'); return }
    setChanges(null)
    setError('')
    setDialog(target)
  }

  function close() {
    setDialog(null)
    setChanges(null)
    setError('')
  }

  // Передача создана (ответ на отправку или найдена по ключу): выбор, карго и ключ этой стороны сброшены, окно закрыто,
  // итог — у страницы. Страницы уже нет — только сброс (у стороны запроса, а не у открытой сейчас страницы).
  function finish(shipment: Shipment) {
    stockSelection.sent(side.section)
    if (!alive.current) return
    close()
    onSent(shipment)
  }

  // Создана ли передача с ключом, ответ на который потерян: найдена — итог; нет — признак снят. Ошибка — бросает,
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
    // Не зависит от того, видна ли полоса: потерянная передача могла забрать весь остаток.
    if (lost) recheck(lost).catch(() => undefined)
    // recheck меняется с каждой отрисовкой, проверка — только при новых данных.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows])

  async function send() {
    if (busy.current || !dialog) return
    // Отправка — только карго, названному в окне. Карго сбросили или сменили, пока окно было открыто (его отключили,
    // в новом списке остался другой) — ничего не отправляется: выбрать заново.
    if (target?.id !== dialog.id) { close(); setMode('need'); return }
    const current = stockSelection.get()
    const items = sendItems(current, rows)
    if (items.length === 0 || selectionErrors(current, rows).length > 0) return
    busy.current = true
    setSending(true)
    setError('')
    try {
      // Сначала — создана ли прошлая передача, ответ на которую потерян; найдена — она и есть итог, второй не будет.
      const lost = stockSelection.unconfirmedKey()
      if (lost) {
        const found = await recheck(lost).catch(() => null)
        if (found === null) { setError(side.act.unchecked); return }
        if (found === 'found') return
      }
      // Подпись та же — тот же ключ (вдруг первый запрос ещё дойдёт), изменилась — новый.
      const shipment = await side.send(dialog.id, items, stockSelection.requestKey(requestSign(dialog.id, items), side.section))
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
        loadCargos()
      }
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  const current = !picked ? 1 : !target ? 2 : errors.length > 0 ? 0 : 3
  const step = (n: number) => ({ className: 'stk-step', 'aria-current': current === n ? 'step' as const : undefined })
  const outcome = result && (to ? sendResult(result, to) : { tone: 'ok' as const, title: side.act.result?.(result, rows) ?? '', note: '' })

  return <>
    {visible && <section ref={section} tabIndex={-1} className={['stk-bar', outcome?.tone].filter(Boolean).join(' ')} aria-label={to ? `Отправка ${to.dat}` : side.title}>
      {/* Итог — в области, которая есть всё время: диктор озвучит его появление. */}
      <div className="stk-result" role="status">
        {result && outcome && <>
          {outcome.tone === 'ok' ? <span className="stk-mark sent"><CheckIcon size={14} /></span> : <Mark state="error" n={0} />}
          <div className="stk-step-text">
            <div className="stk-step-title">{outcome.title}</div>
            {outcome.note && <div className="stk-step-sub">{outcome.note}</div>}
          </div>
          {side.transfersHref && <Link className="secondary stk-button-link" href={side.transfersHref({ id: result.id })}>Открыть передачу</Link>}
        </>}
      </div>
      {!result && <ol className={to ? 'stk-steps' : 'stk-steps short'}>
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
        {to && <li {...step(2)}>
          {!picked || noCargos ? <>
            <Mark state="todo" n={2} />
            <span className="stk-step-hint">{picked ? `${capital(to.many)} пока нет, обратитесь в TradeFlow` : `Выберите ${to.acc}`}</span>
          </> : <>
            <Mark state={cargo ? 'done' : 'now'} n={2} />
            <CargoPicker to={to} cargos={cargos} failed={cargosFailed} cargo={cargo} mode={mode} onMode={setMode} onRetry={loadCargos} />
          </>}
        </li>}
        <li {...step(3)}>
          <Mark state={current === 3 ? 'now' : 'todo'} n={to ? 3 : 2} />
          {!picked || noCargos ? <span className="stk-step-hint">{side.act.ask}</span>
            : <div className="stk-step-action">
              {errors.length > 0 ? <Button variant="secondary" onClick={showError}>Показать ошибку</Button>
                : <Button onClick={start}>{side.act.verb} {codesText(total)}</Button>}
            </div>}
        </li>
      </ol>}
    </section>}
    {dialog && <SendDialog side={side} rows={rows} cargo={dialog} sending={sending} error={error} changes={changes} onSend={() => void send()} onClose={close} />}
  </>
}

// Кружок шага: номер (текущий — зелёный, остальные — серые), галочка «Готово» или значок «Ошибка».
function Mark({ state, n }: { state: 'todo' | 'now' | 'done' | 'error'; n: number }) {
  if (state === 'done') return <span className="stk-mark done"><CheckIcon size={14} /><span className="sr-only">Готово</span></span>
  if (state === 'error') return <span className="stk-mark error"><AlertCircleIcon size={16} /><span className="sr-only">Ошибка</span></span>
  return <span className={`stk-mark ${state}`}>{n}</span>
}

type PickerProps = { to: Recipient; cargos: Cargo[] | null; failed: boolean; cargo: Cargo | null; mode: Mode; onMode: (mode: Mode) => void; onRetry: () => void }

// Выбор карго: кнопка-список, список открывается вверх. Открыт кнопкой «Отправить» без карго (need) — с подсказкой
// и жёлтой кнопкой. Выбор закрывает список и возвращает фокус на кнопку; Esc и щелчок мимо — закрывают.
function CargoPicker({ to, cargos, failed, cargo, mode, onMode, onRetry }: PickerProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()

  const close = () => {
    if (wrap.current?.contains(document.activeElement)) button.current?.focus()
    onMode('')
  }
  useDismiss([wrap], close, mode !== '')

  // Открыт — фокус в списке: на выбранного карго или на первого.
  useEffect(() => {
    if (!mode || !list.current) return
    ;(list.current.querySelector<HTMLElement>('input:checked') ?? list.current.querySelector<HTMLElement>('input, button'))?.focus()
  }, [mode])

  // Выбор и закрытие: щелчок мышью по варианту (и по уже выбранному), Enter, пробел.
  function choose(one: Cargo) {
    stockSelection.setCargo(one)
    onMode('')
    button.current?.focus()
  }
  // Стрелки меняют выбор, список остаётся открытым.
  const onKey = (one: Cargo) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    choose(one)
  }
  // Щелчок мышью — по подписи или по самой радиокнопке (всплывает до подписи). detail 0 — «щелчок» от клавиатуры
  // (стрелки) и тот, которым подпись передаёт щелчок радиокнопке: не закрывают.
  const onClick = (one: Cargo) => (event: MouseEvent<HTMLLabelElement>) => { if (event.detail > 0) choose(one) }

  return <div className="stk-cargo" ref={wrap}>
    <button ref={button} type="button" className={mode === 'need' ? 'secondary stk-cargo-button warn' : 'secondary stk-cargo-button'}
      aria-label={`${to.nom}: ${cargo ? cargo.name : 'не выбрано'}`} aria-expanded={mode !== ''} aria-controls={mode ? id : undefined} title={cargo?.name}
      onClick={() => onMode(mode ? '' : 'pick')}>
      <span className="stk-cargo-name">{cargo ? cargo.name : `Выберите ${to.acc}`}</span>
      <ChevronDownIcon />
    </button>
    {/* Tab из списка — закрыть его, когда фокус уже ушёл дальше. */}
    {mode && <div className="stk-cargo-list" id={id} ref={list} onKeyDown={(event) => { if (event.key === 'Tab') setTimeout(() => onMode('')) }}>
      {mode === 'need' && <div className="stk-cargo-hint">Сначала выберите {to.acc}. Одна передача идёт {to.fem ? 'одной' : 'одному'} {to.dat}.</div>}
      {failed ? <div className="stk-cargo-failed">
          <span>Не удалось загрузить {to.many}</span>
          <Button variant="secondary" size="sm" onClick={onRetry}>Повторить</Button>
        </div>
        : <div className="stk-cargo-options" role="radiogroup" aria-label={to.nom}>
          {(cargos ?? []).map((one) => <label key={one.id} className="stk-cargo-option" onClick={onClick(one)}>
            <input type="radio" name={id} checked={cargo?.id === one.id} onChange={() => stockSelection.setCargo(one)} onKeyDown={onKey(one)} />
            <span>{one.name}</span>
          </label>)}
        </div>}
    </div>}
  </div>
}
