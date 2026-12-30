import { ReactNode, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { BanIcon, BoxIcon, CheckIcon, CloseIcon, CycleIcon, PersonIcon, UndoIcon } from '@/shared/components/icons'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Toast } from '@/shared/components/Toast/Toast'
import { CirculateDialog } from './CirculateDialog'
import type { CirculationLine } from './circulation'
import { ClientShipment, clientShipmentsApi } from './clientShipmentsApi'
import { HandoverDialog } from './HandoverDialog'
import { ImporterStep, Move, NEXT_LABELS, NextStep, STAGES, SteppedBill, TURNS, TURN_STAGE, billStages, forActing, importerStep, progressState, rowSteps, stageDetails, stepAction, stepCodes, stepItems, stepRows } from './importerBill'
import { MissingRow } from './importerShipmentsApi'
import type { CirculationDetails, HandoverDetails } from './importerStockApi'
import { Stages, createdText } from './MarkingListPage'
import { RejectDialog, SHORT_TITLES } from './MarkingPage'
import { MissingBoxesDialog } from './MissingBoxesDialog'
import { Bill, BillRows, RowBoxes, ShipmentItem, ShipmentStatus, itemState } from './shipmentsApi'
import { ShipmentBadge, partialLabel } from './stock/ShipmentBadge'
import { billNote, codesText, itemCountText, missingText, rowsText, stockKey } from './stock/stockModel'
import { navigate } from '@/shared/router/router'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'
import './MarkingPage.css'

// Кто решает накладную: запросы получателя (импортёра или клиента) и кому возвращаются непринятые коды («логистике»,
// «импортёру»).
export type DecisionSide = {
  api: {
    accept: (id: number, count: number, missing?: MissingRow[], note?: string) => Promise<unknown>
    reject: (id: number, note: string, count: number) => Promise<unknown>
    boxes: (id: number) => Promise<RowBoxes[]>
    rows: (id: number) => Promise<BillRows>
    photoUrl: (id: number, fileId: number, sourceRow: number) => string
    // Отменить приёмку; администратору за отключённого импортёра — нет.
    undo?: (id: number) => Promise<unknown>
  }
  back: string
  // Получатель — импортёр: после приёмки вводит коды накладной в оборот и передаёт их клиенту (importerBill).
  importer?: boolean
  // Администратор действует за этого отключённого импортёра: только «Ввести в оборот», «Передать клиенту» и отзыв накладной клиенту.
  importerId?: number
}
// direct — импортёр передал коды себе сам, без логистики; undoable — приёмку ещё можно отменить, progress — где принятые коды,
// importerName и importerBin — продавец в акте передачи клиенту (накладная импортёру).
export type DecisionBill = SteppedBill & { undoable?: boolean; direct?: boolean; importerName?: string; importerBin?: string }

// Что делают с накладной: шаг (sent — «Принять»), «Приехало не всё», «Отклонить», «Отменить приёмку» или отозвать накладную
// клиенту с её кодами (recall). Acting — что и с какой накладной идёт сейчас: одно на всю «Приёмку» (AcceptancePage), пока идёт —
// недоступны кнопки страницы любой накладной.
export type Action = NextStep | 'missing' | 'reject' | 'undo' | 'recall'
export type Acting = { id: number; kind: Action } | null
// Выполнить действие run с накладной id; после него накладные перечитаны.
export type Act = (id: number, kind: Action, run: () => Promise<unknown>) => Promise<void>

// Вопрос перед «Принять».
const acceptQuestion = (bill: Bill): ConfirmOptions => ({
  title: `Принять накладную № ${bill.id}?`, action: 'Принять',
  text: `${rowsText(bill.items.length)}, ${codesText(bill.codeCount)}. Если приехало не всё — выберите в накладной «Приехало не всё».`,
})

// Итог для диктора: к чему пришла накладная; recalled — отозвана накладная клиенту.
export const DONE: Record<ShipmentStatus | ImporterStep | 'recalled', string> = {
  recalled: 'Коды вернулись на склад импортёра',
  sent: '', accepted: 'Передача принята', circulate: 'Передача принята', handover: 'Коды введены в оборот', done: 'Коды переданы клиенту', rejected: 'Передача отклонена',
}

// Фокус был на исчезнувшей (или отключённой) кнопке; ушёл в другое место — не отнимаем.
export function focusLost() {
  const active = document.activeElement
  return !active || active === document.body || !active.isConnected
}

// Сколько кодов затронет кнопка — тише её названия.
const Count = ({ codes }: { codes: number }) => <span className="mk-bill-count">· {codesText(codes)}</span>

// Решение получателя (импортёра или клиента) по накладной в шапке: «Приехало не всё» (окно коробок), «Отклонить» (с причиной)
// и «Принять» (после подтверждения), у принятой — «Отменить приёмку», пока можно (undoable); у импортёра ещё шаги с принятыми кодами —
// «Ввести в оборот» (в окне с декларацией) и «Передать клиенту» (в окне с актом; stepLines — строки этих окон): со всеми
// строками накладной, где шаг возможен, или только с отмеченными (picked — тогда перед кнопками плашка «Выбрано: …» с
// крестиком unpick). Пока отметки есть, кнопки — только про отмеченные строки: шаг с ними уже не сделать (его сделали, пока
// ответ терялся, или в другой вкладке) — кнопки нет, а не «все строки» на её месте.
// На кнопке шага — сколько кодов она затронет; зелёная — одна, самый ранний шаг. Запрос, занятость (acting) и ошибка живут
// в «Приёмке» (act): получатель мог уйти в список, а отправитель — забрать накладную.
// Окна закрываются только после ответа «готово»: при ошибке введённое остаётся в них.
// Накладная решилась или продвинулась на глазах — итог (DONE) диктору; нажатой кнопки больше нет — фокус на страницу накладной.
// recallable — ждущие накладные клиенту с кодами этой: за отключённого импортёра их отзывает администратор.
function BillDecision({ side: { api, importer, importerId }, bill, recallable, back, step, picked, stepLines, unpick, acting, act, error, setError }: {
  side: DecisionSide; bill: DecisionBill; recallable: ClientShipment[]; back: string; step: ImporterStep | null; picked: Set<string>; stepLines: Record<Move, CirculationLine[]>; unpick: () => void
  acting: Acting; act: Act; error: string; setError: (text: string) => void
}) {
  const ask = useConfirm()
  const locked = acting !== null
  // Спиннер — у нажатой кнопки этой накладной.
  const busy = acting?.id === bill.id ? acting.kind : null
  const [rejecting, setRejecting] = useState(false)
  const [missing, setMissing] = useState(false)
  // Окно какого шага импортёра открыто.
  const [opened, setOpened] = useState<Move | null>(null)
  // Чем кончилось последнее изменение накладной на этой странице.
  const stage = step ?? bill.status
  const [done, setDone] = useState('')
  const before = useRef(stage)
  // Какую накладную клиенту отзывают — спиннер у её кнопки.
  const [recalling, setRecalling] = useState(0)
  // Шаг импортёра (или отзыв накладной клиенту), который только что прошёл.
  const made = useRef<Move | 'recall' | null>(null)
  const result = useRef<HTMLParagraphElement>(null)
  const page = () => result.current?.closest<HTMLElement>('.mk-bill')
  const waiting = bill.status === 'sent' && !importerId
  // Накладную решили, пока окно открыто (409), — окна больше нет, ошибка — тостом.
  const missingOpen = missing && waiting
  // Шаги импортёра, для которых есть коды (у отмеченных строк, если они есть): последний в списке — самый ранний, его кнопка зелёная.
  const moves = importer && bill.status === 'accepted' ? (['handover', 'circulate'] as const).filter((kind) => stepCodes(bill, kind, picked) > 0) : []
  // Шага больше нет (сделан в другой вкладке) — окно закрыто совсем: иначе открылось бы само, когда снимут отметки.
  if (opened && !moves.includes(opened)) setOpened(null)

  useEffect(() => {
    if (before.current === stage) return
    before.current = stage
    setDone(DONE[made.current === 'recall' ? 'recalled' : stage])
    if (focusLost()) page()?.focus()
  }, [stage])
  // Шаг с частью строк стадию накладной не меняет — его итог объявляется по самому действию, когда оно закончилось и список
  // перечитан (накладная в нём — новый объект); не прошло — итога нет, что бы ни изменилось в списке.
  useEffect(() => {
    const kind = made.current
    if (!kind || busy) return
    made.current = null
    setDone(DONE[kind === 'recall' ? 'recalled' : kind === 'circulate' ? 'handover' : 'done'])
    if (focusLost()) page()?.focus()
  }, [bill, busy])

  const decide = (kind: Action, run: () => Promise<unknown>) => {
    // Новое действие стирает прежний итог: тот же итог второй раз подряд диктор иначе не прочтёт.
    setDone('')
    return act(bill.id, kind, async () => {
      await run()
      setRejecting(false); setMissing(false); setOpened(null)
    })
  }

  async function accept() {
    if (await ask(acceptQuestion(bill))) await decide('sent', () => api.accept(bill.id, bill.codeCount))
  }
  async function undo() {
    // Без логистики отменённой накладной больше нет — в список (если за время запроса не ушли на другую страницу).
    // flushSync — переход закончен до итога действия: иначе «Приёмка», стирая прежний итог, сотрёт и новый.
    if (bill.direct) {
      if (api.undo && await ask({ title: `Вернуть накладную № ${bill.id} в заказ?`, action: 'Вернуть в заказ',
        text: 'Накладной не станет, коды снова можно будет отправить из заказа.' })) await decide('undo', async () => {
        const here = window.location.href
        await api.undo!(bill.id)
        if (window.location.href === here) flushSync(() => navigate(back, { replace: true, search: true }))
      })
      return
    }
    if (api.undo && await ask({ title: `Отменить приёмку накладной № ${bill.id}?`, action: 'Отменить приёмку', cancel: 'Не отменять',
      text: 'Накладная снова будет ждать вашего решения.' })) await decide('undo', () => api.undo!(bill.id))
  }
  async function recall(shipment: ClientShipment) {
    if (!(await ask({ title: `Отозвать накладную № ${shipment.id}?`, action: 'Отозвать', danger: true,
      text: `Коды вернутся на склад импортёра, их можно будет передать снова. В накладной ${codesText(shipment.codeCount)}.` }))) return
    setRecalling(shipment.id)
    await decide('recall', async () => { await clientShipmentsApi.recall(shipment.id, importerId); made.current = 'recall' })
  }
  // Плашки с крестиком больше нет — фокус на галочку шапки таблицы, а нет и галочек (шаг остался у одной строки) — на страницу.
  function unselect() {
    flushSync(unpick)
    const here = page()
    ;(here?.querySelector<HTMLElement>('thead .mk-pick-box') ?? here)?.focus()
  }
  // Шаг сделан — отметки сняты: следующий шаг с теми же строками — только если отметить их снова.
  const make = (kind: Move, details: CirculationDetails | HandoverDetails) => decide(kind, async () => { await stepAction(bill, kind, picked, importerId).run(details); made.current = kind; unpick() })
  // Общее у окон обоих шагов; key — накладная и строки окна.
  const stepDialog = (kind: Move) => ({ open: opened === kind, id: bill.id, lines: stepLines[kind], busy: locked, error, onClose: () => { setOpened(null); setError('') } })
  const dialogKey = (kind: Move) => `${bill.id} ${stepLines[kind].map(stockKey).join(' ')}`

  return <>
    <p className="sr-only" role="status" ref={result}>{done}</p>
    {waiting && <>
      <Button variant="secondary" icon={<BoxIcon />} disabled={locked} onClick={() => { setError(''); setMissing(true) }}>Приехало не всё</Button>
      <Button variant="secondary" icon={<BanIcon />} loading={busy === 'reject'} disabled={locked} onClick={() => setRejecting(true)}>Отклонить</Button>
      <Button icon={<CheckIcon />} loading={busy === 'sent'} disabled={locked} onClick={() => void accept()}>Принять <Count codes={bill.codeCount} /></Button>
    </>}
    {bill.status === 'accepted' && bill.undoable && api.undo && <Button variant="secondary" icon={<UndoIcon />} loading={busy === 'undo'} disabled={locked} onClick={() => void undo()}>{bill.direct ? 'Вернуть в заказ' : 'Отменить приёмку'}</Button>}
    {recallable.map((shipment) => <Button key={shipment.id} variant="secondary" icon={<UndoIcon />} loading={busy === 'recall' && recalling === shipment.id} disabled={locked} onClick={() => void recall(shipment)}>Отозвать накладную № {shipment.id}</Button>)}
    {picked.size > 0 && <span className="chip mk-filter-chip">
      Выбрано: {rowsText(picked.size)}
      <IconButton size="xs" tone="ghost" label="Снять выбор" disabled={locked} onClick={unselect}><CloseIcon size={14} /></IconButton>
    </span>}
    {/* key — у каждого шага своя кнопка: второе нажатие подряд не попадёт на следующий шаг. */}
    {moves.map((kind) => <Button key={kind} variant={kind === moves[moves.length - 1] ? 'primary' : 'secondary'} icon={kind === 'circulate' ? <CycleIcon /> : <PersonIcon />} loading={busy === kind} disabled={locked}
      onClick={() => { setError(''); setOpened(kind) }}>{NEXT_LABELS[kind]} <Count codes={stepCodes(bill, kind, picked)} /></Button>)}
    {rejecting && waiting && <RejectDialog title="Отклонить передачу" busy={busy === 'reject'} onCancel={() => { if (!locked) setRejecting(false) }}
      onReject={(note) => void decide('reject', () => api.reject(bill.id, note, bill.codeCount))} />}
    {missingOpen && <MissingBoxesDialog title="Приехало не всё" shipmentId={bill.id} rows={bill.items} load={api.boxes} busy={locked} error={error} onClose={() => { setMissing(false); setError('') }}
      onAccept={(rows, note) => void decide('missing', () => api.accept(bill.id, bill.codeCount, rows, note))} />}
    {/* Закрытое окно помнит введённое, пока его строки те же (key): случайный щелчок мимо окна его не стирает. */}
    {importer && <>
      <CirculateDialog key={`circulate ${dialogKey('circulate')}`} {...stepDialog('circulate')} onSubmit={(details) => void make('circulate', details)} />
      <HandoverDialog key={`handover ${dialogKey('handover')}`} {...stepDialog('handover')} rows={stepRows(bill, 'handover', picked)}
        seller={bill.importerName ?? ''} sellerBin={bill.importerBin ?? ''} recall={importerId !== undefined} onSubmit={(details) => void make('handover', details)} />
    </>}
    {error && !missingOpen && !opened && <Toast onClose={() => setError('')}>{error}</Toast>}
  </>
}

// Причина отказа: слова получателя — в кавычках, причина системы («Импортёр удалён») — как есть; нет — пусто.
function whyText(raw: string, bySystem: boolean) {
  const note = raw.trim()
  return bySystem ? `Отклонила система${note && `: ${note}`}` : note && `Причина: «${note}»`
}

// Статус строки накладной по приёмке и подсказка к нему. Ждёт приёмки: тому, кто решает её здесь (deciding), — его шаг,
// «Примите коды». Получатель решает накладную целиком: отклонённая строка принятой накладной — не приехавшая; логист
// отклоняет и по строкам.
function itemStage(item: ShipmentItem, bill: Bill, deciding: boolean) {
  const state = itemState(item, bill)
  if (state.status === 'sent') return { label: deciding ? TURNS.sent : 'Ждёт приёмки', tone: 'warn', tip: '' }
  if (state.status === 'accepted') return item.missing ? { label: `Принято ${itemCountText(item)}`, tone: 'warn', tip: missingText(item) } : { label: 'Принято', tone: 'ok', tip: '' }
  const why = whyText(state.note, state.bySystem)
  return deciding && bill.status === 'accepted' ? { label: 'Не приехало', tone: 'error', tip: missingText(item) || why } : { label: 'Отклонено', tone: 'error', tip: why }
}

// Что не приехало и почему — видимым текстом: подсказку на статусе строки не открыть ни на телефоне, ни с клавиатуры. Номер
// строки — как в таблице; коды коробок не известны — сколько кодов.
function absentText(bill: Bill) {
  const what = new Set<string>()
  const notes = new Set<string>()
  bill.items.forEach((item, index) => {
    const whole = itemState(item, bill).status === 'rejected'
    if (!whole && !item.missing) return
    if (whole) what.add(`строка ${index + 1} целиком`)
    else if (item.missingBoxes?.length) item.missingBoxes.forEach((code) => what.add(code))
    else what.add(`строка ${index + 1}: ${codesText(item.missing ?? 0)}`)
    const note = item.note?.trim()
    if (note) notes.add(`«${note}»`)
  })
  return `Не приехало: ${[...what].join('; ')}.${notes.size ? ` Причина: ${[...notes].join(', ')}.` : ''}`
}

// Поля, которые есть в самой накладной, — пока строки заказа (rows) не пришли, если не пришли вовсе и у логиста.
const SAVED_FIELDS = [{ key: 'article', title: 'Артикул' }, { key: 'name', title: 'Наименование' }, { key: 'sizes', title: 'Размерный ряд' }]

// Накладная в «Приёмке» — страница того же вида, что страница заказа (MarkingPage): шапка, таблица строк на весь экран (только
// чтение). В шапке — номер, сколько строк и кодов, даты; ход накладной — те же ячейки этапов, что в строке списка «Приёмки»
// (жёлтая — этап, где шаг зрителя); справа — шаг кнопками (decision) или, когда шага нет, итог плашкой.
// У импортёра шаги с принятыми кодами — «Ввести в оборот» и «Передать клиенту» — делаются со всеми строками сразу или только
// с отмеченными: галочки — у строк, с которыми шаг возможен, когда таких больше одной. Статус строки получателя — её шаг жёлтой
// плашкой либо где её коды; под ним — чей клиент (коды переданы — кому) или что и почему клиент вернул.
// kind — другая сторона («Логистика · 575»), back — адрес списка, decision — решение получателя (логисту — ничего: решает он
// в «Маркировках»), clientBills — накладные клиенту этого импортёра (клиенту и логисту — пусто), children — сообщения
// страницы под шапкой. Другая накладная — другой key.
export function BillPage({ bill, kind, back, decision, clientBills, acting, act, error, setError, children }: {
  bill: DecisionBill; kind: string; back: string; decision?: DecisionSide; clientBills: ClientShipment[]; acting: Acting
  act: Act; error: string; setError: (text: string) => void; children?: ReactNode
}) {
  const { id, status, items } = bill
  const api = decision?.api
  const importer = Boolean(decision?.importer)
  const step = importer ? importerStep(bill) : null
  const progress = bill.progress ?? []
  const state = progressState(progress)
  // Шаги импортёра с принятыми кодами, для которых в накладной есть коды.
  const moves = importer && status === 'accepted' ? rowSteps(progress) : []
  // Администратору за отключённого импортёра — ждущие накладные клиенту с кодами этой накладной; у переданных не по накладной —
  // со строками, коды которых ждут клиента.
  const waitingRows = new Set(progress.filter((row) => row.clientWaiting > 0).map(stockKey))
  const recallable = decision?.importerId ? clientBills.filter((one) => one.status === 'sent'
    && (one.importerShipmentId ? one.importerShipmentId === id : one.items.some((item) => waitingRows.has(stockKey(item))))) : []
  // Строки заказа: поля, код коробки, превью фото. Не пришли — таблица из накладной, приёмка от них не зависит.
  const [data, setData] = useState<BillRows | null>(null)
  // Адрес фото в окне просмотра.
  const [photo, setPhoto] = useState('')
  // Отмеченные строки (stockKey).
  const [picks, setPicks] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!api) return
    let current = true
    api.rows(id).then((next) => { if (current) setData(next) }, () => {})
    return () => { current = false }
  }, [api, id])

  const byKey = new Map(data?.rows.map((row) => [stockKey(row), row]))
  const lines = items.map((item) => {
    const key = stockKey(item)
    const row = byKey.get(key)
    // Артикул, название и размеры — сначала из накладной: строку заказа могли поправить после отправки, а получатель принимал
    // то, что отправили.
    const saved: Record<string, string> = { article: item.article, name: item.name, sizes: item.sizes }
    const own = progress.filter((one) => stockKey(one) === key)
    // Шаг импортёра со строкой — самый ранний из возможных.
    const move = moves.length > 0 ? rowSteps(own)[0] : undefined
    const where = progressState(own)
    const fact = where ?? itemStage(item, bill, decision !== undefined)
    // Под статусом: что и почему вернул клиент; иначе — чей клиент, когда коды пора ему передать, или кому их
    // передали (recipient — не обязательно клиент заказа; старый сервер его не присылает) и номера этих накладных клиенту.
    const returned = own.some((one) => one.returned)
    const passed = own.some((one) => one.clientWaiting + one.handed > 0)
    const billIds = passed ? clientBills.filter((one) => (!one.importerShipmentId || one.importerShipmentId === id)
      && one.items.some((row) => stockKey(row) === key && itemState(row, one).status !== 'rejected')).map((one) => one.id) : []
    const client = move === 'handover' || passed ? [...new Set(own.flatMap((one) => (move !== 'handover' && one.clientWaiting + one.handed > 0 && one.recipient) || one.clientName || []))].join(', ') : ''
    const note = returned ? where?.tip ?? '' : [client, billIds.length > 0 && billNote(billIds.join(', '))].filter(Boolean).join(' · ')
    // Подсказка — о приёмке (что не приехало) и у строки с шагом; причина возврата видна под статусом и в ней не повторяется.
    const stage = { ...(move ? { label: TURNS[move], tone: 'warn' } : fact), tip: returned ? '' : fact.tip }
    return { item, key, row, move, stage, note, returned, value: (field: string) => saved[field] || row?.cells[field] || '' }
  })
  // Столбец, пустой у всех строк, не показывается.
  const fields = (data?.fields.length ? data.fields : SAVED_FIELDS).filter((field) => lines.some((line) => line.value(field.key)))
  const hasPhotos = lines.some((line) => line.row?.photo)
  const hasBoxes = lines.some((line) => line.row?.boxCode)
  const steppable = lines.filter((line) => line.move)
  // Отметки сами не пропадают, даже когда шаг с отмеченной строкой уже не сделать: иначе кнопка шапки молча стала бы относиться
  // ко всем строкам — снимает их человек (или сделанный шаг). Шагов в накладной не осталось вовсе — отметки не в счёт.
  const picked = new Set(steppable.length > 0 ? lines.filter((line) => picks.has(line.key)).map((line) => line.key) : [])
  // Галочки — когда шаг можно сделать больше чем с одной строкой (с единственной его и так делает кнопка шапки) или отметки уже есть.
  const pickable = steppable.length > 1 || picked.size > 0
  const allPicked = steppable.length > 0 && steppable.every((line) => picked.has(line.key))
  const locked = acting !== null
  // Строки окна шага — те же, что уйдут в запросе.
  const linesOf = (kind: Move) => {
    const counts = new Map(stepItems(bill, kind, picked).map((one) => [stockKey(one), one.count]))
    return lines.flatMap(({ item: { fileId, sourceRow }, key, row, value }, index): CirculationLine[] => {
      const count = counts.get(key)
      return count ? [{ fileId, sourceRow, count, no: index + 1, brand: value('brand'), article: value('article'), name: value('name'), color: value('color'), sizes: value('sizes'), rule: row?.rule }] : []
    })
  }
  const pick = (key: string) => setPicks(new Set(picked.has(key) ? [...picked].filter((one) => one !== key) : [...picked, key]))

  const now = new Date()
  const dates = [`отправлена ${createdText(bill.createdAt, now)}`, bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`,
    status !== 'sent' && bill.decidedAt && `${status === 'accepted' ? 'принята' : 'отклонена'} ${createdText(bill.decidedAt, now)}`].filter(Boolean).join(' · ')
  const stages = billStages(bill, importer)
  const waiting = status === 'sent'
  // Этапы, где ход зрителя.
  const turns = waiting ? [TURN_STAGE.sent] : moves.map((move) => TURN_STAGE[move])
  const partial = status === 'accepted' && partialLabel(status, items) !== null
  // Часть кодов уже ушла клиенту.
  const given = progress.some((row) => row.clientWaiting + row.handed > 0)
  const why = whyText(bill.note, bill.rejectedBySystem)
  const dash = <span className="dir-none" aria-hidden="true">—</span>

  // Фокус после решения — сюда (BillDecision).
  return <section className="directory-page mk-page mk-file-page mk-bill" aria-label="Передача" tabIndex={-1}>
    <header className="mk-head">
      <div className="mk-head-file">
        <BackLink href={back} search>{decision ? 'Приёмка' : 'Все заказы'}</BackLink>
        <div className="mk-head-title">
          <span className="mk-head-kind">{kind}</span>
          <h1>Накладная № {id}</h1>
          <span className="mk-bill-sub">{rowsText(items.length)} · {codesText(bill.codeCount)}</span>
          <span className="mk-bill-sub">{dates}</span>
        </div>
      </div>
      {/* Ячейки этапов — те же, что в списке «Приёмки» (число, полоска, процент), но низкой полосой: название этапа — подписью
          над ними, того же цвета, что ячейка (жёлтая — ход зрителя). */}
      <table className="sheet mkl-table mkl-bills mk-bill-stages" aria-label="Ход накладной">
        <thead><tr>{stages.map((_, index) => <th key={index} className={turns.includes(index) ? 'mkl-stage-col mkl-stage-mine' : 'mkl-stage-col'}>{STAGES[index]}</th>)}</tr></thead>
        <tbody><tr><Stages stages={stages} details={stageDetails(stages)} mine={turns} /></tr></tbody>
      </table>
      <div className="mk-head-actions">
        {/* Шага у зрителя нет — чем накладная кончилась или где её коды. */}
        {!(waiting && decision) && moves.length === 0 && <ShipmentBadge status={state?.status ?? status} items={items} label={state?.label} tone={state?.tone} />}
        {decision && <BillDecision side={decision} bill={bill} recallable={recallable} back={back} step={step} picked={picked} stepLines={{ circulate: linesOf('circulate'), handover: linesOf('handover') }} unpick={() => setPicks(new Set())} acting={acting} act={act} error={error} setError={setError} />}
      </div>
    </header>
    {children}
    {status === 'rejected' && (why || decision) && <p className="alert mk-bill-note">{[why && `${why}.`, decision && `Коды вернулись ${decision.back}.`].filter(Boolean).join(' ')}</p>}
    {partial && decision && <div className="alert warn mk-bill-note"><div className="alert-body">
      <div>{given ? 'Непринятые коды' : forActing('Принятые коды у вас, остальные', decision.importerId !== undefined)} вернулись {decision.back}.</div>
      <div>{absentText(bill)}</div>
    </div></div>}
    <div className="dir-table-wrap mk-table-wrap">
      {/* Классы столбцов и закрепление — как у таблицы заказа (MarkingPage); «Операций» нет. */}
      <table aria-label="Строки накладной" className={['sheet mk-table mk-has-marks', fields.some((field) => field.key === 'article') && 'mk-pin-article', hasPhotos && 'mk-has-photo', pickable && 'mk-pick'].filter(Boolean).join(' ')}>
        <thead><tr>
          <th title="Номер строки">{pickable && <input type="checkbox" className="mk-pick-box" aria-label="Выбрать все строки с шагом" checked={allPicked} disabled={locked}
            ref={(element) => { if (element) element.indeterminate = picked.size > 0 && !allPicked }} onChange={() => setPicks(new Set(allPicked ? [] : steppable.map((line) => line.key)))} />}№</th>
          {hasPhotos && <th className="mk-photo">Фото</th>}
          {fields.map(({ key, title }) => <th key={key} className={key === 'article' ? 'mk-article' : undefined}>
            <div className="mk-th-box"><span className="mk-th" title={SHORT_TITLES[key] ? title : undefined}>{SHORT_TITLES[key] ?? title}</span></div>
          </th>)}
          {hasBoxes && <th className="mk-box">Код коробки</th>}
          <th className="mk-marks">Коды</th>
          <th className="mk-stage">Статус</th>
        </tr></thead>
        <tbody>{lines.map(({ item, key, row, move, stage, note, returned, value }, index) => <tr key={key} className={picked.has(key) ? 'mk-picked' : undefined}>
          {/* Галочка — у строки, с которой можно сделать шаг, и у отмеченной; у остальных — пустое место той же ширины: номера
              стоят в одну линию. */}
          <td className="mk-row-no" title={`Строка ${item.sourceRow} в файле`}>{pickable && (move || picked.has(key)
            ? <input type="checkbox" className="mk-pick-box" aria-label={`Выбрать строку ${index + 1}`} checked={picked.has(key)} disabled={locked} onChange={() => pick(key)} />
            : <span className="mk-pick-box mk-pick-none" />)}{index + 1}</td>
          {hasPhotos && <td className="mk-photo">{api && row?.photo && <button type="button" className="mk-thumb" aria-label={`Фото строки ${index + 1}`}
            onClick={() => setPhoto(api.photoUrl(id, item.fileId, item.sourceRow))}><img src={row.photo} alt="" /></button>}</td>}
          {fields.map(({ key: field }) => <td key={field} className={field === 'article' ? 'mk-article' : undefined}>{value(field) || dash}</td>)}
          {hasBoxes && <td className="mk-box">{row?.boxCode || dash}</td>}
          <td className="mk-marks">{item.missing ? itemCountText(item) : codesText(item.count)}</td>
          {/* Подсказка — только при наведении, поэтому диктору причина — описанием ячейки. */}
          <td className="mk-stage" aria-description={stage.tip || undefined}>
            <span className={`badge ${stage.tone}`} data-tip={stage.tip || undefined}>{stage.label}</span>
            {note && <span className={returned ? 'mk-stage-note error' : 'mk-stage-note'}>{note}</span>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>
    {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
  </section>
}
