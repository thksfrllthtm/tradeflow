import { useState } from 'react'
import { goodsApi } from '@/shared/api/goodsApi'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { GoodsParseResult } from '@/shared/types/goods'
import { ExcelPreview } from '@/features/goods/components/ImportStep/ExcelPreview'
import { findHeaderRow, guessColumns } from './nct'
import { nctApi } from './nctApi'

type Field = 'name' | 'hsCode' | 'manufacturer'
const fields: { value: Field; label: string }[] = [
  { value: 'name', label: 'Наименование' },
  { value: 'hsCode', label: 'HC code (ТН ВЭД)' },
  { value: 'manufacturer', label: 'Производитель' },
]

// Загрузка инвойса: файл → строка заголовков и колонки находятся сами (их можно поправить щелчком
// по заголовку листа) → флажками отмечены строки → партия. Строка «итого» не берётся.
export function InvoiceImport({ onCreated }: { onCreated: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [parsed, setParsed] = useState<GoodsParseResult | null>(null)
  const [sheet, setSheet] = useState('')
  const [headerRow, setHeaderRow] = useState(1)
  const [mapping, setMapping] = useState<Partial<Record<Field, string>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // auto — найти строку заголовков самим (новый файл или лист); число, введённое сотрудником, не трогаем.
  async function load(next: File, options: { sheet?: string; headerRow: number }, auto = false) {
    if (!/\.xlsx$/i.test(next.name)) { setError('Нужен файл Excel .xlsx (старый .xls пересохраните в Excel как .xlsx)'); return }
    setBusy(true); setError('')
    try {
      let result = await goodsApi.parseXlsx(next, { ...options, dataStartRow: options.headerRow + 1 })
      let guess = guessColumns(result.headers)
      const found = auto && (guess.name < 0 || guess.hsCode < 0) ? findHeaderRow(result.headers, result.rows) : null
      if (found) {
        options = { ...options, headerRow: found }
        result = await goodsApi.parseXlsx(next, { ...options, dataStartRow: found + 1 })
        guess = guessColumns(result.headers)
      }
      setFile(next); setParsed(result); setSheet(options.sheet ?? result.sheets[0]?.name ?? ''); setHeaderRow(options.headerRow)
      setMapping(Object.fromEntries(fields.filter((field) => guess[field.value] >= 0).map((field) => [field.value, result.headers[guess[field.value]]])))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  function assign(header: string, field: string) {
    setMapping((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([, value]) => value !== header)) as Partial<Record<Field, string>>
      if (field) next[field as Field] = header
      return next
    })
  }

  async function create() {
    if (!file || !parsed) return
    const column = (field: Field) => parsed.headers.indexOf(mapping[field] ?? '') + 1
    if (fields.some((field) => column(field.value) < 1)) { setError('Выберите колонки: наименование, HC code и производитель'); return }
    setBusy(true); setError('')
    try {
      onCreated(await nctApi.createBatch(file, {
        sheet, headerRow, name: column('name'), hsCode: column('hsCode'), manufacturer: column('manufacturer'),
        rows: parsed.rows.filter((row) => row.included).map((row) => row.sourceRow),
      }))
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  const xlsx = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const picker = (label: string) => <input type="file" accept={xlsx} disabled={busy} aria-label={label}
    onChange={(event) => { const next = event.target.files?.[0]; event.target.value = ''; if (next) void load(next, { headerRow: 1 }, true) }} />

  if (!parsed) return <section className="nct-import">
    <DropZone accept={xlsx} disabled={busy} label="Инвойс поставщика" onFile={(next) => void load(next, { headerRow: 1 }, true)}
      title={busy ? 'Читаю файл…' : 'Перетащите инвойс поставщика сюда'} hint="или нажмите, чтобы выбрать файл .xlsx"
      steps={['Колонки наименования, HC code и производителя найдутся по заголовкам', 'Поля заявок заполнятся по правилам шаблона НКТ', 'ОКТРУ предложит ИИ, вы подтвердите']} />
    {error && <p className="nct-banner error" role="alert">{error}</p>}
  </section>

  const included = parsed.rows.filter((row) => row.included)
  const missing = fields.filter((field) => !mapping[field.value])
  const ready = missing.length === 0 && included.length > 0

  return <section className="nct-import">
    <div className="nct-setup">
      <div className="nct-setup-file">
        <label className="secondary nct-file">{picker('Другой инвойс')}{file?.name} · другой файл</label>
        {parsed.sheets.length > 1 && <label className="nct-inline">Лист
          <select value={sheet} disabled={busy} onChange={(event) => file && void load(file, { sheet: event.target.value, headerRow: 1 }, true)}>
            {parsed.sheets.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>}
        <label className="nct-inline">Заголовки в строке
          <input type="number" min={1} value={headerRow} disabled={busy}
            onChange={(event) => { const value = Math.max(1, Number(event.target.value) || 1); if (file) void load(file, { sheet, headerRow: value }) }} />
        </label>
      </div>
      <div className="nct-setup-foot">
        <span>{missing.length > 0
          ? <span className="nct-missing">Не найдена колонка: {missing.map((field) => field.label).join(', ')}. Щёлкните по её заголовку в листе ниже.</span>
          : included.length > 0 ? <>Будет создано <b>{included.length}</b> {plural(included.length, 'заявка', 'заявки', 'заявок')} — по одной на строку. Снимите флажок у строк, которые регистрировать не нужно.</> : 'Отметьте строки для регистрации.'}</span>
        <button type="button" onClick={() => void create()} disabled={!ready || busy}>{busy ? 'Обработка…' : `Создать партию · ${included.length}`}</button>
      </div>
    </div>
    {error && <p className="nct-banner error" role="alert">{error}</p>}
    <ExcelPreview headers={parsed.headers} rows={parsed.rows} fields={fields}
      fieldForHeader={(header) => fields.find((field) => mapping[field.value] === header)?.value ?? ''}
      onFieldChange={assign}
      onIncludedChange={(sourceRow, value) => setParsed((current) => current && { ...current, rows: current.rows.map((row) => row.sourceRow === sourceRow ? { ...row, included: value } : row) })} />
  </section>
}
