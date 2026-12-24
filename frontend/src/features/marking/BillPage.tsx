import { ReactNode, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Toast } from '@/shared/components/Toast/Toast'
import { ImporterStep, NEXT_LABELS, NextStep, SteppedBill, importerStep, progressState, stepAction } from './importerBill'
import { MissingRow } from './importerShipmentsApi'
import { createdText } from './MarkingListPage'
import { RejectDialog, SHORT_TITLES } from './MarkingPage'
import { Line, Stop } from './MarkingPath'
import { MissingBoxesDialog } from './MissingBoxesDialog'
import { Bill, BillRows, RowBoxes, ShipmentItem, ShipmentStatus, itemState } from './shipmentsApi'
import { ShipmentBadge, partialLabel } from './stock/ShipmentBadge'
import { codesText, itemCountText, missingText, rowsText, stockKey } from './stock/stockModel'
import { navigate } from '@/shared/router/router'
import '@/shared/styles/list-page.css'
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
    // Отменить приёмку — только у импортёра.
    undo?: (id: number) => Promise<unknown>
  }
  back: string
  // Получатель — импортёр: после приёмки вводит коды накладной в оборот и передаёт их клиенту (importerBill).
  importer?: boolean
}
// direct — импортёр передал коды себе сам, без логистики; undoable — приёмку ещё можно отменить, progress — где принятые коды (накладная импортёру).
export type DecisionBill = SteppedBill & { undoable?: boolean; direct?: boolean }

// Что делают с накладной: шаг (sent — «Принять»), «Приехало не всё», «Отклонить» или «Отменить приёмку». Acting — что и с какой
// накладной идёт сейчас: одно на всю «Приёмку» (AcceptancePage), пока идёт — недоступны кнопки страницы любой накладной.
export type Action = NextStep | 'missing' | 'reject' | 'undo'
export type Acting = { id: number; kind: Action } | null
// Выполнить действие run с накладной id; после него накладные перечитаны.
export type Act = (id: number, kind: Action, run: () => Promise<unknown>) => Promise<void>

// Вопрос перед «Принять».
const acceptQuestion = (bill: Bill): ConfirmOptions => ({
  title: `Принять накладную № ${bill.id}?`, action: 'Принять',
  text: `${rowsText(bill.items.length)}, ${codesText(bill.codeCount)}. Если приехало не всё — выберите в накладной «Приехало не всё».`,
})

// Итог для диктора: к чему пришла накладная.
export const DONE: Record<ShipmentStatus | ImporterStep, string> = {
  sent: '', accepted: 'Передача принята', circulate: 'Передача принята', handover: 'Коды введены в оборот', done: 'Коды переданы клиенту', rejected: 'Передача отклонена',
}

// Фокус был на исчезнувшей (или отключённой) кнопке; ушёл в другое место — не отнимаем.
export function focusLost() {
  const active = document.activeElement
  return !active || active === document.body || !active.isConnected
}

// Решение получателя (импортёра или клиента) по накладной в шапке: «Приехало не всё» (окно коробок), «Отклонить» (с причиной)
// и «Принять» (после подтверждения); у решённой — бейдж, у импортёра ещё «Отменить приёмку», пока можно (undoable), и следующий
// шаг step — «Ввести в оборот» или «Передать клиенту». Запрос, занятость (acting) и ошибка живут в «Приёмке» (act): получатель
// мог уйти в список, а отправитель — забрать накладную.
// Окна закрываются только после ответа «готово»: при ошибке введённое остаётся в них.
// Накладная решилась или продвинулась на глазах — нажатой кнопки больше нет: фокус на страницу накладной, итог (DONE) — диктору.
function BillDecision({ side: { api }, bill, back, step, acting, act, error, setError }: { side: DecisionSide; bill: DecisionBill; back: string; step: ImporterStep | null; acting: Acting; act: Act; error: string; setError: (text: string) => void }) {
  const ask = useConfirm()
  const locked = acting !== null
  // Спиннер — у нажатой кнопки этой накладной.
  const busy = acting?.id === bill.id ? acting.kind : null
  const [rejecting, setRejecting] = useState(false)
  const [missing, setMissing] = useState(false)
  // Чем кончилось последнее изменение накладной на этой странице.
  const stage = step ?? bill.status
  const [done, setDone] = useState('')
  const before = useRef(stage)
  const result = useRef<HTMLParagraphElement>(null)
  const waiting = bill.status === 'sent'
  // Накладную решили, пока окно открыто (409), — окна больше нет, ошибка — тостом.
  const missingOpen = missing && waiting

  useEffect(() => {
    if (before.current === stage) return
    before.current = stage
    setDone(DONE[stage])
    if (focusLost()) result.current?.closest<HTMLElement>('.mk-bill')?.focus()
  }, [stage])

  const decide = (kind: Action, run: () => Promise<unknown>) => act(bill.id, kind, async () => {
    await run()
    setRejecting(false); setMissing(false)
  })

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
  async function next(kind: 'circulate' | 'handover') {
    const { question, run } = stepAction(bill, kind)
    if (await ask(question)) await decide(kind, run)
  }

  return <>
    <p className="sr-only" role="status" ref={result}>{done}</p>
    {waiting && <>
      <Button variant="secondary" disabled={locked} onClick={() => { setError(''); setMissing(true) }}>Приехало не всё</Button>
      <Button variant="secondary" loading={busy === 'reject'} disabled={locked} onClick={() => setRejecting(true)}>Отклонить</Button>
      <Button loading={busy === 'sent'} disabled={locked} onClick={() => void accept()}>Принять</Button>
    </>}
    {bill.status === 'accepted' && bill.undoable && api.undo && <Button variant="secondary" loading={busy === 'undo'} disabled={locked} onClick={() => void undo()}>{bill.direct ? 'Вернуть в заказ' : 'Отменить приёмку'}</Button>}
    {/* key — у каждого шага своя кнопка: второе нажатие подряд не попадёт на следующий шаг. */}
    {(step === 'circulate' || step === 'handover') && <Button key={step} loading={busy === step} disabled={locked} onClick={() => void next(step)}>{NEXT_LABELS[step]}</Button>}
    {rejecting && waiting && <RejectDialog title="Отклонить передачу" busy={busy === 'reject'} onCancel={() => { if (!locked) setRejecting(false) }}
      onReject={(note) => void decide('reject', () => api.reject(bill.id, note, bill.codeCount))} />}
    {missingOpen && <MissingBoxesDialog title="Приехало не всё" shipmentId={bill.id} rows={bill.items} load={api.boxes} busy={locked} error={error} onClose={() => { setMissing(false); setError('') }}
      onAccept={(rows, note) => void decide('missing', () => api.accept(bill.id, bill.codeCount, rows, note))} />}
    {error && !missingOpen && <Toast onClose={() => setError('')}>{error}</Toast>}
  </>
}

// Причина отказа: слова получателя — в кавычках, причина системы («Импортёр удалён») — как есть; нет — пусто.
function whyText(raw: string, bySystem: boolean) {
  const note = raw.trim()
  return bySystem ? `Отклонила система${note && `: ${note}`}` : note && `Причина: «${note}»`
}

// Статус строки накладной и подсказка к нему. Получатель решает накладную целиком: отклонённая строка принятой накладной — не
// приехавшая (absent); логист отклоняет и по строкам.
function itemStage(item: ShipmentItem, bill: Bill, absent: boolean) {
  const state = itemState(item, bill)
  if (state.status === 'sent') return { label: 'Ждёт приёмки', tone: 'warn', tip: '' }
  if (state.status === 'accepted') return item.missing ? { label: `Принято ${itemCountText(item)}`, tone: 'warn', tip: missingText(item) } : { label: 'Принято', tone: 'ok', tip: '' }
  const why = whyText(state.note, state.bySystem)
  return absent ? { label: 'Не приехало', tone: 'error', tip: missingText(item) || why } : { label: 'Отклонено', tone: 'error', tip: why }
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

// Накладная в «Приёмке» — страница того же вида, что страница заказа (MarkingPage): шапка с путём и решением, таблица строк
// на весь экран (только чтение), нижняя строка. У импортёра путь длиннее: оборот и передача клиенту, статусы принятой — по её
// progress. kind — другая сторона («Логистика · 575»), back — адрес списка, decision — решение
// получателя (логисту — ничего: решает он в «Маркировках»), children — сообщения страницы под шапкой. Другая накладная — другой key.
export function BillPage({ bill, kind, back, decision, acting, act, error, setError, children }: {
  bill: DecisionBill; kind: string; back: string; decision?: DecisionSide; acting: Acting
  act: Act; error: string; setError: (text: string) => void; children?: ReactNode
}) {
  const { id, status, items } = bill
  const api = decision?.api
  const step = decision?.importer ? importerStep(bill) : null
  const progress = bill.progress ?? []
  const state = progressState(progress)
  // Строки заказа: поля, код коробки, превью фото. Не пришли — таблица из накладной, приёмка от них не зависит.
  const [data, setData] = useState<BillRows | null>(null)
  // Адрес фото в окне просмотра.
  const [photo, setPhoto] = useState('')
  useEffect(() => {
    if (!api) return
    let current = true
    api.rows(id).then((next) => { if (current) setData(next) }, () => {})
    return () => { current = false }
  }, [api, id])

  const byKey = new Map(data?.rows.map((row) => [stockKey(row), row]))
  const lines = items.map((item) => {
    const row = byKey.get(stockKey(item))
    // Артикул, название и размеры — сначала из накладной: строку заказа могли поправить после отправки, а получатель принимал
    // то, что отправили.
    const saved: Record<string, string> = { article: item.article, name: item.name, sizes: item.sizes }
    const stage = progressState(progress.filter((own) => stockKey(own) === stockKey(item))) ?? itemStage(item, bill, status === 'accepted' && decision !== undefined)
    return { item, row, stage, value: (key: string) => saved[key] || row?.cells[key] || '' }
  })
  // Столбец, пустой у всех строк, не показывается.
  const fields = (data?.fields.length ? data.fields : SAVED_FIELDS).filter((field) => lines.some((line) => line.value(field.key)))
  const hasPhotos = lines.some((line) => line.row?.photo)
  const hasBoxes = lines.some((line) => line.row?.boxCode)

  const now = new Date()
  const sent = [createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')
  const decidedAt = createdText(bill.decidedAt ?? '', now)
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
        </div>
      </div>
      <nav className="mk-path" aria-label="Путь накладной">
        <Stop n={1} label="Отправлена" state="done" note={sent} />
        <Line done />
        {status === 'sent' ? <Stop n={2} label="Приёмка" state="current" />
          : status === 'accepted' ? <Stop n={2} label="Принята" state="done" note={decidedAt} />
          : <Stop n={2} label="Отклонена" state="rejected" note={decidedAt} />}
        {step && step !== 'rejected' && <>
          <Line done={step !== 'sent'} />
          <Stop n={3} label="В обороте" state={step === 'sent' ? 'ahead' : step === 'circulate' ? 'current' : 'done'} />
          <Line done={step === 'handover' || step === 'done'} />
          <Stop n={4} label="У клиента" state={step === 'done' ? state?.label === 'У клиента' ? 'done' : 'current' : step === 'handover' ? 'current' : 'ahead'} />
        </>}
      </nav>
      <div className="mk-head-actions">
        {status !== 'sent' && <ShipmentBadge status={state?.status ?? status} items={items} label={state?.label} tone={state?.tone} />}
        {decision && <BillDecision side={decision} bill={bill} back={back} step={step} acting={acting} act={act} error={error} setError={setError} />}
      </div>
    </header>
    {children}
    {status === 'rejected' && (why || decision) && <p className="alert mk-bill-note">{[why && `${why}.`, decision && `Коды вернулись ${decision.back}.`].filter(Boolean).join(' ')}</p>}
    {state?.tip && <p className="alert mk-bill-note">{state.tip}</p>}
    {partial && decision && <div className="alert warn mk-bill-note"><div className="alert-body">
      <div>{given ? 'Непринятые коды' : 'Принятые коды у вас, остальные'} вернулись {decision.back}.</div>
      <div>{absentText(bill)}</div>
    </div></div>}
    <div className="dir-table-wrap mk-table-wrap">
      {/* Классы столбцов и закрепление — как у таблицы заказа (MarkingPage); «Операций» нет. */}
      <table aria-label="Строки накладной" className={['sheet mk-table mk-has-marks', fields.some((field) => field.key === 'article') && 'mk-pin-article', hasPhotos && 'mk-has-photo'].filter(Boolean).join(' ')}>
        <thead><tr>
          <th title="Номер строки">№</th>
          {hasPhotos && <th className="mk-photo">Фото</th>}
          {fields.map(({ key, title }) => <th key={key} className={key === 'article' ? 'mk-article' : undefined}>
            <div className="mk-th-box"><span className="mk-th" title={SHORT_TITLES[key] ? title : undefined}>{SHORT_TITLES[key] ?? title}</span></div>
          </th>)}
          {hasBoxes && <th className="mk-box">Код коробки</th>}
          <th className="mk-marks">Коды</th>
          <th className="mk-stage">Статус</th>
        </tr></thead>
        <tbody>{lines.map(({ item, row, stage, value }, index) => <tr key={stockKey(item)}>
          <td className="mk-row-no" title={`Строка ${item.sourceRow} в файле`}>{index + 1}</td>
          {hasPhotos && <td className="mk-photo">{api && row?.photo && <button type="button" className="mk-thumb" aria-label={`Фото строки ${index + 1}`}
            onClick={() => setPhoto(api.photoUrl(id, item.fileId, item.sourceRow))}><img src={row.photo} alt="" /></button>}</td>}
          {fields.map(({ key }) => <td key={key} className={key === 'article' ? 'mk-article' : undefined}>{value(key) || dash}</td>)}
          {hasBoxes && <td className="mk-box">{row?.boxCode || dash}</td>}
          <td className="mk-marks">{item.missing ? itemCountText(item) : codesText(item.count)}</td>
          {/* Подсказка — только при наведении, поэтому диктору причина — описанием ячейки. */}
          <td className="mk-stage" aria-description={stage.tip || undefined}><span className={`badge ${stage.tone}`} data-tip={stage.tip || undefined}>{stage.label}</span></td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="mk-bottombar">
      <span className="mk-bottombar-end"><span>{rowsText(items.length)} · {codesText(bill.codeCount)}</span></span>
    </div>
    {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
  </section>
}
