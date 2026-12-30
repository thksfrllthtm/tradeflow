import { useEffect, useRef, useState } from 'react'
import { requestAutoFit } from '@/features/goods/lib/autoFit'
import { requestErrorMessage } from '@/features/goods/lib/requestErrorMessage'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { SparkleIcon } from '@/shared/components/icons'
import { Toast } from '@/shared/components/Toast/Toast'
import { todayIso } from '@/shared/lib/dates'
import { navigate, paths } from '@/shared/router/router'
import { formatCode } from '@/shared/tnved/codes'
import { User } from '@/shared/types/user'
import { BatchBar } from './components/BatchBar'
import { BatchHead } from './components/BatchHead'
import { BatchSummary } from './components/BatchSummary'
import { BatchTable } from './components/BatchTable'
import { GloveName, GloveParseResult, GloveRow, glovesApi } from './glovesApi'
import { createGloveEstimate, GloveForm } from './lib/createGloveEstimate'
import { setFilesNotice } from './lib/filesNotice'
import { useWagonCheck } from './lib/useWagonCheck'
import '@/shared/styles/list-page.css'
import './gloves.css'

const isNumber = (value: string) => /^\d+(\.\d+)?$/.test(value)
const sameName = (a: GloveName, b: GloveName) => a.name === b.name && a.code === b.code

// Новая партия перчаток: файлы читаются сразу после выбора; «Подобрать цены» сохраняет партию и открывает её страницу, где
// цены подберутся сами.
export function GloveNewPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [detail, setDetail] = useState<File | null>(null)
  const [wagonFile, setWagonFile] = useState<File | null>(null)
  const [form, setForm] = useState<GloveForm>(() => ({ number: '', invoiceDate: todayIso(), cashUsd: '', deliveryUsd: '840', wagon: '' }))
  // saved — строки, как их вернул сервер: по ним видно, что изменили на странице.
  const [batch, setBatch] = useState<GloveParseResult & { saved: GloveRow[] } | null>(null)
  const [task, setTask] = useState<'' | 'read' | 'wagon' | 'create'>('')
  // Файл не прочитан — тостом; что мешает подбору — рядом с кнопкой, в строке заголовка.
  const [readError, setReadError] = useState('')
  const [stepError, setStepError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const rows = batch?.rows ?? []
  const wagon = batch?.wagon ?? null
  const warnings = useWagonCheck(rows, wagon)

  const setRow = (index: number, patch: Partial<GloveRow>) => {
    setStepError('')
    setBatch((current) => current && { ...current, rows: current.rows.map((row, at) => at === index ? { ...row, ...patch } : row) })
  }

  async function read(detailFile: File, wagonOfBatch: File | null) {
    setTask('read'); setReadError(''); setStepError(''); setBatch(null)
    try {
      const parsed = await glovesApi.parse(detailFile, wagonOfBatch)
      // У новой модели сразу выбрана подсказка ИИ.
      const parsedRows = parsed.rows.map((row) => row.name || !row.suggestion ? row : { ...row, name: row.suggestion.name, code: row.suggestion.code })
      // Выбранного наименования нет в списке — добавляем, иначе список показал бы пустой выбор.
      const names = [...parsed.names]
      for (const { name, code } of parsedRows) if (name && code && !names.some((item) => sameName(item, { name, code }))) names.push({ name, code })
      setBatch({ ...parsed, rows: parsedRows, names, saved: parsed.rows })
    } catch (reason) {
      setReadError(requestErrorMessage(reason))
    } finally {
      setTask('')
    }
  }

  function pickDetail(file: File) {
    setDetail(file)
    void read(file, wagonFile)
  }

  // Строки уже прочитаны — читаем только файл вагона, правки строк остаются. Не прочитался — остаётся прежний файл.
  async function pickWagon(file: File) {
    if (!batch) {
      setWagonFile(file)
      if (detail) void read(detail, file)
      return
    }
    setTask('wagon'); setReadError('')
    try {
      const parsed = await glovesApi.parseWagon(file)
      setWagonFile(file)
      setBatch((current) => current && { ...current, wagon: parsed })
    } catch (reason) {
      setReadError(requestErrorMessage(reason))
    } finally {
      setTask('')
    }
  }

  function clearWagon() {
    setWagonFile(null)
    if (batch) setBatch({ ...batch, wagon: null })
    // Вместе с файлом вагона файл поставщика не прочитался — пробуем без него.
    else if (detail) void read(detail, null)
  }

  async function fit() {
    if (!batch || !detail || task) return
    if (!form.number.trim()) { setStepError('Укажите номер инвойса'); return }
    if (!form.invoiceDate) { setStepError('Укажите дату инвойса'); return }
    if (!isNumber(form.deliveryUsd)) { setStepError('Укажите доставку числом'); return }
    if (!isNumber(form.cashUsd) || !(Number(form.cashUsd) > 0)) { setStepError('Укажите кассу числом больше нуля'); return }
    if (rows.length === 0 || rows.some((row) => !row.name || !row.code)) { setStepError('Выберите наименование и код у всех строк'); return }
    setTask('create'); setStepError('')
    try {
      // В справочник — только новые и изменённые модели: остальные могли поправить, пока страница открыта.
      // Марка: правка сотрудника или новая для справочника. Пустая из-за «无品牌» в файле марку справочника не стирает.
      const changed = rows.flatMap((row, index) => {
        const before = batch.saved[index], brand = row.brand.trim(), untouched = brand === before.brand.trim()
        if (row.known && sameName(row, before) && untouched && (brand === '' || brand === row.savedBrand)) return []
        return [{ model: row.model, name: row.name, code: row.code, brand: brand === '' && untouched ? row.savedBrand : brand }]
      })
      if (changed.length > 0) await glovesApi.saveModels(changed)
      const id = await createGloveEstimate(rows, form, wagon)
      // Партия уже создана: без исходных файлов она остаётся, об этом скажет её страница.
      // Дослать файлы позже нельзя, поэтому разовый сбой — вторая попытка сразу.
      const upload = () => glovesApi.saveFiles(id, detail, wagonFile)
      await upload().catch(upload).catch((reason) => setFilesNotice(id, requestErrorMessage(reason)))
      // Пока партия сохранялась, сотрудник ушёл в другой раздел — назад его не возвращаем: партия ждёт в списке.
      if (!mounted.current) return
      requestAutoFit(id)
      navigate(paths.glovesBatch(id), { replace: true })
    } catch (reason) {
      setStepError(requestErrorMessage(reason))
      setTask('')
    }
  }

  const busy = task !== ''
  const reading = 'Читаем файл…'
  const check = task === 'wagon' ? reading
    : wagon ? warnings ?? 'Сверяем…'
    : wagonFile && !batch ? 'Сверим, когда прочитаем файл поставщика'
    : 'Файл вагона не загружен — сверки не будет'

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="gloves" onLogout={onLogout} />
    <section className="directory-page gl-page">
      <BatchHead title="Новая партия" actions={<>
        {stepError && <span className="gl-failed" role="alert">{stepError}</span>}
        <Button icon={<SparkleIcon />} disabled={!batch || busy} loading={task === 'create'} loadingText="Сохраняем партию…" onClick={() => void fit()}>Подобрать цены</Button>
      </>}>
        <span>{batch ? 'Проверьте наименования и марки, введите кассу — и подберите цены' : 'Загрузите файл поставщика — строки появятся сами'}</span>
      </BatchHead>
      <fieldset className="gl-lock" disabled={task === 'create'}>
        <BatchBar form={form} onChange={(field, value) => { setStepError(''); setForm((current) => ({ ...current, [field]: value })) }}>
          <div className="gl-file-slot"><span>Файл поставщика</span>
            <DropZone compact accept=".xlsx" label="Файл поставщика" title={detail ? null : 'Перетащите файл .xlsx или нажмите'} disabled={busy} onFile={pickDetail} filled={detail?.name} filledTitle="Заменить файл" /></div>
          <div className="gl-file-slot wagon"><span>Файл вагона — если прислали</span>
            <DropZone compact accept=".xls,.xlsx" label="Файл вагона" title={wagonFile ? null : 'Перетащите файл .xls / .xlsx или нажмите'} disabled={busy} onFile={(file) => void pickWagon(file)} filled={wagonFile?.name} filledTitle="Заменить файл" onClear={clearWagon} /></div>
        </BatchBar>
        <div className="gl-work">
          <div className="card gl-rows">
            {batch ? <BatchTable onBrand={(index, brand) => setRow(index, { brand })} rows={rows.map((row, index) => {
              const chosen = batch.names.findIndex((item) => sameName(item, row))
              return {
                photos: [row.glovePhoto, row.packPhoto].filter(Boolean), model: row.model, isNew: !row.known, code: row.code, brand: row.brand,
                places: row.places, pairs: row.pairs, grossKg: row.grossKg,
                note: !row.known && row.suggestion?.why ? `Подсказка ИИ: ${row.suggestion.why}` : undefined,
                name: <select className="gl-cell" aria-label={`Наименование, ${row.model}`} title={row.name} value={chosen < 0 ? '' : String(chosen)}
                  onChange={(event) => { const { name, code } = batch.names[Number(event.target.value)]; setRow(index, { name, code }) }}>
                  <option value="" disabled>выберите</option>
                  {batch.names.map((item, at) => <option key={at} value={at}>{item.name} — {formatCode(item.code)}</option>)}
                </select>,
              }
            })} />
              : task === 'read' ? <p className="gl-reading" role="status"><span className="spinner" aria-hidden="true" />{reading}</p>
              : <div className="gl-intro">
                <h2>Строки партии появятся здесь</h2>
                <ol>
                  <li>Загрузите файл поставщика <span lang="zh">手套明细</span> и, если есть, файл вагона — программа прочитает и сверит их сама.</li>
                  <li>Проверьте наименования, коды и марки. Введите номер инвойса и кассу.</li>
                  <li>«Подобрать цены» — цены и суммы встанут в эту же таблицу, итог справа. Затем «Документы партии».</li>
                </ol>
              </div>}
          </div>
          <BatchSummary result={null} rest={null} check={check} fileWarnings={batch?.warnings ?? []} />
        </div>
      </fieldset>
    </section>
    {readError && <Toast onClose={() => setReadError('')}>{readError}</Toast>}
  </main>
}
