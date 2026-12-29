import { MouseEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GlovesBatch, GoodsCalculationResult, GoodsItemInput, SirParams } from '@/shared/types/goods'
import { Button } from '@/shared/components/Button/Button'
import { DownloadIcon, SaveIcon } from '@/shared/components/icons'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { BudgetMeter, BudgetNotice, BudgetRunButton, BudgetStatus, budgetAmount, RunMode } from '../BudgetTool/BudgetTool'
import { BudgetDistributionState } from '../../hooks/useBudgetDistribution'
import { changedFromExcel, changedFromRows, priceDiffers, shownPrice } from '../../lib/priceChanges'
import { PriceField } from '../../lib/resultPriceActions'
import { storageFailed } from '../../lib/storageNotice'
import { CalculatorActivity } from '../../types'
import { CalculationErrors } from './CalculationErrors'
import { GlovesDocuments } from './GlovesDocuments'
import { AntiDumpingInfo, antiDumpingTone } from './AntiDumpingChooser'
import { ResultMenu } from './ResultMenu'
import { ResultSummary } from './ResultSummary'
import { ResultRow, ResultTable, StateIcon } from './ResultTable'
import { RowPanel } from './RowPanel'
import { SirControls } from './SirControls'
import { SirCompareModal } from './SirCompareModal'
import { usePriceInput } from './usePriceInput'
import { wtoActive } from '../../lib/customsMode'
import { useTableFit } from './useTableFit'
import { plural } from '@/shared/lib/plural'
import { commonProblems, problemGroups, rowProblems } from '../../lib/errorGroups'
import { calculatedRows, customsPaymentsUsd, itemNames, parseCalculatorNumber, rowState } from '../../lib/resultValues'
import { NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import '../../goods.css'
import '@/shared/styles/list-page.css'
import './ResultStep.css'

type Props = {
  // «Показать все колонки» (по умолчанию выключено в каждой смете) и его переключение.
  allColumns: boolean
  onAllColumns: (allColumns: boolean) => void
  result: GoodsCalculationResult
  items: GoodsItemInput[]
  loading: boolean
  activity: CalculatorActivity
  storageNotice: string
  // Название сметы, дата, клиент и этапы — слева в строке заголовка.
  header: ReactNode
  // Есть правки, которых ещё нет на сервере.
  unsaved: boolean
  saveDraft: () => void
  exportExcel: () => void
  // Партия перчаток: есть — рядом с выгрузкой кнопка «Документы партии».
  gloves?: GlovesBatch
  onGlovesDocuments?: (gloves: GlovesBatch) => void
  onBackToReview: () => void
  // field — цена единицы или, в режиме «по ИТС», ИТС строки.
  onPriceChange: (index: number, value: string, field: PriceField) => void
  onPriceBlur: (index: number, value: string, field: PriceField) => void
  // «ИТС на все» в полосе ТС (режим «по ИТС»): один ИТС всем строкам; смета пересчитывается.
  onItsAll: (value: string) => void
  // Вариант антидемпинга строки ('' — как по стране, 'none' — не начислять); строка пересчитывается.
  onAntiDumpingChoice: (index: number, key: string) => void
  // «Сменить» код строки: выбор из справочника, затем пересчёт с текущими ценами.
  onChangeCode: (index: number) => void
  // Чат подбора кода ИИ для строки (нет — кнопки нет).
  onAgent?: (index: number) => void
  // Панель «Подбор кода» открыта. Справа одна панель: с ней панель строки закрыта, а от 1440px под агента
  // оставлено место справа. Открыли панель строки — агент закрывается (onCloseAgent).
  agentOpen?: boolean
  onCloseAgent?: () => void
  // «Учитывать строку в расчёте»; смета пересчитывается.
  onToggleIncluded: (index: number, included: boolean) => void
  // Таможенная стоимость по инвойсу, по ИТП, по ИТС, по СУР (по инвойсу — пошлина по ЕТТ или по ВТО, wto), параметры СУР; смета пересчитывается.
  sir: SirParams
  onSirChange: (patch: SirParams) => void
  // Пробный расчёт с другими параметрами СУР — для окна сравнения; смета не меняется.
  previewSir: (patch: SirParams) => Promise<GoodsCalculationResult>
  onRestoreInitial: () => void
  // Откат последнего подбора под бюджет или сброса цен.
  onUndoPrices: () => void
  canUndoPrices: boolean
  budget: BudgetDistributionState
  // Подобрать цены сразу после открытия (новая партия перчаток): true — один раз, признак при этом снимается.
  takeAutoFit?: () => boolean
}

type Filter = 'all' | 'attention' | 'ai'

const positive = (value: unknown) => (parseCalculatorNumber(value as string) ?? 0) > 0

// Поле в фокусе (ввод текста) — стрелки принадлежат ему, а не таблице.
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

// Этап 3: строка заголовка, полоса итогов, таблица строк и панель выбранной строки справа.
// Прокручивается страница; шапка таблицы прилипает. Действия, которых нет на экране, — в меню «⋯».
export function ResultStep({
  allColumns, onAllColumns,
  result,
  items,
  loading,
  activity,
  storageNotice,
  header,
  unsaved,
  saveDraft,
  exportExcel,
  gloves,
  onGlovesDocuments,
  onBackToReview,
  onPriceChange,
  onPriceBlur,
  onItsAll,
  onAntiDumpingChoice,
  onChangeCode,
  onAgent,
  agentOpen = false,
  onCloseAgent,
  onToggleIncluded,
  sir,
  onSirChange,
  previewSir,
  onRestoreInitial,
  onUndoPrices,
  canUndoPrices,
  budget,
  takeAutoFit,
}: Props) {
  const confirm = useConfirm()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  // Выбранная строка (рамка ячейки, как в Excel) и открыта ли её карточка справа — отдельно: щелчок по цене,
  // количеству и другим ячейкам только выбирает ячейку (менять цену, копировать), карточку открывают щелчок по
  // номеру или наименованию, Enter и номер строки из плашки ошибок.
  const [selected, setSelected] = useState<number | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  // Справа одна панель: открылся агент — панель строки закрывается; открылась панель строки — закрывается агент.
  useEffect(() => { if (agentOpen) setPanelOpen(false) }, [agentOpen])
  const closeAgentRef = useRef(onCloseAgent)
  closeAgentRef.current = agentOpen ? onCloseAgent : undefined
  useEffect(() => { if (panelOpen && selected !== null) closeAgentRef.current?.() }, [panelOpen, selected])
  const [flashRow, setFlashRow] = useState<number | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)
  const [glovesOpen, setGlovesOpen] = useState(false)
  // Подбор, который запустится, когда пересчёт после «Вернуть цены из файла» закончится.
  const [pendingRun, setPendingRun] = useState<RunMode | null>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  // Выбранная ячейка, как в Excel: колонка — номер ячейки в строке (0 и 1 — номер и значок, их не выбрать).
  // Рамка у ячейки и подсветка заголовка её колонки ставятся классами после каждого рендера: колонки
  // зависят от режима («Все колонки», СУР, доставка), а номер ячейки — нет.
  const [activeCol, setActiveCol] = useState(2)
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    table.querySelectorAll('.rs-active-cell, .rs-active-col').forEach((cell) => cell.classList.remove('rs-active-cell', 'rs-active-col'))
    const row = selected === null ? null : document.getElementById(`rs-row-${selected}`) as HTMLTableRowElement | null
    if (!row) return
    const col = Math.min(activeCol, row.cells.length - 1)
    row.cells[col]?.classList.add('rs-active-cell')
    table.tHead?.rows[0]?.cells[col]?.classList.add('rs-active-col')
  })
  const tableWrapRef = useRef<HTMLDivElement | null>(null)
  useTableFit(tableWrapRef, tableRef)
  const closeCompare = useCallback(() => setCompareOpen(false), [])
  // По СУР: итог того же расчёта по инвойсу — для строки разницы под «К оплате». Пробный расчёт, смета не меняется.
  const [invoiceTotal, setInvoiceTotal] = useState<string | null>(null)
  const previewRef = useRef(previewSir)
  previewRef.current = previewSir
  const sirOn = sir.customsValueMode === 'sir'
  useEffect(() => {
    setInvoiceTotal(null)
    if (!sirOn) return
    let active = true
    previewRef.current({ customsValueMode: 'invoice' }).then((preview) => { if (active) setInvoiceTotal(preview.totals.customsPaymentsKzt || null) }, () => { /* без разницы — только сумма */ })
    return () => { active = false }
  }, [sirOn, result])

  // Колонка доставки нужна, только если доставка есть.
  const delivery = positive(result.totals.totalDeliveryUsd) || result.items.some((item) => positive(item.deliveryUsd))
  // Колонки и пояснения СУР — только по СУР.
  const sirMode = sir.customsValueMode === 'sir'
  // По ИТС в колонке цены и в панели строки вместо цены — ИТС строки, USD за 1 кг.
  const itsMode = sir.customsValueMode === 'its'
  // По СУР, по ИТП и по ИТС (стоимость строк подбирается по нетто под кассу Σ нетто × ИТП или = ИТС строки × нетто, цена из файла не учитывается) цены инвойса на ТС не влияют:
  // подбирать их под бюджет бессмысленно — ни кассы, ни подбора.
  const fixedValue = sirMode || sir.customsValueMode === 'itp' || itsMode
  // Пояснения ИИ к ценам подбора — только по инвойсу; в смете они остаются и после возврата видны снова.
  const aiNotes: Record<number, string> = fixedValue ? {} : budget.notes
  const includedRows = result.items.filter((item) => !item.excluded)
  const sirRows = includedRows.filter((item) => item.customsBasis === 'sir').length
  const calculating = activity === 'calculate'
  const { priceOf, priceInput } = usePriceInput({
    result, items, notes: aiNotes, sirMode, locked: wtoActive(sir), field: itsMode ? 'itsUsdPerKg' : 'pricePerPair', tableRef, onPriceChange, onPriceBlur,
    onFocusCell: (index, cellIndex) => { setSelected(index); if (cellIndex !== null) setActiveCol(cellIndex) },
  })

  // Цены нет ни у одной строки: следующий шаг — подбор цен (главная кнопка), выгружать ещё нечего. Тогда «нет цены»
  // не проблема строк: ни баннера, ни вкладки «Внимание», ни значков.
  const noPrices = !fixedValue && includedRows.length > 0 && result.items.every((item, index) => item.excluded || !positive(item.pricePerPair || item.pairPrice || items[index]?.pricePerPair))
  const rows: ResultRow[] = result.items.map((item, index) => {
    const state = rowState(item)
    const antiDumpingInfo = item.directorySnapshot?.antiDumping as AntiDumpingInfo | undefined
    const adAsk = !item.excluded && antiDumpingTone(antiDumpingInfo) === 'ask'
    const names = itemNames(item, items[index])
    const code = item.code || items[index]?.code || ''
    const problems = item.excluded ? [] : rowProblems(item, code).filter((problem) => !(noPrices && problem.kind === 'price'))

    // «Внимание» — строки с проблемами (строка по инвойсу без индикатора СУР — не проблема) и невыбранным антидемпингом.
    return { item, index, state, problems, antiDumpingInfo, names, code, aiNote: aiNotes[index], attention: problems.length > 0 || adAsk }
  })
  // Проблемы большинства строк уже в баннере — под названием только то, чем строка отличается.
  const common = commonProblems(rows.filter((row) => !row.item.excluded).map((row) => row.problems.map((problem) => problem.text)))
  const groups = problemGroups(result, rows.map((row) => row.code))
  const blocking = groups.some((group) => group.tone === 'error')
  const hasCodeProblems = groups.some((group) => group.kind === 'code')
  // Пока нет кодов, «нет цены» — не следующий шаг: баннер о ценах появится, когда коды будут указаны.
  const shownGroups = hasCodeProblems || noPrices ? groups.filter((group) => group.kind !== 'price') : groups
  // Ни одна строка не рассчитана — итога нет: прогресс бюджета скрыт, выгружать нечего.
  const notCalculated = calculatedRows(result) === 0
  // Строки с ценой прошлого подбора (её нет в строке сметы): при новом подборе их цены заменяются.
  const replaceable = changedFromRows(items, result).length
  // У всех строк своя цена (из файла, по ИТП, вручную) — подбор их не меняет, подбирать нечего.
  const nothingToPrice = includedRows.length > 0 && replaceable === 0 && result.items.every((item, index) => item.excluded || positive(shownPrice(items, result, index)))
    ? 'У всех строк цена из файла или введена вручную — подбирать нечего'
    : undefined
  const counts = {
    bad: rows.filter((row) => row.problems.some((problem) => problem.tone === 'error')).length,
    warn: rows.filter((row) => row.problems.length > 0 && !row.problems.some((problem) => problem.tone === 'error')).length,
    attention: rows.filter((row) => row.attention).length,
    ai: rows.filter((row) => row.aiNote).length,
  }
  const needle = query.trim().toLowerCase()
  const needleDigits = needle.replace(/\D/g, '')
  const visible = rows.filter((row) => {
    if (filter === 'attention' && !row.attention) return false
    if (filter === 'ai' && !row.aiNote) return false
    if (!needle) return true
    return `${row.names.main} ${row.names.sub}`.toLowerCase().includes(needle) || (needleDigits.length > 0 && row.code.replace(/\D/g, '').includes(needleDigits))
  })
  const selectedRow = selected === null ? null : rows[selected] ?? null
  const selectedPosition = selectedRow ? visible.indexOf(selectedRow) : -1
  const changed = changedFromExcel(items, result)

  useEffect(() => {
    if (flashRow === null) return
    const timer = window.setTimeout(() => setFlashRow(null), 1800)
    return () => window.clearTimeout(timer)
  }, [flashRow])

  // Ctrl+S — сохранить сразу, а не ждать автосохранения.
  const saveRef = useRef(saveDraft)
  saveRef.current = saveDraft
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ↑ / ↓ вне полей ввода и окон — предыдущая / следующая строка в панели; ← / → — соседняя ячейка строки.
  const moveRef = useRef<(step: number) => void>(() => {})
  moveRef.current = (step: number) => {
    const at = selectedPosition
    const next = at < 0 ? visible[0] : visible[at + step]
    if (!next) return
    setSelected(next.index)
    window.requestAnimationFrame(() => document.getElementById(`rs-row-${next.index}`)?.scrollIntoView({ block: 'nearest' }))
  }
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) return
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || typing(event.target)) return
      // Стрелки в панели «Подбор кода» и в меню (поповеры рисуются в <body>) — их, а не таблицы.
      if (event.target instanceof Element && event.target.closest('.ag-panel, .popover')) return
      // Панель строки (.rp) на узком экране — тоже dialog, но ↑ ↓ в ней листают строки.
      if (document.querySelector('[aria-modal="true"]:not(.rp), [role="dialog"]:not(.rp)')) return
      // Enter на выбранной строке (фокус не на кнопке или ссылке) — открыть её карточку.
      if (event.key === 'Enter') {
        if (event.target instanceof Element && event.target.closest('button, a, summary, [role="tab"]')) return
        setPanelOpen(true)
        return
      }
      event.preventDefault()
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const last = (tableRef.current?.tHead?.rows[0]?.cells.length ?? 3) - 1
        setActiveCol((col) => Math.max(2, Math.min(last, Math.min(col, last) + (event.key === 'ArrowLeft' ? -1 : 1))))
        return
      }
      moveRef.current(event.key === 'ArrowUp' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])


  // Номер строки из плашки ошибок: выбрать строку, прокрутить к ней, подсветить и поставить курсор в цену.
  function showRow(rowNumber: number) {
    const index = rowNumber - 1
    if (filter !== 'all' || query) { setFilter('all'); setQuery('') }
    setSelected(index)
    setPanelOpen(true)
    setFlashRow(index)
    window.requestAnimationFrame(() => {
      const row = document.getElementById(`rs-row-${index}`)
      row?.scrollIntoView({ block: 'center' })
      row?.querySelector<HTMLInputElement>('input.rs-price:not(:disabled)')?.focus({ preventScroll: true })
    })
  }

  // Щелчок по строке выбирает ячейку; по номеру или наименованию (не по полю, кнопке, ссылке) — открывает карточку строки.
  function rowClick(event: MouseEvent<HTMLTableRowElement>, index: number) {
    const target = event.target as HTMLElement
    const cell = target.closest('td')
    if (cell && cell.cellIndex > 1) setActiveCol(cell.cellIndex)
    setSelected(index)
    if (cell && cell.cellIndex <= 2 && !target.closest('input, button, a')) setPanelOpen(true)
  }

  // Красная кнопка — только если пропадут цены, введённые вручную (подбор под кассу можно повторить).
  async function backToReview() {
    const count = changed.length
    const bulk = canUndoPrices || Object.keys(budget.notes).length > 0
    if (!(await confirm({ title: count > 0
      ? `Цены этапа «Результат» вернутся к ценам из Excel: изменено ${count} ${plural(count, 'цена', 'цены', 'цен')}. Перейти к проверке строк?`
      : bulk ? 'Цены подбора под кассу сбросятся. Перейти к проверке строк?'
      : 'Перейти к проверке строк? Цены, изменённые на этапе «Результат», вернутся к ценам из Excel.', action: 'Перейти к проверке', danger: changedFromExcel(items, null).length > 0 }))) return
    onBackToReview()
  }

  async function restoreInitial() {
    // Пункт неактивен, пока менять нечего (replaceable = 0).
    if (!(await confirm({ title: `Вернуть цены из файла? Изменится ${replaceable} ${plural(replaceable, 'цена', 'цены', 'цен')} после подбора под кассу; цены, введённые вручную, останутся. Вернуть подбор можно пунктом «Отменить подбор цен».`, action: 'Вернуть цены' }))) return
    onRestoreInitial()
  }

  // «Подобрать цены» из баннера: бюджет задан — подбор; нет — курсор в поле бюджета.
  // Подбор цен: ИИ (главная кнопка) или распределение под бюджет. Без бюджета — курсор в поле бюджета.
  // Цены прошлого подбора подбор не меняет (строки с ценой неподвижны), поэтому их замена — после
  // подтверждения: «Вернуть цены из файла», а когда пересчёт закончится — тот же подбор (pendingRun).
  async function startRun(mode: RunMode, decimals?: 2 | 3 | 4) {
    // Пошлина по ВТО — подбор цен только по ЕТТ (кнопки неактивны; здесь — и для «Подобрать с 4 знаками»).
    if (wtoActive(sir)) return
    if (budgetAmount(budget) === null) { document.getElementById('rs-budget')?.focus(); return }
    if (replaceable > 0) {
      if (!(await confirm({ title: `Заменить текущие цены у ${replaceable} ${plural(replaceable, 'строки', 'строк', 'строк')}? Отменить можно через «Отменить подбор цен».`, action: 'Заменить' }))) return
      setPendingRun(mode)
      onRestoreInitial()
      return
    }
    void budget.run(mode, decimals)
  }

  // «Вернуть прежнюю цену» в карточке строки: без подтверждения (человек сам нажал), цены прошлого подбора
  // сбрасываются, после пересчёта — подбор заново; проверка ИИ этот товар больше не исправляет.
  function rejectCheck(index: number) {
    budget.rejectCheck(index)
    setPendingRun('ai')
    onRestoreInitial()
  }

  useEffect(() => {
    if (!pendingRun || loading) return
    setPendingRun(null)
    void budget.run(pendingRun)
  }, [pendingRun, loading, budget])

  // Автоподбор — при тех же условиях, что у кнопки (noPrices — уже и обычный режим, и есть что подбирать). Касса появляется
  // на рендер позже параметров сметы, поэтому признак снимается только здесь, когда всё готово.
  const autoFitReady = !loading && noPrices && !hasCodeProblems && !wtoActive(sir) && budgetAmount(budget) !== null
  useEffect(() => {
    if (autoFitReady && takeAutoFit?.()) void startRun('ai')
  }, [autoFitReady])

  // Кнопка «Подобрать цены» в баннере — то же, что главная кнопка подбора.
  const pickPrices = () => startRun('ai')

  // Перед выгрузкой — предупредить о неполном итоге и невыбранном антидемпинге.
  async function exportChecked(question: string, run: () => void) {
    const adAsk = rows.filter((row) => !row.item.excluded && antiDumpingTone(row.antiDumpingInfo) === 'ask').length
    const notes = [
      calculatedRows(result) < result.totals.totalCount && `рассчитано ${calculatedRows(result)} из ${result.totals.totalCount} строк — итог неполный`,
      adAsk > 0 && `антидемпинг не выбран: ${adAsk} ${plural(adAsk, 'строка', 'строки', 'строк')}`,
    ].filter(Boolean)
    if (notes.length > 0 && !(await confirm({ title: `Перед выгрузкой: ${notes.join('; ')}. ${question}`, action: 'Выгрузить' }))) return
    run()
  }

  const failed = storageFailed(storageNotice)
  const tabs: { value: Filter; label: string; count: number }[] = [
    { value: 'all', label: 'Все', count: rows.length },
    { value: 'attention', label: 'Внимание', count: counts.attention },
    { value: 'ai', label: 'Цена оценена', count: counts.ai },
  ]

  // Пока у строк нет кода ТН ВЭД, подбирать цены бессмысленно: пошлину и НДС не посчитать.
  const codeFirst = hasCodeProblems ? 'Сначала укажите коды ТН ВЭД' : undefined

  return (
    <div className={agentOpen ? 'goods-step-page rs-step with-agent' : 'goods-step-page rs-step'}>
      <div className="estimate-bar rs-titlebar">
        {header}
      </div>

      {/* Проблемы расчёта — своей полосой внутри карточки итогов, над «Таможенной стоимостью». */}
      <ResultSummary result={result} calculating={calculating} delivery={delivery} sirInvoiceRows={sirMode ? includedRows.length - sirRows : null} invoiceTotal={invoiceTotal} onCompare={() => setCompareOpen(true)}
        problems={shownGroups.length > 0 ? <CalculationErrors groups={shownGroups} onBackToReview={backToReview} onPickPrices={fixedValue || wtoActive(sir) ? undefined : pickPrices} onShowRow={showRow} /> : undefined} tools={<>
        <div className="rs-sum-row">
          {/* Ошибка сохранения и «Сохраняем…» важнее; иначе — есть ли несохранённое, или когда сохранено. */}
          {unsaved && !failed && !storageNotice.startsWith('Сохраняем')
            ? <span className="rs-save-state save-state unsaved" role="status"><span>Есть несохранённые изменения</span></span>
            : <span className={failed ? 'rs-save-state save-state failed' : 'rs-save-state save-state'} role={failed ? 'alert' : 'status'} title={storageNotice}><span>{storageNotice || 'Изменения сохраняются автоматически'}</span></span>}
          <Button variant="secondary" onClick={saveDraft} disabled={loading} loading={activity === 'save'} loadingText="Сохраняем…" title="Сохранить на сервере сейчас, не дожидаясь автосохранения (Ctrl+S)" icon={<SaveIcon />}>Сохранить</Button>
          <Button variant={noPrices || notCalculated ? 'secondary' : 'primary'} onClick={() => void exportChecked('Выгрузить Excel всё равно?', exportExcel)} disabled={loading || noPrices || notCalculated} loading={activity === 'export'} loadingText="Готовим файл…" title={noPrices || notCalculated ? 'Сначала завершите расчёт' : undefined}
            icon={<DownloadIcon />}>
            Экспорт в Excel
          </Button>
          {gloves && <Button variant="secondary" onClick={() => void exportChecked('Выгрузить документы всё равно?', () => setGlovesOpen(true))} disabled={loading || noPrices || notCalculated} loading={activity === 'documents'} loadingText="Готовим документы…" title={noPrices || notCalculated ? 'Сначала завершите расчёт' : undefined}
            icon={<DownloadIcon />}>
            Документы партии
          </Button>}
          <ResultMenu loading={loading} allColumns={allColumns} onCompare={() => setCompareOpen(true)} onAllColumns={onAllColumns} />
        </div>
      </>} footer={<SirControls sir={sir} sirRows={sirRows} totalRows={includedRows.length} netKg={includedRows.reduce((sum, item) => sum + (Number(item.netKg) || 0), 0)} disabled={loading} onChange={onSirChange} onItsAll={onItsAll}>
        {/* Бюджет и подбор цен — в нижней строке справа; по ИТП и по СУР цены не подбираются. */}
        {!fixedValue && <>
          {!wtoActive(sir) && <BudgetMeter budget={budget} totalUsd={notCalculated ? null : customsPaymentsUsd(result)} />}
          {/* key: новое сообщение — окошко закрыто, даже если прошлое оставили открытым. */}
          {!blocking && <BudgetNotice key={budget.notice} text={budget.notice} />}
          <BudgetRunButton budget={budget} disabled={loading || pendingRun !== null} primary={noPrices && !hasCodeProblems} blockedReason={codeFirst ?? nothingToPrice} wto={wtoActive(sir)} onRun={startRun} onUndo={onUndoPrices} canUndo={canUndoPrices} onRestore={restoreInitial} canRestore={replaceable > 0} />
        </>}
      </SirControls>} />

      {/* Пока есть ошибки строк, причина неудачного подбора — та же, что в баннере. */}
      {!fixedValue && !blocking && <BudgetStatus budget={budget} onFourDecimals={() => { budget.setPriceDecimals(4); void startRun(budget.lastMode, 4) }} />}

      <div className={selectedRow && panelOpen ? 'rs-layout with-panel' : 'rs-layout'}>
        <section className="rs-card card" aria-label="Строки расчёта">
          <div className="rs-filterbar">
            <Segmented role="radiogroup" label="Какие строки показать" value={filter} onChange={setFilter}
              options={tabs.map((tab) => ({ value: tab.value, count: tab.count, disabled: tab.count === 0 && filter !== tab.value,
                label: <>{tab.value === 'ai' && <span className="ai-dot" aria-hidden="true" />}{tab.label}</> }))} />
            {filter === 'attention' && (counts.bad > 0 || counts.warn > 0) && <p className="rs-counts">
              {counts.bad > 0 && <span className="bad"><StateIcon state="bad" /> ошибки {counts.bad}</span>}
              {counts.warn > 0 && <span className="warn"><StateIcon state="warn" /> предупреждения {counts.warn}</span>}
            </p>}
            {changed.length > 0 && <p className="rs-changed" title="Цена единицы отличается от цены в Excel: правка или подбор под кассу">изменено цен: <b>{changed.length}</b></p>}
            <SearchField className="rs-search" value={query} onChange={setQuery} placeholder="Товар или код" label="Найти товар или код" />
          </div>

          <ResultTable result={result} items={items} rows={rows} visible={visible} common={common} allColumns={allColumns} sir={sir} delivery={delivery} notCalculated={notCalculated}
            filtered={filter !== 'all' || Boolean(needle)} emptyText={filter === 'attention' && !needle ? 'Строк, требующих внимания, больше нет.' : NOTHING_FOUND} onShowAll={() => { setFilter('all'); setQuery('') }}
            selected={selected} flashRow={flashRow} loading={loading} onRowClick={rowClick} priceOf={priceOf} priceInput={priceInput} onAntiDumpingChoice={onAntiDumpingChoice} wrapRef={tableWrapRef} tableRef={tableRef} />
        </section>

        {selectedRow && panelOpen && <>
          <div className="rs-backdrop" onClick={() => setPanelOpen(false)} aria-hidden="true" />
          <RowPanel
            key={selectedRow.index}
            item={selectedRow.item}
            source={items[selectedRow.index]}
            index={selectedRow.index}
            problems={selectedRow.problems}
            antiDumpingInfo={selectedRow.antiDumpingInfo}
            position={selectedPosition >= 0 ? selectedPosition + 1 : selectedRow.index + 1}
            count={selectedPosition >= 0 ? visible.length : rows.length}
            onPrev={selectedPosition > 0 ? () => moveRef.current(-1) : undefined}
            onNext={selectedPosition >= 0 && selectedPosition < visible.length - 1 ? () => moveRef.current(1) : undefined}
            onClose={() => setPanelOpen(false)}
            priceField={<label className="rp-price-field">{priceInput(selectedRow.index, false, itsMode ? 'ИТС, USD за 1 кг' : 'Цена за штуку, USD', selectedRow.problems.some((problem) => problem.kind === 'price'))}<i>{itsMode ? 'USD/кг' : 'USD'}</i></label>}
            aiNote={selectedRow.aiNote}
            onRejectCheck={!fixedValue && !wtoActive(sir) && budgetAmount(budget) !== null && budget.gap !== null && budget.running === null && pendingRun === null && changedFromRows(items, result).includes(selectedRow.index) ?() => rejectCheck(selectedRow.index) : undefined}
            edited={!itsMode && !selectedRow.item.excluded && !selectedRow.aiNote && priceDiffers(items[selectedRow.index]?.sourcePricePerPair, priceOf(selectedRow.index))}
            sirMode={sirMode}
            itsMode={itsMode}
            loading={loading}
            onChangeCode={() => onChangeCode(selectedRow.index)}
            onAgent={onAgent ? () => { const index = selectedRow.index; setPanelOpen(false); onAgent(index) } : undefined}
            onToggleIncluded={(included) => onToggleIncluded(selectedRow.index, included)}
            onAntiDumpingChoice={(key) => onAntiDumpingChoice(selectedRow.index, key)}
          />
        </>}
      </div>
      {glovesOpen && gloves && <GlovesDocuments gloves={gloves} onClose={() => setGlovesOpen(false)} onDownload={(next) => { setGlovesOpen(false); onGlovesDocuments?.(next) }} />}
      {compareOpen && <SirCompareModal result={result} items={items} sir={sir} preview={previewSir} onClose={closeCompare} />}
    </div>
  )
}
