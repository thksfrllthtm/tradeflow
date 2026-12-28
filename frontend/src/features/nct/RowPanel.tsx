import { ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { Drawer } from '@/shared/components/Drawer/Drawer'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'
import { AlertIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, ExternalIcon, MoreIcon } from '@/shared/components/icons'
import { formatRuTime } from '@/shared/lib/dates'
import { plural } from '@/shared/lib/plural'
import { formatCode } from '@/shared/tnved/codes'
import { batchCommon, editable, fieldLabels, manufacturerPatch, needsAction, neighborError, remarksByField, rowNumbers, sameErrorRows, sendable, statusLabels, statusTone } from './nct'
import { NctFields, NctHistory, NctRow, NctStatus, NctUnit, nctApi } from './nctApi'
import { OktruPicker } from './OktruPicker'
import { CountryPicker } from './CountryPicker'
import './nct.css'
import './RowPanel.css'

const rowsWord = (count: number) => plural(count, 'строка', 'строки', 'строк')

// Изменённые поля черновика (без пробелов по краям). ОКТРУ, выбранный в панели, — всегда: выбор его подтверждает,
// даже если код тот же.
export function draftPatch(fields: NctFields, edits: Partial<NctFields>): Partial<NctFields> {
  const patch: Partial<NctFields> = {}
  for (const [key, value] of Object.entries(edits) as [keyof NctFields, string][]) {
    const next = value.trim()
    if (next !== fields[key] || key === 'oktru') patch[key] = next
  }
  return patch
}

// Правка для строки с той же ошибкой: только поля замечаний (keys). Производитель меняется и в её наименованиях
// (manufacturerPatch), одинаковые наименования меняются все три — как правка в самой панели. GTIN в другую строку не
// переносится никогда: у каждой строки он свой.
export function sameErrorPatch(target: NctRow, patch: Partial<NctFields>, keys: (keyof NctFields)[]): Partial<NctFields> {
  const { fields } = target
  const result: Partial<NctFields> = keys.includes('a4282e5d') && patch.a4282e5d !== undefined ? manufacturerPatch(fields, patch.a4282e5d) : {}
  for (const key of keys) if (key !== 'a4282e5d' && key !== 'gtin' && patch[key] !== undefined) result[key] = patch[key]
  const linked = fields.name_kk === fields.name_ru && fields.short_name_ru === fields.name_ru
  if (linked && result.name_ru !== undefined) for (const key of ['name_kk', 'short_name_ru'] as const) if (!keys.includes(key)) result[key] = result.name_ru
  return result
}

// Строки с той же ошибкой, которые уйдут вместе с этой: правка касается полей замечаний — только те, кому она что-то
// меняет; замечания без полей (ошибка текстом) или правки нет — все (решает галочка).
export function sameTargets(same: NctRow[], patch: Partial<NctFields>, keys: (keyof NctFields)[]): NctRow[] {
  if (keys.length === 0 || Object.keys(patch).length === 0) return same
  return same.filter((item) => Object.keys(sameErrorPatch(item, patch, keys)).length > 0)
}

// Когда НКТ поставил текущий статус: последняя такая запись истории (история — по времени); нет — ''.
export function statusTime(history: NctHistory[], status: NctStatus): string {
  return [...history].reverse().find((item) => item.status === status)?.createdAt ?? ''
}

// Запись истории: «17.11 16:42 — На доработке: комментарий».
export function historyLine(item: NctHistory): string {
  const date = new Date(item.createdAt)
  return `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${formatRuTime(date)} — ${statusLabels[item.status] ?? item.status}${item.comment ? `: ${item.comment}` : ''}`
}

// Когда пришёл ответ: «сегодня в 16:42», иначе «17.11 в 16:42».
export function whenText(iso: string, now = new Date()) {
  const date = new Date(iso)
  if (!iso || Number.isNaN(date.getTime())) return ''
  const day = date.toDateString() === now.toDateString() ? 'сегодня' : date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })
  return `${day} в ${formatRuTime(date)}`
}

// Код атрибута из замечания → поле заявки (measure — единица с количеством); null — поля нет, отправить его бэкенд не умеет.
const fieldOf = (row: NctRow, code: string): keyof NctFields | null => code === 'measure' ? 'measure_unit' : code in row.fields ? code as keyof NctFields : null

export type RowPanelProps = {
  // Строка и вся партия: номер «Строка 34 из 39», соседние ошибки, та же ошибка, «как у партии».
  row: NctRow
  rows: NctRow[]
  // История статусов этой строки (по времени, как отдаёт сервер).
  history?: NctHistory[]
  // Единицы компании (настройки) и страны справочника НКТ.
  units: string[]
  countries: NctUnit[]
  // Идёт действие страницы и его ключ (спиннер на кнопке) — как RowActions в NctBatchPage.
  busy: boolean
  running: string
  // Код атрибута: при открытии фокус на его поле («Заполнить» из таблицы).
  focus?: string
  // Почему отправка выключена (нет ключа API компании); пусто — можно отправлять.
  sendOff?: string
  // Предыдущая/следующая строка с ошибкой.
  onNavigate: (rowId: number) => void
  onClose: () => void
  // Сохранение строки (true — сохранено); ошибку показывает страница.
  save: (row: NctRow, patch: Partial<NctFields>, confirmed?: boolean) => Promise<boolean>
  // Отправка в НКТ: страница спросит подтверждение и отправит.
  send: (rowIds: number[]) => Promise<void>
  // question — вопрос перед действием; null — без вопроса.
  act: (question: ConfirmOptions | null, action: () => Promise<void>, key?: string) => void
}

// Боковая панель строки партии: ответ НКТ с полями для исправления, все поля заявки, как в инвойсе, действия с заявкой.
// Правка — черновиком в панели (не по уходу из поля): страница перечитывает партию каждые 4–30 с, ввод не теряется.
export function RowPanel({ row, rows, history = [], units, countries, busy, running, focus, sendOff, onNavigate, onClose, save, send, act }: RowPanelProps) {
  const ask = useConfirm()
  // Черновик — только изменённые поля; сбрасывается при смене строки, а не при обновлении партии.
  const [edits, setEdits] = useState<Partial<NctFields>>({})
  // Правка, сохранённая в этой строке, но не во всех строках с той же ошибкой: после перечитывания партии она уже
  // не отличается от полей строки — держим её, чтобы «Сохранить» можно было нажать снова.
  const [unsaved, setUnsaved] = useState<Partial<NctFields>>({})
  const [applySame, setApplySame] = useState(true)
  const [shownId, setShownId] = useState(row.id)
  if (shownId !== row.id) { setShownId(row.id); setEdits({}); setUnsaved({}); setApplySame(true) }
  const [pending, setPending] = useState<'' | 'save' | 'send'>('')
  // ТН ВЭД вне ввода — группами 4-2-3-1, в фокусе — как есть.
  const [tnvedFocus, setTnvedFocus] = useState(false)
  // Производитель до правки: при уходе из поля он меняется и в наименованиях (manufacturerPatch).
  const makerBefore = useRef('')
  const body = useRef<HTMLDivElement>(null)
  const more = usePopover()

  const values = { ...row.fields, ...edits }
  const patch = { ...unsaved, ...draftPatch(row.fields, edits) }
  const dirty = Object.keys(patch).length > 0
  const canEdit = editable(row.status)
  const remarks = remarksByField(row)
  const details = row.statusDetail.revisionDetails ?? []
  const detail = row.statusDetail
  const duplicates = row.duplicates.length > 0 && row.status === 'underRevision'
  const notes = [row.error, detail.comment, !row.duplicates.length && detail.reason,
    detail.photoModeration && `Фото: ${detail.photoModeration.score}% — ${detail.photoModeration.comment}`].filter(Boolean) as string[]
  const same = useMemo(() => sameErrorRows(rows, row).filter((item) => editable(item.status) && item.duplicates.length === 0), [rows, row])
  const keys = Object.keys(remarks) as (keyof NctFields)[]
  const targets = applySame && canEdit ? sameTargets(same, patch, keys) : []
  const common = useMemo(() => batchCommon(rows), [rows])
  const asBatch = (list: { value: string }[], value: string) => rows.length > 1 && list[0]?.value === value.trim() ? <em>как у партии</em> : null
  const prev = neighborError(rows, row.id, -1)
  const next = neighborError(rows, row.id, 1)

  const oktruConfirmed = row.oktruConfirmed || edits.oktru !== undefined
  // Заявка уже в НКТ — «Отправить ещё раз» (как «Отправить повторно» в таблице); черновик — «Отправить в НКТ», если
  // после сохранения его можно отправить.
  const resend = canEdit && row.status !== 'draft' && row.requestId !== null && row.duplicates.length === 0 && values.oktru !== ''
  const canSend = resend || sendable({ ...row, fields: values, oktruConfirmed })
  const ids = [row.id, ...targets.map((item) => item.id)]
  const sendLabel = resend ? `Отправить ещё раз: ${ids.length} ${rowsWord(ids.length)}` : ids.length > 1 ? `Отправить в НКТ: ${ids.length} ${rowsWord(ids.length)}` : 'Отправить в НКТ'

  // При открытии с «Заполнить» — фокус на поле атрибута (первое такое — в блоке ошибки). Drawer уже забрал фокус
  // себе: его эффект (дочерний) выполняется раньше этого.
  useEffect(() => {
    if (!focus) return
    const target = body.current?.querySelector<HTMLElement>(`[data-focus="${focus === 'measure' ? 'measure_unit' : focus}"]`)
    const control = target?.matches('input, select, button') ? target : target?.querySelector<HTMLElement>('input, select, button')
    control?.focus()
  }, [row.id, focus])

  // Несохранённая правка не пропадает молча: закрыть или перейти к другой строке — после вопроса.
  const leave = async (then: () => void) => {
    if (dirty && !(await ask({ title: `Изменения в строке ${row.sourceRow} не сохранены. Уйти без сохранения?`, action: 'Не сохранять', danger: true, cancel: 'Продолжить правку' }))) return
    then()
  }

  const set = (key: keyof NctFields, value: string) => setEdits((current) => {
    const base = { ...row.fields, ...current }
    // Одинаковые наименования (так их заполняет загрузка инвойса) меняются вместе — как правка в таблице.
    if (key === 'name_ru' && base.name_kk === base.name_ru && base.short_name_ru === base.name_ru) return { ...current, name_ru: value, name_kk: value, short_name_ru: value }
    return { ...current, [key]: value }
  })
  const makerDone = () => {
    if (values.a4282e5d === makerBefore.current) return
    const names = manufacturerPatch({ ...values, a4282e5d: makerBefore.current }, values.a4282e5d)
    setEdits((current) => ({ ...current, ...names }))
  }

  // Сохранить строку, затем — те же поля замечаний в строках с той же ошибкой (если галочка). false — что-то не
  // сохранилось (ошибку показала страница): не отправляем, черновик остаётся — повторное сохранение тем же патчем безвредно.
  // ponytail: запрос на строку; общий запрос на сервере — если таких строк станут десятки.
  async function saveAll() {
    if (dirty && !(await save(row, patch, patch.oktru !== undefined ? true : undefined))) return false
    for (const target of targets) {
      const part = sameErrorPatch(target, patch, keys)
      if (Object.keys(part).length > 0 && !(await save(target, part, part.oktru !== undefined ? true : undefined))) {
        setUnsaved(patch)
        return false
      }
    }
    setEdits({})
    setUnsaved({})
    return true
  }
  async function submit(andSend: boolean) {
    setPending(andSend ? 'send' : 'save')
    try {
      if (await saveAll() && andSend) await send(ids)
    } finally {
      setPending('')
    }
  }

  // Поле атрибута: в блоке ошибки и в своём разделе — один и тот же черновик.
  const control = (key: keyof NctFields, label: string): ReactNode => {
    const remark = remarks[key]
    const invalid = remark ? true : undefined
    if (key === 'oktru') {
      if (row.oktruState === 'pending') return <span className="nct-pending pulse">Подбор…</span>
      // Код, выбранный поиском по справочнику, без названия под рукой — пока не сохранён, показываем код.
      const shown = edits.oktru === undefined || edits.oktru === row.fields.oktru ? row : { ...row, fields: { ...row.fields, oktru: edits.oktru }, oktruName: '' }
      return <span data-focus="oktru" className="rp-control">
        <OktruPicker row={shown} disabled={!canEdit} remark={remark} onChoose={(code) => setEdits((current) => ({ ...current, oktru: code }))} />
      </span>
    }
    if (key === 'country') return <span data-focus="country" className="rp-control">
      <CountryPicker value={values.country} countries={countries} label={label} disabled={!canEdit} remark={remark} onChoose={(country) => set('country', country)} />
    </span>
    if (key === 'measure_unit') return <select data-focus="measure_unit" value={values.measure_unit} aria-invalid={invalid} onChange={(event) => set('measure_unit', event.target.value)}>
      {/* Единица строки, которой нет в настройках, остаётся в списке. */}
      {(units.includes(values.measure_unit) ? units : [values.measure_unit, ...units]).map((name) => <option key={name} value={name}>{name || '—'}</option>)}
    </select>
    if (key === 'tnved') return <input data-focus="tnved" className="rp-mono" value={tnvedFocus ? values.tnved : formatCode(values.tnved)} aria-invalid={invalid}
      onFocus={() => setTnvedFocus(true)} onBlur={() => setTnvedFocus(false)} onChange={(event) => set('tnved', event.target.value)} />
    return <input data-focus={key} value={values[key]} aria-invalid={invalid} onChange={(event) => set(key, event.target.value)}
      onFocus={key === 'a4282e5d' ? () => { makerBefore.current = values.a4282e5d } : undefined} onBlur={key === 'a4282e5d' ? makerDone : undefined} />
  }
  const field = (key: keyof NctFields, label: string, extra?: ReactNode, hint?: ReactNode) => <label className="drawer-field">
    <span>{label}{extra}</span>{control(key, label)}{hint && <span className="drawer-hint">{hint}</span>}
  </label>

  // Действия с заявкой, которые раньше стояли под статусом в таблице, — меню «Ещё» в шапке.
  const extra = [
    row.status === 'readyToPublish' && { key: `publish-${row.id}`, label: 'Опубликовать', question: null, action: () => nctApi.publish(row.id) },
    row.status === 'creating' && row.error && { key: `reset-${row.id}`, label: 'Сбросить',
      question: { title: 'Заявки на портале НКТ точно нет? Строка снова станет неотправленной.', action: 'Сбросить' }, action: () => nctApi.reset(row.id) },
    row.status === 'rejected' && !row.ntin && { key: `recreate-${row.id}`, label: 'Создать заново',
      question: { title: `Создать заявку заново? Прежняя заявка ${row.requestId ?? ''} останется на портале отклонённой, строка вернётся в «Не отправлена» — поправьте поля и отправьте снова.`, action: 'Создать заново' },
      action: () => nctApi.recreate(row.id) },
    row.status === 'onModeration' && row.requestId !== null && { key: `cancel-${row.id}`, label: 'Отозвать с модерации',
      question: { title: `Отозвать заявку ${row.requestId} с модерации? Она станет «Отозвано» — поля можно будет поправить и отправить снова.`, action: 'Отозвать' },
      action: () => nctApi.cancel(row.id) },
    row.requestId !== null && ['new', 'underRevision', 'cancelled'].includes(row.status) && { key: `delete-${row.id}`, label: 'Удалить заявку в НКТ', danger: true,
      question: { title: `Удалить заявку ${row.requestId} в НКТ? Строка вернётся в «Не отправлена» — поправьте поля и отправьте новой заявкой.`, action: 'Удалить', danger: true },
      action: () => nctApi.deleteRequest(row.id) },
  ].filter(Boolean) as { key: string; label: string; danger?: boolean; question: ConfirmOptions | null; action: () => Promise<void> }[]

  const heading = row.error ? 'Ошибка отправки' : row.status === 'rejected' ? 'НКТ отклонил заявку' : row.status === 'cancelled' ? 'Заявка отозвана' : 'НКТ вернул заявку'
  // Время — из истории статусов, а не updatedAt: тот меняется при любом сохранении строки.
  const when = whenText(statusTime(history, row.status))
  const fillable = details.some((item) => fieldOf(row, item.attributeCode))
  const sameNums = rowNumbers(same.map((item) => item.sourceRow))
  const sameText = fillable
    ? `Заполнить так же ${plural(same.length, 'в строке', 'в строках', 'в строках')} ${sameNums}: там та же ошибка`
    : `Отправить и ${plural(same.length, 'строку', 'строки', 'строки')} ${sameNums}: там та же ошибка`

  const title = <>Строка {row.sourceRow} из {rows.length}<span className={`badge ${statusTone[row.status]}`}>{statusLabels[row.status]}</span></>
  const subtitle = <>
    <Button variant="link" className="rp-nav" disabled={!prev} onClick={() => prev && void leave(() => onNavigate(prev.id))}><ChevronUpIcon size={14} />Предыдущая ошибка</Button>
    <Button variant="link" className="rp-nav" disabled={!next} onClick={() => next && void leave(() => onNavigate(next.id))}>Следующая ошибка<ChevronDownIcon size={14} /></Button>
    {extra.length > 0 && <>
      <IconButton ref={more.anchor} tone="ghost" size="sm" className="rp-more" label="Ещё действия с заявкой" aria-haspopup="menu" aria-expanded={more.open}
        disabled={busy} loading={extra.some((item) => running === item.key)} onClick={more.toggle}><MoreIcon size={16} /></IconButton>
      <Menu anchor={more.anchor} open={more.open} onClose={more.close} align="end">
        {extra.map((item) => <MenuItem key={item.key} danger={item.danger} onClick={() => act(item.question, item.action, item.key)}>{item.label}</MenuItem>)}
      </Menu>
    </>}
  </>

  const footer = <>
    {canEdit && <>
      {canSend && <Button onClick={() => void submit(true)} disabled={busy || pending !== '' || !!sendOff} loading={pending === 'send' || running === 'send'}
        title={sendOff || undefined}>{sendLabel}</Button>}
      <Button variant={canSend ? 'secondary' : 'primary'} onClick={() => void submit(false)} disabled={busy || pending !== '' || !dirty} loading={pending === 'save'}>
        {canSend ? 'Сохранить без отправки' : 'Сохранить'}
      </Button>
    </>}
    <span className="rp-hint"><kbd>Esc</kbd> закрыть</span>
  </>

  return <Drawer className="row-panel" title={title} subtitle={subtitle} footer={footer} onClose={() => void leave(onClose)}>
    <div ref={body}>
      {/* Строку, которую НКТ править не даёт, — только смотреть: disabled у fieldset отключает все поля. */}
      <fieldset className="drawer-fields" disabled={!canEdit}>
        <h3 className="rp-title">{row.fields.name_ru || row.source.name}</h3>
        {(row.requestId !== null || row.productUrl) && <p className="rp-meta">
          {row.requestId !== null && <>Заявка {row.requestId}. </>}
          {row.productUrl && <a href={row.productUrl} target="_blank" rel="noreferrer">Открыть карточку в НКТ<ExternalIcon size={14} /></a>}
        </p>}

        {(needsAction(row) || duplicates) && <section className={`nct-response rp-error ${row.error || row.status === 'rejected' ? 'error' : 'warn'}`} aria-label="Ответ НКТ">
          <b><AlertIcon size={16} />{heading}{when && ` ${when}`}</b>
          {details.map((item, index) => {
            const key = fieldOf(row, item.attributeCode)
            return <div className="rp-remark" key={index}>
              {/* Атрибут, которого нет среди полей заявки, — только код и текст: отправить его бэкенд не умеет. */}
              {key ? field(key, fieldLabels[key]) : <span className="rp-code">{item.attributeCode}</span>}
              <p>{item.comment}</p>
            </div>
          })}
          {notes.map((text, index) => <p key={index}>{text}</p>)}
          {duplicates && <>
            <p>Похожие карточки в НКТ — выберите существующую или продолжите с новой:</p>
            <ul className="nct-dups">{[...row.duplicates].sort((a, b) => b.similarity - a.similarity).map((item) => <li key={item.ntin || item.orderNumber}>
              <span className="nct-dup-score">{item.similarity.toFixed(0)}%</span>
              <span className="nct-dup-name" title={item.name}>{item.name.trim()}{item.brand && <small> · {item.brand}</small>}</span>
              <code className="nct-dup-ntin">{item.ntin}</code>
              <Button variant="secondary" size="sm" disabled={busy || !item.ntin} loading={running === `use-${row.id}-${item.ntin}`}
                onClick={() => act({ title: `Использовать существующую карточку ${item.ntin}? Новая карточка не будет создана.`, action: 'Использовать' }, () => nctApi.decide(row.id, 'USE_EXISTING', item.ntin), `use-${row.id}-${item.ntin}`)}>Использовать</Button>
            </li>)}</ul>
            <div><Button variant="secondary" size="sm" disabled={busy} loading={running === `continue-${row.id}`}
              onClick={() => act({ title: 'Продолжить модерацию с новой карточкой?', action: 'Продолжить' }, () => nctApi.decide(row.id, 'CONTINUE'), `continue-${row.id}`)}>Продолжить с новой карточкой</Button></div>
          </>}
          {canEdit && same.length > 0 && <label className="rp-check">
            <input type="checkbox" checked={applySame} onChange={(event) => setApplySame(event.target.checked)} />{sameText}
          </label>}
        </section>}

        <section className="drawer-section">
          <h3>Наименования для НКТ</h3>
          {field('name_ru', 'Полное, на русском')}
          {field('short_name_ru', 'Краткое, на русском')}
          {field('name_kk', 'Полное, на казахском')}
        </section>

        <section className="drawer-section">
          <h3>Классификация</h3>
          <div className="rp-class">
            <div className="card card-pad rp-card">
              <span className="rp-caption">ОКТРУ</span>
              {control('oktru', 'ОКТРУ')}
              {row.oktruState !== 'pending' && values.oktru && <span className="drawer-hint">
                {oktruConfirmed ? <span className="nct-confirmed"><CheckIcon size={14} />подтверждён</span> : 'предложен — выберите, чтобы подтвердить'}
              </span>}
            </div>
            <label className="card card-pad rp-card">
              <span className="rp-caption">ТН ВЭД</span>
              {control('tnved', 'ТН ВЭД')}
            </label>
          </div>
        </section>

        <section className="drawer-section">
          <h3>Производитель и учёт</h3>
          {field('a4282e5d', 'Производитель', asBatch(common.manufacturers, values.a4282e5d))}
          <div className="drawer-row">
            {field('country', 'Страна', asBatch(common.countries, values.country))}
            {field('measure_unit', 'Единица', asBatch(common.units, values.measure_unit), `код ${values.quantity || '—'}`)}
          </div>
          {field('gtin', 'GTIN')}
        </section>

        <section className="drawer-section">
          <h3>Как в инвойсе</h3>
          <dl className="rp-source">
            <dt>Наименование</dt><dd>{row.source.name || '—'}</dd>
            <dt>ТН ВЭД</dt><dd>{row.source.hsCode ? <code>{formatCode(row.source.hsCode)}</code> : '—'}</dd>
            <dt>Производитель</dt><dd>{row.source.manufacturer || '—'}</dd>
          </dl>
        </section>

        {history.length > 0 && <section className="drawer-section">
          <h3>История</h3>
          <ul className="rp-history">{[...history].reverse().map((item, index) => <li key={index}>{historyLine(item)}</li>)}</ul>
        </section>}
      </fieldset>
    </div>
  </Drawer>
}
