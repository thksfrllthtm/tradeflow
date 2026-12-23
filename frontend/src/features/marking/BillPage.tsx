import { ReactNode, useEffect, useRef, useState } from 'react'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { PhotoLightbox } from '@/shared/components/PhotoLightbox/PhotoLightbox'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { MissingRow } from './importerShipmentsApi'
import { createdText } from './MarkingListPage'
import { RejectDialog, SHORT_TITLES } from './MarkingPage'
import { Line, Stop } from './MarkingPath'
import { MissingBoxesDialog } from './MissingBoxesDialog'
import { Bill, BillRows, RowBoxes, ShipmentItem, itemState } from './shipmentsApi'
import { ShipmentBadge, partialLabel } from './stock/ShipmentBadge'
import { codesText, filesText, itemCountText, missingText, rowsText, stockKey } from './stock/stockModel'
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
}
// undoable — приёмку ещё можно отменить (накладная импортёру).
export type DecisionBill = Bill & { undoable?: boolean }

// Вопрос перед «Принять» — один и тот же в таблице «Приёмки» и на странице накладной.
export const acceptQuestion = (bill: Bill): ConfirmOptions => ({
  title: `Принять накладную № ${bill.id}?`, action: 'Принять',
  text: `${rowsText(bill.items.length)}, ${codesText(bill.codeCount)}. Если приехало не всё — выберите в накладной «Приехало не всё».`,
})

// Решение получателя (импортёра или клиента) по накладной в шапке: «Приехало не всё» (окно коробок), «Отклонить» (с причиной)
// и «Принять» (после подтверждения); у решённой — бейдж, у импортёра ещё «Отменить приёмку», пока можно (undoable). После запроса — и при ошибке: накладную могли уже решить (409) — накладные
// перечитываются. Ошибка живёт на странице (setError): получатель мог уйти в список, а отправитель — забрать накладную.
// Окна закрываются только после ответа «готово»: при ошибке введённое остаётся в них.
// Накладная решилась на глазах — кнопок больше нет: фокус на страницу накладной, итог — диктору.
function BillDecision({ side: { api }, bill, locked, reload, error, setError }: { side: DecisionSide; bill: DecisionBill; locked: boolean; reload: () => Promise<void>; error: string; setError: (text: string) => void }) {
  const ask = useConfirm()
  const [busy, setBusy] = useState<'accept' | 'reject' | 'missing' | 'undo' | ''>('')
  const [rejecting, setRejecting] = useState(false)
  const [missing, setMissing] = useState(false)
  // Ждала ли накладная решения на этой странице: сразу или после отмены приёмки.
  const [shown, setShown] = useState(bill.status)
  const before = useRef(bill.status)
  const result = useRef<HTMLParagraphElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const waiting = bill.status === 'sent'
  const decided = shown === 'sent' && !waiting
  // Накладную решили, пока окно открыто (409), — окна больше нет, ошибка — тостом.
  const missingOpen = missing && waiting

  useEffect(() => {
    if (waiting) setShown('sent')
    if (before.current === bill.status) return
    before.current = bill.status
    const active = document.activeElement
    // Фокус был на исчезнувшей кнопке; ушёл в другое место — не отнимаем.
    if (!active || active === document.body || !active.isConnected) result.current?.closest<HTMLElement>('.mk-bill')?.focus()
  }, [bill.status])

  async function decide(kind: 'accept' | 'reject' | 'missing' | 'undo', action: () => Promise<unknown>) {
    setBusy(kind)
    setError('')
    try {
      await action()
      if (alive.current) { setRejecting(false); setMissing(false) }
    } catch (reason) {
      setError(errorMessage(reason))
    }
    await reload()
    if (alive.current) setBusy('')
  }

  async function accept() {
    if (await ask(acceptQuestion(bill))) await decide('accept', () => api.accept(bill.id, bill.codeCount))
  }
  async function undo() {
    if (api.undo && await ask({ title: `Отменить приёмку накладной № ${bill.id}?`, action: 'Отменить приёмку', cancel: 'Не отменять',
      text: 'Накладная снова будет ждать вашего решения.' })) await decide('undo', () => api.undo!(bill.id))
  }

  return <>
    <p className="sr-only" role="status" ref={result}>{decided ? (bill.status === 'accepted' ? 'Передача принята' : 'Передача отклонена') : ''}</p>
    {waiting && <>
      <Button variant="secondary" disabled={locked || busy !== ''} onClick={() => { setError(''); setMissing(true) }}>Приехало не всё</Button>
      <Button variant="secondary" loading={busy === 'reject'} disabled={locked || busy !== ''} onClick={() => setRejecting(true)}>Отклонить</Button>
      <Button loading={busy === 'accept'} disabled={locked || busy !== ''} onClick={() => void accept()}>Принять</Button>
    </>}
    {bill.status === 'accepted' && bill.undoable && api.undo && <Button variant="secondary" loading={busy === 'undo'} disabled={locked || busy !== ''} onClick={() => void undo()}>Отменить приёмку</Button>}
    {rejecting && waiting && <RejectDialog title="Отклонить передачу" busy={busy === 'reject'} onCancel={() => { if (!busy) setRejecting(false) }}
      onReject={(note) => void decide('reject', () => api.reject(bill.id, note, bill.codeCount))} />}
    {missingOpen && <MissingBoxesDialog title="Приехало не всё" shipmentId={bill.id} rows={bill.items} load={api.boxes} busy={busy !== ''} error={error} onClose={() => { setMissing(false); setError('') }}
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
// на весь экран (только чтение), нижняя строка. kind — другая сторона («Логистика · 575»), back — адрес списка, decision — решение
// получателя (логисту — ничего: решает он в «Маркировках»), children — сообщения страницы под шапкой. Другая накладная — другой key.
export function BillPage({ bill, kind, back, decision, locked, reload, error, setError, children }: {
  bill: DecisionBill; kind: string; back: string; decision?: DecisionSide; locked: boolean
  reload: () => Promise<void>; error: string; setError: (text: string) => void; children?: ReactNode
}) {
  const { id, status, items } = bill
  const api = decision?.api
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
    return { item, row, stage: itemStage(item, bill, status === 'accepted' && decision !== undefined), value: (key: string) => saved[key] || row?.cells[key] || '' }
  })
  // Столбец, пустой у всех строк, не показывается.
  const fields = (data?.fields.length ? data.fields : SAVED_FIELDS).filter((field) => lines.some((line) => line.value(field.key)))
  const hasPhotos = lines.some((line) => line.row?.photo)
  const hasBoxes = lines.some((line) => line.row?.boxCode)
  const files = [...new Map(items.map((item) => [item.fileId, item.fileName])).values()]

  const now = new Date()
  const sent = [createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')
  const decidedAt = createdText(bill.decidedAt ?? '', now)
  const partial = status === 'accepted' && partialLabel(status, items) !== null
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
      </nav>
      <div className="mk-head-actions">
        {status !== 'sent' && <ShipmentBadge status={status} items={items} />}
        {decision && <BillDecision side={decision} bill={bill} locked={locked} reload={reload} error={error} setError={setError} />}
      </div>
    </header>
    {children}
    {status === 'rejected' && (why || decision) && <p className="alert mk-bill-note">{[why && `${why}.`, decision && `Коды вернулись ${decision.back}.`].filter(Boolean).join(' ')}</p>}
    {partial && decision && <div className="alert warn mk-bill-note"><div className="alert-body">
      <div>Принятые коды у вас, остальные вернулись {decision.back}.</div>
      <div>{absentText(bill)}</div>
    </div></div>}
    <div className="dir-table-wrap mk-table-wrap">
      {/* Классы столбцов и закрепление — как у таблицы заказа (MarkingPage); «Операций» нет. */}
      <table aria-label="Строки накладной" className={['sheet mk-table mk-has-marks', fields.some((field) => field.key === 'article') && 'mk-pin-article', hasPhotos && 'mk-has-photo'].filter(Boolean).join(' ')}>
        <thead><tr>
          <th title="Номер строки">№</th>
          {hasPhotos && <th className="mk-photo">Фото</th>}
          {files.length > 1 && <th>Файл</th>}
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
          {files.length > 1 && <td className="mk-bill-file" title={item.fileName}>{item.fileName}</td>}
          {fields.map(({ key }) => <td key={key} className={key === 'article' ? 'mk-article' : undefined}>{value(key) || dash}</td>)}
          {hasBoxes && <td className="mk-box">{row?.boxCode || dash}</td>}
          <td className="mk-marks">{item.missing ? itemCountText(item) : codesText(item.count)}</td>
          {/* Подсказка — только при наведении, поэтому диктору причина — описанием ячейки. */}
          <td className="mk-stage" aria-description={stage.tip || undefined}><span className={`badge ${stage.tone}`} data-tip={stage.tip || undefined}>{stage.label}</span></td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="mk-bottombar">
      <span className="mk-bill-files" data-tip={files.join('; ')}>{files.length === 1 ? files[0] : filesText(files.length)}</span>
      <span className="mk-bottombar-end"><span>{rowsText(items.length)} · {codesText(bill.codeCount)}</span></span>
    </div>
    {photo && <PhotoLightbox photos={[photo]} startIndex={0} onClose={() => setPhoto('')} />}
  </section>
}
