import { FocusEvent, Fragment, KeyboardEvent, MouseEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button, IconButton } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow, NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { CopyColumn } from '@/shared/components/CopyCode/CopyColumn'
import { excelCodeColumnHtml } from '@/shared/lib/excelColumn'
import { AlertIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon, DownloadIcon, ExternalIcon, MoreIcon, RestoreIcon, TrashIcon } from '@/shared/components/icons'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { downloadFile } from '@/shared/api/download'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { formatCode } from '@/shared/tnved/codes'
import { navigate, paths } from '@/shared/router/router'
import { isAdmin, User } from '@/shared/types/user'
import { batchCommon, batchStage, Counted, deleteBatchQuestion, duplicateNames, editable, fieldLabels, headerPlan, manufacturerPatch, matchesQuery, ntinSources, remarksByField,
  RowFilter, rowFilters, rowNumbers, sendable, statusLabels, statusTone, Step, waiting } from './nct'
import { NctBatch, NctFields, NctHistory, NctModuleStatus, NctRow, NctUnit, nctApi } from './nctApi'
import { OktruPicker } from './OktruPicker'
import { ActionMenu } from './ActionMenu'
import { countryLabel, CountryList, CountryPicker } from './CountryPicker'
import { Menu, MenuItem, Popover, usePopover } from '@/shared/components/Popover/Popover'
import '@/shared/styles/list-page.css'
import './nct.css'

// Пока НКТ или подбор ОКТРУ что-то делают, страница обновляется сама: часто сразу после отправки и пока
// подбирается ОКТРУ, реже — пока заявки на модерации (сервер сам опрашивает НКТ раз в несколько минут).
const fastPoll = 4000
const slowPoll = 30000
const afterSendMs = 60000

const rowsWord = (count: number) => plural(count, 'строка', 'строки', 'строк')
const requestsWord = (count: number) => plural(count, 'заявку', 'заявки', 'заявок')

type RowActions = {
  busy: boolean
  // Какое действие идёт (ключ из run) — спиннер на его кнопке.
  running: string
  save: (row: NctRow, patch: Partial<NctFields>, confirmed?: boolean) => Promise<boolean>
  confirm: (row: NctRow) => void
  // question — вопрос перед действием; null — без вопроса.
  act: (question: ConfirmOptions | null, action: () => Promise<void>, key?: string) => void
}

// Партия: строки инвойса — заявки в НКТ, все поля заявки прямо в таблице (правка в ячейке сохраняется сама).
// Вкладки — шаги работы со счётчиками; ответ НКТ — строкой под строкой таблицы.
export function NctBatchPage({ user, batchId, onLogout }: { user: User; batchId: number; onLogout: () => void }) {
  const [batch, setBatch] = useState<NctBatch | null>(null)
  const [moduleStatus, setModuleStatus] = useState<NctModuleStatus | null>(null)
  const [filter, setFilter] = useState<RowFilter>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // Идущее действие: ключ — чья кнопка показывает спиннер; пока оно идёт, остальные действия недоступны.
  const [running, setRunning] = useState('')
  const busy = running !== ''
  // Не пришла партия — сообщение над таблицей; итог и ошибка действия — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const ask = useConfirm()
  // Единицы компании из настроек — выбор в колонке «Единица»; коды — из справочника (для меню заголовка).
  const [units, setUnits] = useState<string[]>([])
  const [unitCodes, setUnitCodes] = useState<NctUnit[]>([])
  // Страны справочника НКТ — выбор в заголовке и ячейках колонки «Страна».
  const [countries, setCountries] = useState<NctUnit[]>([])
  const sentAt = useRef(0)

  const load = useCallback(() => nctApi.batch(batchId).then((next) => { setBatch(next); setLoadError(''); return next })
    .catch((reason) => { setLoadError(errorMessage(reason)); return null }), [batchId])

  useEffect(() => {
    // При открытии — попросить сервер опросить НКТ сейчас (Render мог спать, и таймер стоял).
    void nctApi.refresh().catch(() => undefined)
    void nctApi.status().then(setModuleStatus).catch(() => undefined)
    void nctApi.settings().then((saved) => setUnits(saved.units)).catch(() => undefined)
    void nctApi.units().then(setUnitCodes).catch(() => undefined)
    void nctApi.countries().then(setCountries).catch(() => undefined)
    void load()
  }, [load])

  const rows = useMemo(() => batch?.rows ?? [], [batch])
  const fast = rows.some((row) => row.oktruState === 'pending' || row.status === 'creating') || Date.now() - sentAt.current < afterSendMs
  const slow = rows.some(waiting)
  useEffect(() => {
    if (!batch || (!fast && !slow)) return
    const timer = window.setTimeout(() => void load(), fast ? fastPoll : slowPoll)
    return () => window.clearTimeout(timer)
  }, [batch, fast, slow, load])

  const sameNames = useMemo(() => duplicateNames(rows), [rows])
  const ntinFrom = useMemo(() => ntinSources(rows), [rows])
  const counts = useMemo(() => Object.fromEntries(rowFilters.map((item) => [item.value, rows.filter(item.test).length])) as Record<RowFilter, number>, [rows])
  const activeTest = rowFilters.find((item) => item.value === filter)!.test
  const visible = rows.filter((row) => activeTest(row) && matchesQuery(row, query))
  const picked = rows.filter((row) => selected.has(row.id))
  const toConfirm = picked.filter((row) => row.status === 'draft' && !row.oktruConfirmed && row.fields.oktru)
  const ready = rows.filter(rowFilters.find((item) => item.value === 'ready')!.test)
  const toSend = picked.length > 0 ? picked.filter(sendable) : ready
  // Отправка — с ключом компании партии: ключи других компаний не подходят.
  const configured = batch !== null && (moduleStatus?.companies.includes(batch.company) ?? false)

  async function run(action: () => Promise<string | void>, key = 'other') {
    setRunning(key); setError(''); setNotice('')
    try {
      const message = await action()
      if (message) setNotice(message)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRunning('')
    }
  }

  // Вопрос — до run: пока открыто окно подтверждения, кнопки не стоят со спиннером.
  const send = async (ids: number[]) => {
    if (ids.length === 0) return
    if (!(await ask({ title: `Отправить в НКТ ${ids.length} ${requestsWord(ids.length)}? Это настоящие заявки в Национальном каталоге товаров.`, action: 'Отправить' }))) return
    await run(async () => {
      await nctApi.send(ids)
      sentAt.current = Date.now()
      setSelected(new Set())
      await load()
      return `Отправляется ${ids.length} ${requestsWord(ids.length)}. Статусы обновятся здесь сами.`
    }, 'send')
  }

  const confirm = (ids: number[], key?: string) => run(async () => {
    const count = await nctApi.confirmRows(ids)
    setSelected(new Set())
    await load()
    return `ОКТРУ подтверждён в ${count} ${plural(count, 'строке', 'строках', 'строках')} (и в таких же строках инвойса).`
  }, key)

  const exportFile = (format: 'result' | 'import') => run(async () => {
    await downloadFile(nctApi.exportPath(batchId, format), format === 'import' ? 'Import.xlsx' : 'НКТ.xlsx')
  })

  // Единица или страна сразу во многих строках: в выбранных флажками, иначе — во всех строках партии; только в тех,
  // что можно править и где значение другое. По одной строке (тот же PATCH, что и правка ячейки).
  // ponytail: запрос на строку; общий запрос на сервере — если партии станут на сотни строк.
  const setForAll = async (key: 'measure_unit' | 'country', value: string) => {
    const what = key === 'country' ? 'страну' : 'единицу'
    const targets = (picked.length > 0 ? picked : rows).filter((row) => editable(row.status) && row.fields[key].toLowerCase() !== value.toLowerCase())
    const where = `${targets.length} ${plural(targets.length, 'строке', 'строках', 'строках')}${picked.length > 0 ? ' из выбранных' : ''}`
    if (targets.length > 0 && !(await ask({ title: `Поставить ${what} «${value}» в ${where}?`, action: 'Поставить' }))) return
    await run(async () => {
      if (targets.length === 0) return `Везде уже «${value}»`
      try {
        for (const row of targets) await nctApi.updateRow(row.id, { ...row.fields, [key]: value }, row.oktruConfirmed)
      } finally {
        await load()
      }
      return `${key === 'country' ? 'Страна' : 'Единица'} «${value}» — в ${where}`
    })
  }

  const remove = async () => {
    const question = deleteBatchQuestion(batch?.invoiceNumber || batch?.name || '', rows.filter((row) => row.requestId !== null).length, rows.filter((row) => row.ntin !== '').length)
    if (!(await ask({ ...question, action: 'Удалить партию' }))) return
    await run(async () => {
      await nctApi.removeBatch(batchId)
      navigate(paths.nct())
    })
  }

  // Правка ячейки: без общего «занято», чтобы фокус и ввод в соседних ячейках не прерывались.
  const actions: RowActions = {
    busy,
    running,
    save: async (row, patch, confirmed = row.oktruConfirmed) => {
      setError(''); setNotice('')
      try {
        await nctApi.updateRow(row.id, { ...row.fields, ...patch }, confirmed)
        await load()
        return true
      } catch (reason) {
        setError(`Строка ${row.sourceRow}: ${errorMessage(reason)}`)
        return false
      }
    },
    confirm: (row) => void confirm([row.id]),
    act: async (question, action, key) => {
      if (question && !(await ask(question))) return
      await run(async () => {
        await action()
        sentAt.current = Date.now()
        await load()
      }, key)
    },
  }

  function toggle(event: MouseEvent, id: number) {
    event.stopPropagation()
    setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  }

  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.id))
  const missingDictionaries = moduleStatus && (moduleStatus.dictionaries.oktru === 0 || moduleStatus.dictionaries.country === 0 || moduleStatus.dictionaries.measure_unit === 0)
  // Партию без отправленных заявок удаляет любой сотрудник раздела, отправленную — только администратор (сервер проверяет то же).
  const canDelete = batch !== null && (isAdmin(user) || (rows.length > 0 && rows.every((row) => row.requestId === null && row.status === 'draft')))
  const stage = batchStage(rows)
  const plan = headerPlan(rows)
  // Выбранные флажками отправляются кнопкой шага «отправить»; если её нет в шапке — отдельной вторичной.
  const extraSend = picked.length > 0 && stage !== 'done' && plan.primary?.kind !== 'send' && plan.secondary?.kind !== 'send'
  const created = batch ? new Date(batch.createdAt) : null

  const showTab = (value: RowFilter) => { setFilter(value); setSelected(new Set()) }
  // «Исправить N строк»: пока — вкладка «Нужно действие»; этап C добавит сюда открытие панели первой ошибки.
  const startFix = () => showTab('action')

  // NTIN всех строк столбцом, в порядке строк инвойса — тем же способом, что кнопка в заголовке колонки NTIN.
  const copyNtin = () => {
    setError(''); setNotice('')
    const ntins = [...rows].sort((a, b) => a.sourceRow - b.sourceRow).map((row) => row.ntin)
    if (!copyColumn(ntins.join('\n'), excelCodeColumnHtml(ntins))) { setError('Не удалось скопировать: браузер не дал доступ к буферу обмена'); return }
    setNotice(`Скопировано ${ntins.filter(Boolean).length} NTIN столбцом, в порядке строк инвойса. Можно вставлять в Excel.`)
  }

  const sendButton = (main: boolean) => <Button variant={main ? 'primary' : 'secondary'} onClick={() => void send(toSend.map((row) => row.id))}
    disabled={busy || toSend.length === 0 || !configured} loading={running === 'send'}
    title={!configured ? `Отправка выключена: на сервере нет ключа API НКТ компании ${batch?.company ?? ''}` : toSend.length === 0 ? 'Нет строк с подтверждённым ОКТРУ' : undefined}>
    {picked.length > 0 ? `Отправить выбранные в НКТ: ${toSend.length}`
      : main ? `Отправить в НКТ: ${toSend.length}` : `Отправить ${toSend.length} ${plural(toSend.length, 'готовую', 'готовые', 'готовых')} в НКТ`}
  </Button>

  // Кнопка шага из headerPlan: главная (main) или вторичная.
  const stepButton = (step: Step | null, main: boolean) => {
    if (!step) return null
    if (step.kind === 'fix') return <Button variant="danger" className="with-icon" icon={<AlertIcon />} onClick={startFix}>
      Исправить {step.count} {plural(step.count, 'строку', 'строки', 'строк')}</Button>
    if (step.kind === 'check') return <Button variant={main ? 'primary' : 'secondary'} onClick={() => showTab('check')}>Проверить ОКТРУ: {step.count}</Button>
    if (step.kind === 'send') return sendButton(main)
    return <DownloadSplit disabled={busy} onExport={(format) => void exportFile(format)} />
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="nct" onLogout={onLogout} />
    <section className="directory-page nct-page">
      <BackLink href={paths.nct()}>Все партии</BackLink>
      {/* Шапка партии — белая карточка: номер и этап, кнопки следующего шага, предупреждения, ход работы
          (у готовой партии — итоги) и общее для партии. */}
      <section className="card card-pad-lg nct-head" aria-label="Партия">
        <div className="nct-head-top">
          <div className="nct-head-title">
            <div className="nct-head-name">
              <h1>{batch ? batch.invoiceNumber || batch.name : 'Партия'}</h1>
              {stage !== 'empty' && <span className={`badge ${stageBadges[stage].tone}`}>{stageBadges[stage].label}</span>}
              {/* Без «каждые 30 секунд»: страница перечитывает партию, а НКТ сервер опрашивает реже. */}
              {(fast || slow) && <span className="nct-head-auto"><RestoreIcon size={14} />статусы обновляются сами</span>}
            </div>
            <p className="nct-head-sub">{batch && created ? <>{batch.company && `Компания ${batch.company}, `}{rows.length} {rowsWord(rows.length)}.
              Загружен <time dateTime={batch.createdAt}>{created.toLocaleDateString('ru-RU')} в {formatRuTime(created)}</time></> : 'Загружаем…'}</p>
          </div>
          {batch && <div className="nct-head-side">
            <div className="nct-head-actions">
              <MoreMenu exports={stage !== 'done'} canDelete={canDelete} busy={busy} onExport={(format) => void exportFile(format)} onDelete={() => void remove()} />
              {extraSend && sendButton(false)}
              {stage === 'done' ? <Button variant="secondary" className="with-icon" icon={<CopyIcon />} onClick={copyNtin}>Скопировать NTIN столбцом</Button>
                : stepButton(plan.secondary, false)}
              {stepButton(plan.primary, true)}
            </div>
            {plan.next && <p className="nct-head-next">Дальше: {plan.next}</p>}
          </div>}
        </div>
        {/* Постоянные предупреждения, подробности — в подсказке. */}
        {((moduleStatus && !configured) || missingDictionaries) && <div className="nct-head-warnings">
          {moduleStatus && !configured && <Alert tone="warn"><span title={`Проверять и выгружать можно; отправлять — нет, пока на сервере не задан NCT_API_KEY_${batch?.company ?? ''}`}>
            Отправка в НКТ выключена: на сервере нет ключа API компании {batch?.company}</span></Alert>}
          {missingDictionaries && <Alert tone="warn"><span title="Откройте «Справочники и настройки» на странице партий и загрузите шаблон НКТ">
            Справочники НКТ загружены не полностью</span></Alert>}
        </div>}
        {stage === 'done' ? <HeadTotals rows={rows} /> : stage !== 'empty' && <>
          <HeadProgress rows={rows} />
          <CommonForAll rows={rows} countries={countries} units={units} unitCodes={unitCodes} picked={picked.length} disabled={busy}
            onSet={(key, value) => void setForAll(key, value)} />
        </>}
      </section>

      {/* Итог действия — тостом. */}
      {loadError && <Alert>{loadError}</Alert>}
      {notice && <Toast tone="ok" onClose={() => setNotice('')}>{notice}</Toast>}
      {error && <Toast onClose={() => setError('')}>{error}</Toast>}

      <section className="card nct-card" aria-label="Строки партии">
        <div className="nct-filterbar">
          <SearchField className="nct-search" value={query} onChange={setQuery} placeholder="Наименование, ТН ВЭД, номер строки" label="Поиск по строкам" />
          <Segmented className="nct-tabs" role="radiogroup" label="Шаг" value={filter} onChange={(value) => { setFilter(value); setSelected(new Set()) }}
            options={rowFilters.map((item) => ({ value: item.value, label: item.label, count: counts[item.value] ?? 0,
              countTone: item.value === 'action' && counts.action > 0 ? 'warn' : undefined }))} />
          {picked.length > 0 && <div className="nct-selection" role="group" aria-label="Выбранные строки">
            <span>Выбрано <b>{picked.length}</b></span>
            {toConfirm.length > 0 && <Button variant="secondary" size="sm" icon={<CheckIcon size={14} />} onClick={() => void confirm(toConfirm.map((row) => row.id), 'confirm')}
              disabled={busy} loading={running === 'confirm'}>
              Подтвердить ОКТРУ · {toConfirm.length}
            </Button>}
            <button type="button" className="button-link" onClick={() => setSelected(new Set())}>Снять выбор</button>
          </div>}
        </div>

        <div className={batch ? 'dir-table-wrap' : 'dir-table-wrap dir-loading'}>
          <table className="sheet dir-table tall nct-table">
            <thead><tr>
              <th className="nct-check"><input type="checkbox" aria-label="Выбрать все строки вкладки" checked={allVisibleSelected}
                onChange={(event) => setSelected(new Set(event.target.checked ? visible.map((row) => row.id) : []))} /></th>
              <th className="nct-row-col">Стр.</th>
              <th className="nct-name-col">{fieldLabels.name_ru}</th>
              <th className="nct-oktru-col">ОКТРУ</th>
              <th className="nct-status-col">Статус</th>
              {/* Все строки партии по порядку, даже при фильтре (как в смете): вставка в инвойс рядом со строками не съедет. */}
              <th className="nct-ntin-col"><CopyColumn label="NTIN" text={() => rows.map((row) => row.ntin).join('\n')}
                html={() => excelCodeColumnHtml(rows.map((row) => row.ntin))} />NTIN</th>
              <th className="nct-tnved-col">ТН ВЭД</th>
              <th className="nct-country-col"><CountryHead countries={countries} disabled={busy} picked={picked.length} onSet={(country) => void setForAll('country', country)} /></th>
              <th className="nct-unit-col">
                <ActionMenu className="nct-head-menu" label="Единица" disabled={busy || units.length === 0}
                  title={picked.length > 0 ? 'Сменить единицу в выбранных строках' : 'Сменить единицу во всех строках партии'}
                  caption={picked.length > 0 ? `Поставить в выбранные строки (${picked.length})` : 'Поставить во все строки партии'}
                  items={units.map((name) => ({ key: name, label: name, detail: unitCodes.find((unit) => unit.name === name)?.code, onClick: () => void setForAll('measure_unit', name) }))} />
              </th>
              <th className="nct-maker-col">Производитель</th>
              <th className="nct-alt-col">{fieldLabels.name_kk}</th>
              <th className="nct-alt-col">{fieldLabels.short_name_ru}</th>
            </tr></thead>
            <tbody>
              {visible.length === 0 ? <EmptyRow colSpan={columns}>{!batch ? 'Загружаем…' : query ? NOTHING_FOUND : emptyText[filter]}</EmptyRow>
                : visible.map((row) => <BatchRow key={row.id} row={row} same={sameNames.get(row.id)} ntinFrom={ntinFrom.get(row.id)} selected={selected.has(row.id)}
                  history={batch?.history.filter((item) => item.rowId === row.id) ?? []} units={units} countries={countries} actions={actions} onToggle={(event) => toggle(event, row.id)} />)}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  </main>
}

const columns = 12

const emptyText: Record<RowFilter, string> = {
  all: 'В партии нет строк.',
  check: 'Все ОКТРУ подтверждены — переходите к «Готовы к отправке».',
  ready: 'Нет строк, готовых к отправке: сначала подтвердите ОКТРУ.',
  nkt: 'Сейчас в НКТ ничего не рассматривается.',
  action: 'Ничего не ждёт вашего решения.',
  done: 'NTIN пока не получен ни по одной строке.',
}

// Ячейка-поле: сохраняется, когда фокус уходит (Enter — сохранить, Esc — вернуть как было).
// key по значению с сервера — после сохранения или обновления поле показывает актуальное.
// format — вид вне режима ввода (код ТН ВЭД группами); в фокусе поле показывает значение как есть.
function Cell({ value, label, disabled, remark, format, onSave }: {
  value: string; label: string; disabled: boolean; remark?: string; format?: (value: string) => string; onSave: (value: string) => Promise<boolean>
}) {
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur()
    if (event.key === 'Escape') { event.currentTarget.value = value; event.currentTarget.blur() }
  }
  const onBlur = async (event: FocusEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const next = input.value.trim()
    if (next !== value && !await onSave(next)) input.value = value
    if (format) input.value = format(input.value)
  }
  return <input key={value} className={remark ? 'nct-cell remark' : 'nct-cell'} defaultValue={format ? format(value) : value} disabled={disabled}
    aria-label={label} title={remark ? `Замечание НКТ: ${remark}` : value} onKeyDown={onKey} onBlur={(event) => void onBlur(event)}
    onFocus={format && ((event) => { event.currentTarget.value = value })} />
}

// Подпись под полем — значение из инвойса, если оно отличается от поля заявки.
// code — код ТН ВЭД: моноширинным и группами 4-2-3-1.
const fromInvoice = (source: string, value: string, code = false) => source && source.trim() !== value.trim()
  ? <span className="nct-sub" title={source}>в инвойсе: {code ? <code>{formatCode(source)}</code> : source}</span> : null

function BatchRow({ row, same, ntinFrom, selected, history, units, countries, actions, onToggle }: {
  // ntinFrom — строка взяла NTIN готовой карточки: номер строки партии с этой карточкой (0 — карточка не из партии).
  row: NctRow; same?: number[]; ntinFrom?: number; selected: boolean; history: NctHistory[]; units: string[]; countries: NctUnit[]; actions: RowActions; onToggle: (event: MouseEvent) => void
}) {
  const { busy, save, confirm, act } = actions
  const canEdit = editable(row.status)
  const remarks = remarksByField(row)
  const linked = row.fields.name_kk === row.fields.name_ru && row.fields.short_name_ru === row.fields.name_ru
  const resend = canEdit && row.status !== 'draft' && row.requestId !== null && row.duplicates.length === 0 && row.fields.oktru !== ''
  const field = (key: keyof NctFields, format?: (value: string) => string) => <Cell value={row.fields[key]} label={`${fieldLabels[key]}, строка ${row.sourceRow}`}
    disabled={!canEdit} remark={remarks[key]} format={format} onSave={(value) => save(row, key === 'a4282e5d' ? manufacturerPatch(row.fields, value) : { [key]: value })} />
  // Поля заявки: в своей колонке и — если у НКТ к полю замечание — ещё раз в строке замечания (правка там же, где текст).
  const nameCell = <Cell value={row.fields.name_ru} label={`Наименование, строка ${row.sourceRow}`} disabled={!canEdit} remark={remarks.name_ru}
    onSave={(value) => save(row, linked ? { name_ru: value, name_kk: value, short_name_ru: value } : { name_ru: value })} />
  // Выбор в списке или в поиске — решение сотрудника: ОКТРУ сразу подтверждён (и в таких же строках инвойса).
  const oktruPicker = <OktruPicker row={row} disabled={!canEdit} remark={remarks.oktru} onChoose={(code) => void save(row, { oktru: code }, true)} />
  const countryPicker = <CountryPicker value={row.fields.country} countries={countries} label={`${fieldLabels.country}, строка ${row.sourceRow}`}
    disabled={!canEdit} remark={remarks.country} onChoose={(country) => void save(row, { country })} />
  // Выбор из единиц компании (настройки); единица строки, которой там нет, остаётся в списке.
  const unitSelect = <select className={remarks.measure_unit ? 'nct-cell remark' : 'nct-cell'} value={row.fields.measure_unit} disabled={!canEdit}
    aria-label={`${fieldLabels.measure_unit}, строка ${row.sourceRow}`} title={remarks.measure_unit ? `Замечание НКТ: ${remarks.measure_unit}` : undefined}
    onChange={(event) => void save(row, { measure_unit: event.target.value })}>
    {(units.includes(row.fields.measure_unit) ? units : [row.fields.measure_unit, ...units]).map((name) => <option key={name} value={name}>{name}</option>)}
  </select>
  // code — код атрибута из замечания НКТ (measure — единица с количеством).
  const edit = (code: string): ReactNode => code === 'name_ru' ? nameCell : code === 'oktru' ? oktruPicker : code === 'country' ? countryPicker
    : code === 'measure' || code === 'measure_unit' ? unitSelect : code === 'tnved' ? field('tnved', formatCode)
    : code === 'a4282e5d' || code === 'name_kk' || code === 'short_name_ru' ? field(code) : null

  return <>
    <tr className={selected ? 'selected' : undefined} title={history.length ? history.map((item) =>
      `${new Date(item.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} — ${statusLabels[item.status] ?? item.status}${item.comment ? `: ${item.comment}` : ''}`).join('\n') : undefined}>
      <td className="nct-check" onClick={onToggle}><input type="checkbox" checked={selected} readOnly aria-label={`Выбрать строку ${row.sourceRow}`} /></td>
      <td className="nct-row-col">{row.sourceRow}</td>
      <td className="nct-name-col">
        {nameCell}
        <span className="nct-sub" title={row.source.name}>
          {same && <span className="tag nct-same" title="Такое же наименование: НКТ может счесть строки похожими карточками">как в стр. {same.join(', ')}</span>}
          {row.source.name}
        </span>
      </td>
      <td className="nct-oktru-col">
        {row.oktruState === 'pending' ? <span className="nct-pending pulse">Подбор…</span> : <>
          {oktruPicker}
          {row.fields.oktru && <span className="nct-sub">
            {row.oktruConfirmed ? <span className="nct-confirmed"><CheckIcon size={14} />подтверждён</span>
              : <>предложен
                {row.status === 'draft' && <button type="button" className="button-link nct-confirm" disabled={busy} onClick={() => confirm(row)}>Подтвердить</button>}</>}
          </span>}
        </>}
      </td>
      <td className="nct-status-col">
        <span className={`status-dot ${statusTone[row.status]}`}>{statusLabels[row.status]}</span>
        {/* Под статусом — одно действие; что не так и где править — строкой ниже (NctResponse). Удаление — тихая корзина справа. */}
        <span className="nct-sub">
          {ntinFrom !== undefined && (ntinFrom ? `взят NTIN строки ${ntinFrom}` : 'взят NTIN готовой карточки НКТ')}
          {resend && <button type="button" className="button-link nct-confirm" disabled={busy}
            onClick={() => act({ title: 'Обновить заявку в НКТ и отправить её на модерацию снова?', action: 'Отправить повторно' }, () => nctApi.send([row.id]))}>Отправить повторно</button>}
          {row.status === 'readyToPublish' && <button type="button" className="button-link nct-confirm" disabled={busy}
            onClick={() => act(null, () => nctApi.publish(row.id))}>Опубликовать</button>}
          {row.status === 'creating' && row.error && <button type="button" className="button-link nct-confirm" disabled={busy}
            onClick={() => act({ title: 'Заявки на портале НКТ точно нет? Строка снова станет неотправленной.', action: 'Сбросить' }, () => nctApi.reset(row.id))}>Сбросить</button>}
          {row.status === 'rejected' && !row.ntin && <button type="button" className="button-link nct-confirm" disabled={busy}
            title="Отклонённую заявку НКТ править не даёт: строка вернётся в черновик, поправьте поля и отправьте новой заявкой"
            onClick={() => act({ title: `Создать заявку заново? Прежняя заявка ${row.requestId ?? ''} останется на портале отклонённой, строка вернётся в «Не отправлена» — поправьте поля и отправьте снова.`, action: 'Создать заново' },
              () => nctApi.recreate(row.id))}>Создать заново</button>}
          {row.status === 'onModeration' && row.requestId !== null && <button type="button" className="button-link nct-confirm" disabled={busy}
            title="Снять заявку с модерации: она станет «Отозвано», поля можно поправить и отправить снова"
            onClick={() => act({ title: `Отозвать заявку ${row.requestId} с модерации? Она станет «Отозвано» — поля можно будет поправить и отправить снова.`, action: 'Отозвать' },
              () => nctApi.cancel(row.id))}>Отозвать</button>}
        </span>
        {row.requestId !== null && ['new', 'underRevision', 'cancelled'].includes(row.status) && <IconButton tone="ghost" size="xs" className="danger nct-row-delete" disabled={busy}
          label="Удалить заявку в НКТ" title="Удалить заявку в НКТ: строка вернётся в «Не отправлена»"
          onClick={() => act({ title: `Удалить заявку ${row.requestId} в НКТ? Строка вернётся в «Не отправлена» — поправьте поля и отправьте новой заявкой.`, action: 'Удалить', danger: true },
            () => nctApi.deleteRequest(row.id))}><TrashIcon size={14} /></IconButton>}
      </td>
      <td className="nct-ntin-col">{row.ntin ? row.productUrl
        ? <a href={row.productUrl} target="_blank" rel="noreferrer"><code>{row.ntin}</code><ExternalIcon size={14} /></a>
        : <code>{row.ntin}</code> : <span className="dir-none">—</span>}
        {row.requestId && <span className="nct-sub">заявка {row.requestId}</span>}
      </td>
      <td className="nct-tnved-col">{field('tnved', formatCode)}{fromInvoice(row.source.hsCode, row.fields.tnved, true)}</td>
      <td className="nct-country-col">{countryPicker}</td>
      <td className="nct-unit-col">
        {unitSelect}
        <span className="nct-sub" title={fieldLabels.quantity}>код {row.fields.quantity || '—'}</span>
      </td>
      <td className="nct-maker-col">{field('a4282e5d')}{fromInvoice(row.source.manufacturer, row.fields.a4282e5d)}</td>
      <td className="nct-alt-col">{field('name_kk')}</td>
      <td className="nct-alt-col">{field('short_name_ru')}</td>
    </tr>
    <NctResponse row={row} busy={busy} running={actions.running} act={act} edit={canEdit ? edit : undefined} />
  </>
}

// Ответ НКТ (ошибка, замечания, похожие карточки) — строкой под строкой таблицы, только если он есть.
function NctResponse({ row, busy, running, act, edit }: { row: NctRow; busy: boolean; running: string; act: RowActions['act']; edit?: (code: string) => ReactNode }) {
  const [open, setOpen] = useState(false)
  // Стрелка нужна, только если есть что раскрыть: скрытый текст или строка, обрезанная многоточием.
  const box = useRef<HTMLDivElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    if (!open) setClipped([...box.current?.querySelectorAll('.nct-fix-text') ?? []].some((item) => item.scrollWidth > item.clientWidth))
  })
  const detail = row.statusDetail
  const duplicates = row.duplicates.length > 0 && row.status === 'underRevision'
  const remarks = detail.revisionDetails ?? []
  const notes = [row.error, detail.comment, !row.duplicates.length && detail.reason,
    detail.photoModeration && `Фото: ${detail.photoModeration.score}% — ${detail.photoModeration.comment}`].filter(Boolean) as string[]
  // Заявка завершена с NTIN — ответ НКТ уже не требует действий (в том числе «карточка уже есть»): строки под ней нет.
  const done = (row.status === 'completed' || row.status === 'existingProductSelected') && !row.error
  if (done || (!remarks.length && !notes.length && !duplicates)) return null
  // Свёрнуто — по одной строке на замечание: поле, его значение (правится тут же) и начало текста. У десяти строк
  // с замечаниями — десять коротких строк. Стрелка раскрывает текст целиком и общий ответ НКТ.
  const head = remarks.length ? null : notes[0]
  const rest = remarks.length ? notes : notes.slice(1)
  return <tr className="nct-note-row">
    <td colSpan={columns}>
      <div ref={box} className={`nct-response ${row.error || row.status === 'rejected' ? 'error' : 'warn'}${open ? ' open' : ''}`}>
        <div className="nct-lines">
          {remarks.map((item, index) => <div className="nct-fix field" key={index}>
            <b><AlertIcon size={14} />{fieldLabels[item.attributeCode as keyof NctFields] ?? item.attributeCode}</b>
            {edit?.(item.attributeCode) && <span className="nct-fix-field">{edit(item.attributeCode)}</span>}
            <span className="nct-fix-text" title={open ? undefined : item.comment}>{item.comment}</span>
          </div>)}
          {head && <div className="nct-fix">
            <b><AlertIcon size={14} />{row.error ? 'Ошибка отправки' : 'Ответ НКТ'}</b>
            <span className="nct-fix-text" title={open ? undefined : head}>{head}</span>
          </div>}
          {open && rest.map((text, index) => <p key={index}>{text}</p>)}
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
        </div>
        {(open || clipped || rest.length > 0) && <IconButton tone="ghost" size="xs" label={open ? 'Свернуть' : 'Показать текст полностью'} aria-expanded={open}
          onClick={() => setOpen(!open)}>{open ? <ChevronUpIcon size={14} /> : <ChevronDownIcon size={14} />}</IconButton>}
      </div>
    </td>
  </tr>
}

// Заголовок «Страна ⌄»: выбрать страну из справочника НКТ и поставить её во все строки партии (или в выбранные
// флажками) — после подтверждения.
function CountryHead({ countries, disabled, picked, onSet }: { countries: NctUnit[]; disabled: boolean; picked: number; onSet: (country: string) => void }) {
  const popover = usePopover()
  return <>
    <button ref={popover.anchor} type="button" className="nct-head-menu" disabled={disabled} aria-haspopup="listbox" aria-expanded={popover.open}
      title={picked > 0 ? 'Поставить страну в выбранные строки' : 'Поставить страну во все строки партии'} onClick={popover.toggle}>Страна</button>
    <Popover anchor={popover.anchor} open={popover.open} onClose={popover.close} width={300} className="nct-country-pop">
      <CountryList countries={countries} current="" onClose={popover.close}
        caption={picked > 0 ? `Поставить в выбранные строки (${picked})` : 'Поставить во все строки партии'}
        onChoose={(name) => { popover.close(); onSet(name) }} />
    </Popover>
  </>
}

// Бейдж этапа партии в шапке.
const stageBadges: Record<'check' | 'work' | 'done', { tone: string; label: string }> = {
  check: { tone: 'warn', label: 'Проверка ОКТРУ' }, work: { tone: 'info', label: 'В НКТ' }, done: { tone: 'ok', label: 'Готово' },
}

// Колонка в буфер для вставки в Excel — как CopyColumn: через событие copy (text + html), иначе Excel теряет формат кодов.
function copyColumn(text: string, html: string) {
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault()
    event.clipboardData?.setData('text/plain', text)
    event.clipboardData?.setData('text/html', html)
  }
  document.addEventListener('copy', onCopy)
  try {
    return document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', onCopy)
  }
}

// «··· Ещё»: выгрузки (у готовой партии они в главной кнопке) и удаление партии.
function MoreMenu({ exports, canDelete, busy, onExport, onDelete }: {
  exports: boolean; canDelete: boolean; busy: boolean; onExport: (format: 'result' | 'import') => void; onDelete: () => void
}) {
  const menu = usePopover()
  if (!exports && !canDelete) return null
  return <>
    <Button ref={menu.anchor} variant="secondary" className="with-icon" icon={<MoreIcon />} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>Ещё</Button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" className="nct-action-menu nct-action-menu-wide">
      {exports && <>
        <MenuItem onClick={() => onExport('import')}><span>Для портала НКТ</span><small>Excel по шаблону НКТ (лист Import) — загрузить заявки вручную</small></MenuItem>
        <MenuItem onClick={() => onExport('result')}><span>Отчёт с NTIN</span><small>Excel: строка инвойса, статус заявки, NTIN и ссылка на карточку</small></MenuItem>
      </>}
      {exports && canDelete && <hr />}
      {canDelete && <MenuItem danger disabled={busy} onClick={onDelete}><span>Удалить партию</span></MenuItem>}
    </Menu>
  </>
}

// «Скачать отчёт с NTIN» у готовой партии: основная часть скачивает отчёт, стрелка — меню с обоими файлами.
function DownloadSplit({ disabled, onExport }: { disabled: boolean; onExport: (format: 'result' | 'import') => void }) {
  const menu = usePopover()
  return <div className="nct-head-split">
    <Button className="with-icon" icon={<DownloadIcon />} disabled={disabled} onClick={() => onExport('result')}>Скачать отчёт с NTIN</Button>
    <Button ref={menu.anchor} className="nct-head-caret" aria-label="Выбрать файл" data-tip="Выбрать файл" aria-haspopup="menu" aria-expanded={menu.open}
      disabled={disabled} onClick={menu.toggle}><ChevronDownIcon /></Button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" className="nct-action-menu nct-action-menu-wide">
      <MenuItem onClick={() => onExport('result')}><span>Отчёт с NTIN, .xlsx</span><small>Все строки инвойса и полученные коды</small></MenuItem>
      <MenuItem onClick={() => onExport('import')}><span>Шаблон для портала НКТ, .xlsx</span><small>В формате загрузки Национального каталога</small></MenuItem>
    </Menu>
  </div>
}

// Ход работы партии: три полосы — ОКТРУ подтверждён → отправлено в НКТ → получен NTIN.
function HeadProgress({ rows }: { rows: NctRow[] }) {
  const steps: [string, number][] = [
    ['ОКТРУ подтверждён', rows.filter((row) => row.oktruConfirmed).length],
    ['Отправлено в НКТ', rows.filter((row) => row.requestId !== null).length],
    ['Получен NTIN', rows.filter((row) => row.ntin !== '').length],
  ]
  return <ul className="nct-head-progress" aria-label="Ход работы">
    {steps.map(([label, value]) => <li key={label}>
      <span className="nct-head-step"><b>{label}</b><span>{value} из {rows.length}</span></span>
      <ProgressBar value={value} max={rows.length} label={`${label}: ${value} из ${rows.length}`} />
    </li>)}
  </ul>
}

// Итоги готовой партии: NTIN получен, новые карточки, NTIN взят у карточки, которая уже была (если такие есть).
function HeadTotals({ rows }: { rows: NctRow[] }) {
  const ntin = rows.filter((row) => row.ntin !== '').length
  const taken = rows.filter((row) => row.status === 'existingProductSelected')
  return <ul className="nct-head-totals" aria-label="Итоги партии">
    <li>
      <span>Получен NTIN</span>
      <span><b>{ntin}</b>из {rows.length} {rowsWord(rows.length)}</span>
      <ProgressBar value={ntin} max={rows.length} label={`Получен NTIN: ${ntin} из ${rows.length}`} />
    </li>
    <li><span>Новых карточек в НКТ</span><span><b>{rows.filter((row) => row.status === 'completed').length}</b></span></li>
    {taken.length > 0 && <li><span>Взят NTIN другой карточки</span><span><b>{taken.length}</b>стр. {rowNumbers(taken.map((row) => row.sourceRow))}</span></li>}
  </ul>
}

// Значения «Общего для партии»: одно на всю партию — без числа строк, несколько — с числом строк у каждого.
function countedList(items: Counted[], show: (item: Counted) => string) {
  return items.map((item, index) => <Fragment key={item.value}>{index > 0 && ', '}{show(item)}
    {items.length > 1 && <span className="nct-head-muted"> ({item.count} {rowsWord(item.count)})</span>}</Fragment>)
}

// «Общее для партии»: страна, единица, производители. «Изменить для всех» ставит страну или единицу в выбранные
// флажками строки, иначе во все строки партии (setForAll).
function CommonForAll({ rows, countries, units, unitCodes, picked, disabled, onSet }: {
  rows: NctRow[]; countries: NctUnit[]; units: string[]; unitCodes: NctUnit[]; picked: number; disabled: boolean
  onSet: (key: 'country' | 'measure_unit', value: string) => void
}) {
  const popover = usePopover()
  const [what, setWhat] = useState<'country' | 'unit'>('country')
  const common = useMemo(() => batchCommon(rows), [rows])
  const caption = picked > 0 ? `Поставить в выбранные строки (${picked})` : 'Поставить во все строки партии'
  return <div className="nct-head-common">
    <b>Общее для партии</b>
    {common.countries.length > 0 && <span><span className="nct-head-muted">Страна</span> {countedList(common.countries, (item) => countryLabel(item.value))}</span>}
    {common.units.length > 0 && <span><span className="nct-head-muted">Единица</span> {countedList(common.units, (item) => item.code ? `${item.value}, код ${item.code}` : item.value)}</span>}
    {common.manufacturers.length > 0 && <span><span className="nct-head-muted">Производитель</span> {countedList(common.manufacturers, (item) => item.value)}</span>}
    <Button ref={popover.anchor} variant="secondary" size="sm" disabled={disabled} aria-haspopup="dialog" aria-expanded={popover.open} onClick={popover.toggle}>Изменить для всех</Button>
    <Popover anchor={popover.anchor} open={popover.open} onClose={popover.close} align="end" width={300} role="dialog" label="Изменить для всех"
      className="nct-country-pop nct-action-menu nct-head-change">
      <Segmented role="radiogroup" label="Что изменить" value={what} onChange={setWhat}
        options={[{ value: 'country', label: 'Страна' }, { value: 'unit', label: 'Единица' }]} />
      {what === 'country' ? <CountryList countries={countries} current="" caption={caption} onClose={popover.close}
        onChoose={(name) => { popover.close(); onSet('country', name) }} />
        : <>
          <p className="menu-label">{caption}</p>
          {units.length === 0 ? <p className="nct-country-empty">Единицы компании не заданы — «Справочники и настройки» на странице партий</p>
            : units.map((name) => <MenuItem key={name} onClick={() => onSet('measure_unit', name)}>
              <span>{name}</span><small>{unitCodes.find((unit) => unit.name === name)?.code}</small>
            </MenuItem>)}
        </>}
    </Popover>
  </div>
}
