import { useEffect, useRef, useState } from 'react'
import { AiDot, BudgetStatus, budgetAmount, RunMode } from '@/features/goods/components/BudgetTool/BudgetTool'
import { usePriceInput } from '@/features/goods/components/ResultStep/usePriceInput'
import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { useBudgetDistribution } from '@/features/goods/hooks/useBudgetDistribution'
import { useServerAutosave } from '@/features/goods/hooks/useServerAutosave'
import { takeAutoFit } from '@/features/goods/lib/autoFit'
import { invoiceMode, wtoActive } from '@/features/goods/lib/customsMode'
import { ensureItemIds, normalizeParams } from '@/features/goods/lib/draftStorage'
import { problemGroups, rowProblems } from '@/features/goods/lib/errorGroups'
import { exportItems } from '@/features/goods/lib/exportItems'
import { changedFromRows, shownPrice } from '@/features/goods/lib/priceChanges'
import { requestErrorMessage } from '@/features/goods/lib/requestErrorMessage'
import { resultPriceActions } from '@/features/goods/lib/resultPriceActions'
import { calculatedRows, parseCalculatorNumber, rowPaymentKzt } from '@/features/goods/lib/resultValues'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { DocumentIcon, DownloadIcon, SparkleIcon } from '@/shared/components/icons'
import { Toast } from '@/shared/components/Toast/Toast'
import { useStableCallback } from '@/shared/hooks/useStableCallback'
import { formatRuDate, savedAtText } from '@/shared/lib/dates'
import { photosOf } from '@/shared/lib/itemPhotos'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { BeforeNavigate, beforeNavigateEvent, paths } from '@/shared/router/router'
import { GlovesBatch, GoodsCalculationInput, GoodsCalculationResult, GoodsEstimate, GoodsItemInput, GoodsParams, GoodsResultTools } from '@/shared/types/goods'
import { User } from '@/shared/types/user'
import { BatchBar, CASH_FIELD_ID } from './components/BatchBar'
import { BatchHead } from './components/BatchHead'
import { BatchSummary } from './components/BatchSummary'
import { BatchTable } from './components/BatchTable'
import { GloveFile, GloveFileKind, gloveFileUrl, glovesApi } from './glovesApi'
import { cashRest } from './lib/cashRest'
import { GloveForm } from './lib/createGloveEstimate'
import { takeFilesNotice } from './lib/filesNotice'
import { useWagonCheck } from './lib/useWagonCheck'
import '@/shared/styles/list-page.css'
import './gloves.css'

const positive = (value: unknown) => (parseCalculatorNumber(value as string) ?? 0) > 0
const savedText = (at?: string) => savedAtText(at).toLowerCase()
const sameNumber = (a?: string, b?: string) => parseCalculatorNumber(a) === parseCalculatorNumber(b)
const isNumber = (value: string) => /^\d+(\.\d+)?$/.test(value)
const withoutPhotos = (items: GoodsItemInput[]) => items.map(({ photoUrl: _photoUrl, photoUrls: _photoUrls, ...item }) => ({ ...item, photoUrl: '' }))

// Сохранённая партия. Содержимое — после загрузки сметы: подбор цен сразу получает её кассу.
export function GloveBatchPage({ user, batchId, onLogout }: { user: User; batchId: number; onLogout: () => void }) {
  const [estimate, setEstimate] = useState<GoodsEstimate | null>(null)
  const [error, setError] = useState<{ missing: boolean; text: string } | null>(null)

  useEffect(() => {
    let active = true
    goodsEstimatesApi.get(batchId).then((loaded) => { if (active) setEstimate(loaded) })
      .catch((reason) => { if (active) setError({ missing: (reason as { status?: number }).status === 404, text: requestErrorMessage(reason) }) })
    return () => { active = false }
  }, [batchId])

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="gloves" onLogout={onLogout} />
    <section className="directory-page gl-page">
      {estimate?.input?.gloves ? <Batch estimate={estimate} user={user} />
        : estimate ? <EmptyState title="Это обычная смета, не партия перчаток" action={<Link href={paths.goods(batchId)}>Открыть смету</Link>} />
        : error?.missing ? <EmptyState title="Партия не найдена" action={<Link href={paths.gloves}>Все партии</Link>} />
        : <>
          <BatchHead title="Партия" />
          {error ? <Alert>{error.text}</Alert> : <p className="loading-text" role="status">Загружаем партию…</p>}
        </>}
    </section>
  </main>
}

// Партия — смета товаров: расчёт, подбор цен под кассу, правка цен и автосохранение — те же, что у калькулятора смет
// (GoodsCalculator, ResultStep), связаны так же. Черновик в браузере не ведётся: всё сразу уходит на сервер.
function Batch({ estimate, user }: { estimate: GoodsEstimate; user: User }) {
  const estimateId = estimate.id
  const [initial] = useState(() => {
    const { items, ...params } = estimate.input
    return { params: normalizeParams(params), items: ensureItemIds(items ?? []), result: estimate.result ?? null, source: params.source ?? null }
  })
  const { source } = initial
  const [params, setParams] = useState<GoodsParams>(initial.params)
  const [items, setItems] = useState<GoodsItemInput[]>(initial.items)
  const [result, setResult] = useState<GoodsCalculationResult | null>(initial.result)
  const [previousBulkResult, setPreviousBulkResult] = useState<GoodsCalculationResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [preparing, setPreparing] = useState(false)
  // Ошибка расчёта — тостом; что мешает скачать документы — рядом с кнопкой, в строке заголовка.
  const [error, setError] = useState('')
  const [stepError, setStepError] = useState('')
  const [notice, setNotice] = useState('')
  const [filesNotice, setFilesNotice] = useState('')
  const [saving, setSaving] = useState({ text: savedText(estimate.updatedAt), failed: false })
  // null — список файлов ещё не пришёл, false — не загрузился.
  const [files, setFiles] = useState<GloveFile[] | null | false>(null)
  const [pendingRun, setPendingRun] = useState<{ mode: RunMode; decimals?: 4 } | null>(null)
  const calculationRequestRef = useRef(0)
  // Цены до повторного подбора и признак «подбор поставил цены»: подбор не удался — прежние цены возвращаются.
  const beforeRefit = useRef<GoodsCalculationResult | null>(null)
  const applied = useRef(false)
  const tableRef = useRef<HTMLTableElement>(null)
  const confirm = useConfirm()

  const gloves = params.gloves as GlovesBatch
  const setGloves = (patch: Partial<GlovesBatch>) => setParams((current) => ({ ...current, gloves: { ...current.gloves as GlovesBatch, ...patch } }))

  const autosave = useServerAutosave({
    estimateId,
    state: { params, items, result, source },
    enabled: true,
    onSaving: () => setSaving({ text: 'сохраняется…', failed: false }),
    onSaved: () => setSaving({ text: savedText(), failed: false }),
    onError: (message) => setSaving({ text: `не сохранено: ${message}. Повторим автоматически`, failed: true }),
  })
  useEffect(() => {
    autosave.setBaseline(initial)
    const text = takeFilesNotice(estimateId)
    if (text) setFilesNotice(text)
    let active = true
    glovesApi.files(estimateId).catch(() => false as const).then((list) => { if (active) setFiles(list) })
    // Доставку успели сохранить, а пересчёт с ней — нет (закрыли вкладку, сбой сети): суммы пересчитываются при открытии.
    const { params: saved, result: calculated } = initial
    if (calculated && saved.deliveryMode === 'total' && isNumber(saved.deliveryTotalUsd) && !sameNumber(saved.deliveryTotalUsd, calculated.deliveryTotalUsd)) void calculate(withResultPrices(initial.items), false)
    return () => { active = false }
  }, [])

  const { withResultPrices, changeResultPrice, recalculateResultPrice, restoreInitialResult, applyDistributedPrices } = resultPriceActions({ items, result, invoicePrices: params.resultTools?.invoicePrices, previousBulkResult, setItems, setResult, setPreviousBulkResult, calculate })
  const setResultTool = <K extends keyof GoodsResultTools>(key: K, value: GoodsResultTools[K]) =>
    setParams((current) => ({ ...current, resultTools: { ...current.resultTools, [key]: value } }))
  const budget = useBudgetDistribution({ estimateId, unit: 'шт', result, items: withResultPrices(items), preview: previewCalculation, apply: (next) => { applied.current = true; applyDistributedPrices(next) }, saved: params.resultTools?.budget, onSave: (value) => setResultTool('budget', value) })

  const calculationInput = (list: GoodsItemInput[], next: GoodsParams): GoodsCalculationInput => ({ ...next, wto: wtoActive(next), items: withoutPhotos(list), source: source ?? undefined })

  // Пересчёт партии; фото в запрос не идут. Ответ на устаревший запрос не применяется.
  async function calculate(itemsOverride?: GoodsItemInput[], updateInputItems = true, paramsOverride?: GoodsParams) {
    const list = itemsOverride ?? items
    const requestId = calculationRequestRef.current + 1
    calculationRequestRef.current = requestId
    setLoading(true); setError('')
    if (itemsOverride && updateInputItems) setItems(itemsOverride)
    try {
      const calculated = await goodsEstimatesApi.calculate(calculationInput(list, paramsOverride ?? params))
      if (requestId === calculationRequestRef.current) setResult(calculated)
    } catch (reason) {
      if (requestId === calculationRequestRef.current) setError(requestErrorMessage(reason))
    } finally {
      if (requestId === calculationRequestRef.current) setLoading(false)
    }
  }

  // Пробный расчёт для подбора цен: без показа и сохранения.
  function previewCalculation(nextItems: GoodsItemInput[]) {
    return goodsEstimatesApi.calculate(calculationInput(nextItems, params))
  }

  const included = items.flatMap((item, index) => item.excluded ? [] : [index])
  // Другой режим ТС или пошлина ВТО (их выбирают на странице сметы): цены там не подбираются и не правятся.
  const otherMode = !invoiceMode(params) || wtoActive(params)
  const noPrices = !result || !otherMode && included.every((index) => !positive(shownPrice(items, result, index)))
  const priced = noPrices ? null : result
  const replaceable = changedFromRows(items, result).length
  const hasCodeProblems = result !== null && problemGroups(result, items.map((item) => item.code)).some((group) => group.kind === 'code')
  const blocked = otherMode ? 'В смете выбран другой режим расчёта — подбор цен работает «По инвойсу» с обычной пошлиной'
    : hasCodeProblems ? 'Сначала исправьте коды ТН ВЭД в смете'
    : budget.gap === null ? 'В смете неверно задана норма остатка кассы — исправьте её на странице сметы'
    : included.length > 0 && replaceable === 0 && included.every((index) => positive(shownPrice(items, result, index))) ? 'У всех строк цена введена вручную — подбирать нечего'
    : ''
  const fitting = budget.running !== null || pendingRun !== null
  // Пока идёт подбор, прежние цены сброшены: итог по ним ничего не значит.
  const summed = fitting ? null : priced
  // У строки нет цены или ошибка расчёта: сервер сложил остальные, и остаток кассы по такому итогу был бы завышен.
  const incomplete = summed !== null && calculatedRows(summed) < summed.totals.totalCount

  // Как на странице сметы (ResultStep): без кассы — курсор в её поле; цены прошлого подбора подбор не меняет, поэтому после
  // подтверждения они сбрасываются, и подбор идёт, когда закончится пересчёт (pendingRun).
  async function startRun(mode: RunMode, decimals?: 4) {
    if (blocked) return
    if (budgetAmount(budget) === null) { document.getElementById(CASH_FIELD_ID)?.focus(); return }
    if (result && replaceable === 0) { void budget.run(mode, decimals); return }
    if (replaceable > 0) {
      if (!(await confirm({ title: `Заменить текущие цены у ${replaceable} ${plural(replaceable, 'строки', 'строк', 'строк')}?`, action: 'Заменить' }))) return
      beforeRefit.current = result
      budget.reset()
    }
    setPendingRun({ mode, decimals })
    restoreInitialResult()
  }

  useEffect(() => {
    if (!pendingRun || loading) return
    setPendingRun(null)
    applied.current = false
    void budget.run(pendingRun.mode, pendingRun.decimals).then(() => {
      const previous = beforeRefit.current
      beforeRefit.current = null
      // Подбор не удался — без этого партия осталась бы без цен: кнопки «Отменить подбор», как в смете, здесь нет.
      if (previous && !applied.current) setResult(previous)
    })
  }, [pendingRun, loading, budget])

  // Только что созданная партия: цены подбираются сами, один раз.
  const autoFitReady = !loading && result !== null && noPrices && !blocked && budgetAmount(budget) !== null
  useEffect(() => {
    if (autoFitReady && takeAutoFit(estimateId)) void startRun('ai')
  }, [autoFitReady])

  // Список и страница сметы читают партию с сервера: уходя, сначала дожидаемся пересчёта и сохраняем правки. Не сохранилось — вопрос.
  const { unsaved, saveNow } = autosave
  const dirty = unsaved || loading || fitting
  const loadingRef = useRef(loading)
  loadingRef.current = loading
  const fittingRef = useRef(fitting)
  fittingRef.current = fitting
  const leaving = useRef(false)
  const beforeNavigate = useStableCallback(async (event: Event) => {
    event.preventDefault()
    if (leaving.current) return
    leaving.current = true
    // Правка в поле применяется при выходе из него: выходим сами, иначе сохранится цена без пересчёта.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await new Promise((resolve) => window.setTimeout(resolve))
    if (fittingRef.current && !(await confirm({ title: 'Идёт подбор цен. Уйти?', text: 'Подбор прервётся, партия останется без цен — их придётся подобрать заново.', action: 'Уйти', danger: true }))) {
      leaving.current = false
      return
    }
    while (loadingRef.current) await new Promise((resolve) => window.setTimeout(resolve, 50))
    const leave = await saveNow().then(() => true, () => confirm({ title: 'Уйти без сохранения?', text: 'Последние правки не сохранились на сервере и пропадут.', action: 'Уйти', danger: true }))
    leaving.current = false
    if (!leave) return
    window.removeEventListener(beforeNavigateEvent, beforeNavigate)
    ;(event as BeforeNavigate).detail.proceed()
  })
  useEffect(() => {
    if (!dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    window.addEventListener(beforeNavigateEvent, beforeNavigate)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      window.removeEventListener(beforeNavigateEvent, beforeNavigate)
    }
  }, [dirty, beforeNavigate])

  const form: GloveForm = { number: gloves.number, invoiceDate: gloves.invoiceDate, wagon: gloves.wagon, deliveryUsd: params.deliveryTotalUsd, cashUsd: budget.budget }
  function changeField(field: keyof GloveForm, value: string) {
    setStepError('')
    if (field === 'cashUsd') budget.setBudget(value)
    else if (field === 'deliveryUsd') setParams((current) => ({ ...current, deliveryTotalUsd: value }))
    else setGloves({ [field]: value })
  }

  // Доставка сверяется с той, с которой посчитан результат, номер — с именем сметы: выход из поля без правки ничего не делает.
  // Пересчёт не удался — следующий выход из поля повторит его.
  const savedNumber = useRef(gloves.number.trim())
  function leaveField(field: keyof GloveForm) {
    if (field === 'deliveryUsd' && result && !sameNumber(params.deliveryTotalUsd, result.deliveryTotalUsd)) {
      if (!isNumber(params.deliveryTotalUsd)) {
        setStepError('Укажите доставку числом')
        setParams({ ...params, deliveryTotalUsd: result.deliveryTotalUsd })
        return
      }
      const next: GoodsParams = { ...params, deliveryMode: 'total' }
      setStepError('')
      setParams(next)
      void calculate(withResultPrices(items), false, next)
    }
    if (field === 'number') {
      const number = gloves.number.trim()
      if (number !== gloves.number) setGloves({ number })
      if (!number || number === savedNumber.current) return
      const previous = savedNumber.current
      savedNumber.current = number
      goodsEstimatesApi.update(estimateId, { name: number, client: estimate.client, assessmentDate: estimate.assessmentDate })
        .catch((reason) => { savedNumber.current = previous; setError(`Смета не переименована: ${requestErrorMessage(reason)}`) })
    }
  }

  function changeBrand(index: number, value: string) {
    const id = items[index].id ?? ''
    const { [id]: _previous, ...brands } = gloves.brands ?? {}
    setGloves({ brands: value.trim() ? { ...brands, [id]: value } : brands })
  }

  async function downloadDocuments() {
    const number = gloves.number.trim()
    if (!number) { setStepError('Укажите номер инвойса'); return }
    if (!gloves.invoiceDate) { setStepError('Укажите дату инвойса'); return }
    if (!result) return
    // Сервер посчитает документы с доставкой из поля — суммы на экране должны быть с ней же.
    if (!sameNumber(params.deliveryTotalUsd, result.deliveryTotalUsd)) { setStepError('Доставка изменена, а суммы не пересчитаны — выйдите из поля доставки'); return }
    const done = calculatedRows(result)
    if (done < result.totals.totalCount && !(await confirm({ title: `Перед выгрузкой: рассчитано ${done} из ${result.totals.totalCount} строк — итог неполный. Выгрузить документы всё равно?`, action: 'Выгрузить' }))) return
    setPreparing(true); setStepError(''); setNotice('')
    try {
      const { pdf } = await glovesApi.documents({ ...params, wto: wtoActive(params), items: exportItems(items, result), source: source ?? undefined }, `${number}.zip`)
      if (pdf === 'missing') setNotice('PDF не создан: на этом сервере нет конвертера. Остальные файлы в архиве.')
      if (pdf === 'failed') setNotice('PDF не получился, попробуйте скачать ещё раз. Остальные файлы в архиве.')
    } catch (reason) {
      setStepError(requestErrorMessage(reason))
    } finally {
      setPreparing(false)
    }
  }

  // Исключённые строки в документы не идут — и в сверку тоже.
  const warnings = useWagonCheck(items.filter((item) => !item.excluded), gloves.wagonTotals ?? null)
  // Без результата поля цены не рисуются. В других режимах цена не правится.
  const { priceInput } = usePriceInput({ result: result!, items, notes: budget.notes, sirMode: false, locked: otherMode, field: 'pricePerPair', tableRef, onPriceChange: changeResultPrice, onPriceBlur: recalculateResultPrice, onFocusCell: () => undefined })
  const notes = otherMode ? {} : budget.notes
  // Норма остатка — из настроек подбора сметы; введена с ошибкой — обычная.
  const norm = budget.gap ? { min: budget.gapMin, max: budget.gapMax } : { min: '', max: '' }

  const file = (kind: GloveFileKind, label: string) => {
    const found = files ? files.find((item) => item.kind === kind) : undefined
    return <div className={`gl-file-slot ${kind}`}><span>{label}</span>
      {found ? <a className="gl-file" href={gloveFileUrl(estimateId, kind)} download={found.name} title={`Скачать ${found.name}`}><DocumentIcon /><span>{found.name}</span></a>
        : <span className="gl-file none">{files ? 'не сохранён' : files === false ? 'список файлов не загружен' : 'Загружаем…'}</span>}
    </div>
  }
  const fitButton = (primary: boolean, label: string) => <Button variant={primary ? 'primary' : 'secondary'} icon={<SparkleIcon className={primary ? undefined : 'goods-ai-icon'} />}
    disabled={loading || preparing || Boolean(blocked)} loading={fitting} loadingText="Подбираем цены…" onClick={() => void startRun('ai')}>{label}</Button>

  return <>
    <BatchHead title={gloves.number.trim() || 'Партия'} actions={<>
      {stepError && <span className="gl-failed" role="alert">{stepError}</span>}
      {noPrices ? fitButton(true, 'Подобрать цены') : <>
        {fitButton(false, 'Подобрать цены заново')}
        <Button icon={<DownloadIcon />} disabled={loading || fitting} loading={preparing} loadingText="Готовим документы…" onClick={() => void downloadDocuments()}>Документы партии</Button>
      </>}
    </>}>
      <span>
        {gloves.invoiceDate && `от ${formatRuDate(gloves.invoiceDate)} · `}
        {estimate.ownerName && estimate.ownerId !== user.id && `сотрудник ${estimate.ownerName} · `}
        <span className={saving.failed ? 'gl-failed' : undefined} role={saving.failed ? 'alert' : 'status'}>{saving.text}</span>
        {' · '}<Link href={paths.goods(estimateId)}>открыть как смету</Link>
      </span>
    </BatchHead>
    {filesNotice && <Alert tone="warn" onClose={() => setFilesNotice('')}>Партия сохранена, но исходные файлы сохранить не удалось: {filesNotice}</Alert>}
    {/* Пока подбираются цены, партию не меняем: подбор к изменённой смете цены не применит. */}
    <fieldset className="gl-lock" disabled={fitting}>
      <BatchBar form={form} onChange={changeField} onBlur={leaveField}>
        {file('detail', 'Файл поставщика')}
        {file('wagon', 'Файл вагона')}
      </BatchBar>
      <div className="gl-work">
        <div className="card gl-rows">
          <BatchTable tableRef={tableRef} onBrand={changeBrand} totalCost={priced?.totals.totalCostUsd} totalPayment={priced?.totals.customsPaymentsKzt} rows={items.map((item, index) => {
            const row = result?.items[index]
            const model = gloves.models?.[item.id ?? ''] ?? ''
            const shown = priced && !item.excluded ? row : undefined
            return {
              photos: photosOf(item), model, code: item.code, brand: gloves.brands?.[item.id ?? ''] ?? '',
              places: item.places, pairs: item.pairs, grossKg: item.grossKg, excluded: item.excluded,
              name: <div className="gl-name" title={item.name}>{item.name}</div>,
              note: item.excluded ? undefined : rowProblems({ errors: row?.errors }, item.code).map((problem) => problem.text).join('; ') || undefined,
              price: row && !item.excluded ? <><AiDot note={notes[index]} />{priceInput(index, true, `Цена, USD, ${model || `строка ${index + 1}`}`)}</> : undefined,
              cost: shown?.costUsd, payment: shown && rowPaymentKzt(shown),
            }
          })} />
        </div>
        <BatchSummary result={summed} usdKzt={result?.usdKzt} gapMin={norm.min || undefined} gapMax={norm.max || undefined}
          incomplete={incomplete} rest={summed && !incomplete ? cashRest(budget.budget, summed, norm.min, norm.max) : null}
          check={gloves.wagonTotals ? warnings ?? 'Сверяем…' : 'Файл вагона не сохранён — сверки нет'}>
          {!otherMode && <BudgetStatus budget={budget} onFourDecimals={() => { budget.setPriceDecimals(4); void startRun('ai', 4) }} />}
          {!otherMode && budget.notice && <Alert tone="info">{budget.notice}</Alert>}
          {blocked && <span>{blocked}</span>}
          {priced && Object.keys(notes).length > 0 && <span><span className="ai-dot" aria-hidden="true" /> цена оценена ИИ — её можно поправить</span>}
        </BatchSummary>
      </div>
    </fieldset>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    {notice && <Toast tone="info" duration={0} onClose={() => setNotice('')}>{notice}</Toast>}
  </>
}
