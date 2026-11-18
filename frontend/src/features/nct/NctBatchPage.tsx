import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { Button } from '@/shared/components/Button/Button'
import { ConfirmOptions, useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyState, NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { copyColumn } from '@/shared/components/CopyCode/CopyColumn'
import { excelCodeColumnHtml } from '@/shared/lib/excelColumn'
import { AlertIcon, CheckIcon, ChevronDownIcon, CopyIcon, DownloadIcon, MoreIcon, RestoreIcon, TableIcon } from '@/shared/components/icons'
import { ProgressBar } from '@/shared/components/ProgressBar/ProgressBar'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { Toast } from '@/shared/components/Toast/Toast'
import { downloadFile } from '@/shared/api/download'
import { formatRuTime } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { navigate, paths } from '@/shared/router/router'
import { isAdmin, User } from '@/shared/types/user'
import { batchCommon, batchStage, Counted, deleteBatchQuestion, editable, errorRows, fieldLabels, headerPlan, matchesQuery,
  RowFilter, rowFilters, rowNumbers, sendable, Step, waiting } from './nct'
import { NctBatch, NctFields, NctModuleStatus, NctRow, NctUnit, nctApi } from './nctApi'
import { countryLabel, CountryList } from './CountryPicker'
import { BatchTable, optionalColumns, TableColumn } from './BatchTable'
import { RowPanel } from './RowPanel'
import { OktruCheck } from './OktruCheck'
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

// Выбор необязательных колонок таблицы — в браузере (localStorage), по умолчанию ни одной.
const columnsKey = 'nct-columns'
function savedColumns(): TableColumn[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(columnsKey) ?? '[]')
    return Array.isArray(saved) ? optionalColumns.map((item) => item.key).filter((key) => saved.includes(key)) : []
  } catch {
    return []
  }
}

// Партия: строки инвойса — заявки в НКТ. Таблица только для чтения, поля правятся в боковой панели строки.
// Вкладки — шаги работы со счётчиками; «Проверить ОКТРУ» — проверка группами вместо таблицы.
export function NctBatchPage({ user, batchId, onLogout }: { user: User; batchId: number; onLogout: () => void }) {
  const [batch, setBatch] = useState<NctBatch | null>(null)
  const [moduleStatus, setModuleStatus] = useState<NctModuleStatus | null>(null)
  const [filter, setFilter] = useState<RowFilter>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // Открытая панель строки; focus — код атрибута, на поле которого встать.
  const [panel, setPanel] = useState<{ rowId: number; focus?: string } | null>(null)
  const [columns, setColumns] = useState<TableColumn[]>(savedColumns)
  // Идущее действие: ключ — чья кнопка показывает спиннер; пока оно идёт, остальные действия недоступны.
  const [running, setRunning] = useState('')
  const busy = running !== ''
  // Не пришла партия — сообщение над таблицей; итог и ошибка действия — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const ask = useConfirm()
  // Единицы компании из настроек — выбор в панели строки и в «Изменить для всех»; коды — из справочника.
  const [units, setUnits] = useState<string[]>([])
  const [unitCodes, setUnitCodes] = useState<NctUnit[]>([])
  // Страны справочника НКТ — выбор в панели строки и в «Изменить для всех».
  const [countries, setCountries] = useState<NctUnit[]>([])
  const sentAt = useRef(0)
  // Неудачные загрузки: партия не меняется, а опрос должен идти дальше — счётчик перезапускает таймер.
  const [loadFails, setLoadFails] = useState(0)

  const load = useCallback(() => nctApi.batch(batchId).then((next) => { setBatch(next); setLoadError(''); return next })
    .catch((reason) => { setLoadError(errorMessage(reason)); setLoadFails((count) => count + 1); return null }), [batchId])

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
  }, [batch, fast, slow, load, loadFails])

  const counts = useMemo(() => Object.fromEntries(rowFilters.map((item) => [item.value, rows.filter(item.test).length])) as Record<RowFilter, number>, [rows])
  const stage = batchStage(rows)
  // У готовой партии пустые вкладки скрыты: если открытая опустела (партия стала готовой, пока её смотрели) — «Все».
  const tabs = stage === 'done' ? rowFilters.filter((item) => counts[item.value] > 0) : rowFilters
  const tab = stage === 'done' && counts[filter] === 0 ? 'all' : filter
  const activeTest = rowFilters.find((item) => item.value === tab)!.test
  const visible = rows.filter((row) => activeTest(row) && matchesQuery(row, query))
  const picked = rows.filter((row) => selected.has(row.id))
  const toConfirm = picked.filter((row) => row.status === 'draft' && !row.oktruConfirmed && row.fields.oktru)
  const ready = rows.filter(rowFilters.find((item) => item.value === 'ready')!.test)
  const toSend = picked.length > 0 ? picked.filter(sendable) : ready
  // Отправка — с ключом компании партии: ключи других компаний не подходят.
  const configured = batch !== null && (moduleStatus?.companies.includes(batch.company) ?? false)
  const sendOff = configured ? '' : `Отправка выключена: на сервере нет ключа API НКТ компании ${batch?.company ?? ''}`

  // true — действие прошло; ошибку показывает тост.
  async function run(action: () => Promise<string | void>, key = 'other') {
    setRunning(key); setError(''); setNotice('')
    try {
      const message = await action()
      if (message) setNotice(message)
      return true
    } catch (reason) {
      setError(errorMessage(reason))
      return false
    } finally {
      setRunning('')
    }
  }

  // Для проверки ОКТРУ: неуспех (ошибку уже показал тост) отклоняет промис — отправка после подтверждения не начнётся.
  // Отказ помечен обработанным: вызов без await не даёт «Uncaught (in promise)».
  const orReject = (done: Promise<boolean>) => {
    const result = done.then((ok) => { if (!ok) throw new Error('Действие не выполнено') })
    result.catch(() => undefined)
    return result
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
  // что можно править и где значение другое. По одной строке (тот же PATCH, что и сохранение строки).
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

  // Сохранение строки панели: без общего «занято» — ошибка с номером строки тостом, false — не сохранено.
  const save = async (row: NctRow, patch: Partial<NctFields>, confirmed = row.oktruConfirmed) => {
    setError(''); setNotice('')
    try {
      await nctApi.updateRow(row.id, { ...row.fields, ...patch }, confirmed)
      await load()
      return true
    } catch (reason) {
      setError(`Строка ${row.sourceRow}: ${errorMessage(reason)}`)
      return false
    }
  }

  // Другой ОКТРУ в проверке группами: через run — кнопки заняты, у группы спиннер; неуспех отклоняет промис.
  const choose = (row: NctRow, code: string, key?: string) => orReject(run(async () => {
    await nctApi.updateRow(row.id, { ...row.fields, oktru: code }, true)
      .catch((reason) => { throw new Error(`Строка ${row.sourceRow}: ${errorMessage(reason)}`) })
    await load()
  }, key))

  // Действие с заявкой строки; question — вопрос перед ним, null — без вопроса.
  const act = async (question: ConfirmOptions | null, action: () => Promise<void>, key?: string) => {
    if (question && !(await ask(question))) return
    await run(async () => {
      await action()
      sentAt.current = Date.now()
      await load()
    }, key)
  }

  const select = (ids: number[], on: boolean) => setSelected((current) => {
    const next = new Set(current)
    for (const id of ids) if (on) next.add(id); else next.delete(id)
    return next
  })

  const missingDictionaries = moduleStatus && (moduleStatus.dictionaries.oktru === 0 || moduleStatus.dictionaries.country === 0 || moduleStatus.dictionaries.measure_unit === 0)
  // Партию без отправленных заявок удаляет любой сотрудник раздела, отправленную — только администратор (сервер проверяет то же).
  const canDelete = batch !== null && (isAdmin(user) || (rows.length > 0 && rows.every((row) => row.requestId === null && row.status === 'draft')))
  const plan = headerPlan(rows)
  // Выбранные флажками отправляются кнопкой шага «отправить»; если её нет в шапке — отдельной вторичной.
  const extraSend = picked.length > 0 && stage !== 'done' && plan.primary?.kind !== 'send' && plan.secondary?.kind !== 'send'
  const created = batch ? new Date(batch.createdAt) : null

  const showTab = (value: RowFilter) => { setFilter(value); setSelected(new Set()) }
  // «Исправить N строк»: вкладка «Нужно действие» и панель первой строки с ошибкой — на поле её первого замечания.
  const startFix = () => {
    showTab('action')
    const first = errorRows(rows)[0]
    const code = first?.statusDetail.revisionDetails?.[0]?.attributeCode
    if (first) setPanel({ rowId: first.id, focus: code && (code === 'measure' || code in fieldLabels) ? code : undefined })
  }
  const panelRow = panel ? rows.find((row) => row.id === panel.rowId) : undefined

  const toggleColumn = (key: TableColumn, on: boolean) => {
    const next = optionalColumns.map((item) => item.key).filter((item) => item === key ? on : columns.includes(item))
    setColumns(next)
    try { localStorage.setItem(columnsKey, JSON.stringify(next)) } catch { /* не запомнится — не страшно */ }
  }

  // NTIN всех строк столбцом, в порядке строк инвойса (пустые — у строк без NTIN): вставка в Excel рядом с инвойсом не съедет.
  const ntinCount = rows.filter((row) => row.ntin !== '').length
  const copyNtin = () => {
    setError(''); setNotice('')
    const ntins = [...rows].sort((a, b) => a.sourceRow - b.sourceRow).map((row) => row.ntin)
    if (!copyColumn(ntins.join('\n'), excelCodeColumnHtml(ntins))) { setError('Не удалось скопировать: браузер не дал доступ к буферу обмена'); return }
    setNotice(`Скопировано ${ntins.filter(Boolean).length} NTIN столбцом, в порядке строк инвойса. Можно вставлять в Excel.`)
  }

  const sendButton = (main: boolean) => <Button variant={main ? 'primary' : 'secondary'} onClick={() => void send(toSend.map((row) => row.id))}
    disabled={busy || toSend.length === 0 || !configured} loading={running === 'send'}
    title={sendOff || (toSend.length === 0 ? 'Нет строк с подтверждённым ОКТРУ' : undefined)}>
    {picked.length > 0 ? `Отправить выбранные в НКТ: ${toSend.length}`
      : main ? `Отправить в НКТ: ${toSend.length}` : `Отправить ${toSend.length} ${plural(toSend.length, 'готовую', 'готовые', 'готовых')} в НКТ`}
  </Button>

  // Кнопка шага из headerPlan: главная (main) или вторичная.
  const stepButton = (step: Step | null, main: boolean) => {
    if (!step) return null
    if (step.kind === 'fix') return <Button variant="danger-solid" className="with-icon" icon={<AlertIcon />} onClick={startFix}>
      Исправить {step.count} {plural(step.count, 'строку', 'строки', 'строк')}</Button>
    // На открытой вкладке проверки основная кнопка — у группы в OktruCheck: здесь вторичная.
    if (step.kind === 'check') return <Button variant={main && tab !== 'check' ? 'primary' : 'secondary'} onClick={() => showTab('check')}>Проверить ОКТРУ: {step.count}</Button>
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
              {batch.createdByName ? ` Загрузил(а) ${batch.createdByName}` : ' Загружен'} <time dateTime={batch.createdAt}>{created.toLocaleDateString('ru-RU')} в {formatRuTime(created)}</time></> : 'Загружаем…'}</p>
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

      {/* Строки партии: слева вкладки, справа поиск, «Колонки», «Скопировать NTIN»; под ними таблица или проверка ОКТРУ. */}
      <section className="nct-rows" aria-label="Строки партии">
        <div className="dir-toolbar nct-toolbar">
          <Segmented className="nct-tabs" role="radiogroup" label="Шаг" value={tab} onChange={showTab}
            options={tabs.map((item) => ({ value: item.value, label: item.label, count: counts[item.value],
              countTone: counts[item.value] > 0 ? tabTones[item.value] : undefined }))} />
          {tabs.length < rowFilters.length && <span className="nct-tabs-note">Остальные вкладки скрыты: в них пусто.</span>}
          {picked.length > 0 && <div className="nct-selection" role="group" aria-label="Выбранные строки">
            <span>Выбрано <b>{picked.length}</b></span>
            {toConfirm.length > 0 && <Button variant="secondary" size="sm" icon={<CheckIcon size={14} />} onClick={() => void confirm(toConfirm.map((row) => row.id), 'confirm')}
              disabled={busy} loading={running === 'confirm'}>
              Подтвердить ОКТРУ · {toConfirm.length}
            </Button>}
            <button type="button" className="button-link" onClick={() => setSelected(new Set())}>Снять выбор</button>
          </div>}
          <div className="nct-tools">
            {/* Проверка ОКТРУ показывает все ждущие группы: поиск и колонки там ни на что не влияют. */}
            {tab !== 'check' && <>
              <SearchField className="nct-search" value={query} onChange={setQuery} placeholder="Наименование, ТН ВЭД, номер строки" label="Поиск по строкам" />
              <ColumnsMenu columns={columns} onToggle={toggleColumn} />
            </>}
            {/* У готовой партии эта кнопка — в шапке. */}
            {stage !== 'done' && <Button variant="secondary" className="with-icon" icon={<CopyIcon />} disabled={ntinCount === 0} onClick={copyNtin}>
              Скопировать NTIN: {ntinCount}</Button>}
          </div>
        </div>

        {tab === 'check' && batch
          ? <OktruCheck rows={rows} busy={busy} running={running} sendOff={sendOff} confirm={(ids, key) => orReject(confirm(ids, key))}
            choose={choose} send={send} onShowConfirmed={() => showTab('all')} />
          : <BatchTable rows={visible} allRows={rows} done={stage === 'done'} columns={columns} selected={selected} onSelect={select}
            onOpen={(rowId, focus) => setPanel({ rowId, focus })} busy={busy} running={running} confirm={confirm} act={act} loading={!batch}
            empty={query ? NOTHING_FOUND : tab === 'action'
              ? <EmptyState className="nct-empty-ok" icon={<CheckIcon size={20} />} title="Строк, которые требуют действия, нет"
                text="Если НКТ вернёт заявку с замечанием, строка появится здесь, а кнопка «Исправить» — в шапке партии."
                action={<Button variant="secondary" onClick={() => showTab('all')}>Показать все строки</Button>} />
              : emptyText[tab]} />}
      </section>

      {panelRow && <RowPanel row={panelRow} rows={rows} units={units} countries={countries} busy={busy} running={running} focus={panel?.focus} sendOff={sendOff}
        history={batch?.history.filter((item) => item.rowId === panelRow.id) ?? []}
        onNavigate={(rowId) => setPanel({ rowId })} onClose={() => setPanel(null)} save={save} send={send} act={act} />}
    </section>
  </main>
}

const emptyText: Record<RowFilter, string> = {
  all: 'В партии нет строк.',
  check: 'Все ОКТРУ подтверждены — переходите к «Готовы к отправке».',
  ready: 'Нет строк, готовых к отправке: сначала подтвердите ОКТРУ.',
  nkt: 'Сейчас в НКТ ничего не рассматривается.',
  action: 'Ничего не ждёт вашего решения.',
  done: 'NTIN пока не получен ни по одной строке.',
}

// Тон счётчика вкладки, когда в ней есть строки: ошибки — красный, ждут проверки — жёлтый.
const tabTones: Partial<Record<RowFilter, 'error' | 'warn'>> = { action: 'error', check: 'warn' }

// «Колонки»: необязательные колонки таблицы флажками; меню не закрывается, пока их отмечают.
function ColumnsMenu({ columns, onToggle }: { columns: TableColumn[]; onToggle: (key: TableColumn, on: boolean) => void }) {
  const menu = usePopover()
  return <>
    <Button ref={menu.anchor} variant="secondary" className="with-icon" icon={<TableIcon />} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>Колонки</Button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" label="Колонки">
      <p className="menu-label">Дополнительные колонки</p>
      {optionalColumns.map((item) => <label key={item.key} className="menu-item">
        <input type="checkbox" checked={columns.includes(item.key)} onChange={(event) => onToggle(item.key, event.target.checked)} />{item.label}
      </label>)}
    </Menu>
  </>
}

// Бейдж этапа партии в шапке.
const stageBadges: Record<'check' | 'work' | 'done', { tone: string; label: string }> = {
  check: { tone: 'warn', label: 'Проверка ОКТРУ' }, work: { tone: 'info', label: 'В НКТ' }, done: { tone: 'ok', label: 'Готово' },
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
