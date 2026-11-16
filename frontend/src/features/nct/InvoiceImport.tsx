import { FormEvent, useEffect, useRef, useState } from 'react'
import { goodsApi } from '@/shared/api/goodsApi'
import { Button, FileButton } from '@/shared/components/Button/Button'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { Modal } from '@/shared/components/Modal/Modal'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { plural } from '@/shared/lib/plural'
import { GoodsParseResult } from '@/shared/types/goods'
import { ExcelPreview } from '@/features/goods/components/ImportStep/ExcelPreview'
import { excludeThrough, namedColumns } from '@/shared/lib/sheetHeader'
import { findHeaderRow, guessColumns } from './nct'
import { nctApi } from './nctApi'
import '@/shared/styles/drawer.css'

type Field = 'name' | 'hsCode' | 'manufacturer'
const fields: { value: Field; label: string }[] = [
  { value: 'name', label: 'Наименование' },
  { value: 'hsCode', label: 'HC code (ТН ВЭД)' },
  { value: 'manufacturer', label: 'Производитель' },
]

// Название инвойса (заголовок партии в списке) и компания, от имени которой заявки подаются в НКТ (у каждой свой ключ).
type InvoiceDetails = { invoice: string; company: string }

// Загрузка инвойса: файл → окно «название инвойса и компания» (обязательно, без них дальше нельзя) → лист как в Excel:
// строка заголовков и колонки находятся сами (их можно поправить щелчком по заголовку листа) → флажками отмечены
// строки → партия. Строка «итого» не берётся.
export function InvoiceImport({ onCreated }: { onCreated: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [parsed, setParsed] = useState<GoodsParseResult | null>(null)
  const [sheet, setSheet] = useState('')
  const [mapping, setMapping] = useState<Partial<Record<Field, string>>>({})
  // Что идёт: чтение файла или создание партии — спиннер на своей кнопке, остальное недоступно.
  const [task, setTask] = useState<'' | 'read' | 'create'>('')
  const busy = task !== ''
  const [error, setError] = useState('')
  const [details, setDetails] = useState<InvoiceDetails | null>(null)
  const [asking, setAsking] = useState(false)
  const [companies, setCompanies] = useState<string[]>([])
  // Номер чтения файла: «Отмена» в окне до первого ввода возвращает к выбору файла, и запоздалый ответ разбора
  // уже не показывается.
  const reading = useRef(0)

  useEffect(() => {
    nctApi.status().then((status) => setCompanies(status.companies)).catch(() => undefined)
  }, [])

  // Новый инвойс: окно названия и компании открывается сразу, файл читается, пока его заполняют.
  function pick(next: File) {
    if (!/\.xlsx$/i.test(next.name)) { setError('Нужен файл Excel .xlsx (старый .xls пересохраните в Excel как .xlsx)'); return }
    if (!details) setAsking(true)
    void load(next)
  }

  function cancelDetails() {
    setAsking(false)
    if (details) return
    reading.current++
    setFile(null); setParsed(null); setTask('')
  }

  // Лист — как в Excel (колонки A, B, …). Строка заголовков таблицы находится сама: по ней угадываются
  // колонки, а она и шапка инвойса над ней снимаются с регистрации.
  async function load(next: File, nextSheet?: string) {
    const current = ++reading.current
    setTask('read'); setError('')
    try {
      const raw = await goodsApi.parseXlsx(next, { sheet: nextSheet, headerRow: 0, dataStartRow: 1 })
      if (current !== reading.current) return
      const header = findHeaderRow(raw.headers, raw.rows)
      const result = header ? excludeThrough(raw, header) : raw
      const guess = guessColumns(header ? namedColumns(raw, header).names : [])
      setFile(next); setParsed(result); setSheet(nextSheet ?? result.sheets[0]?.name ?? '')
      setMapping(Object.fromEntries(fields.filter((field) => guess[field.value] >= 0).map((field) => [field.value, result.headers[guess[field.value]]])))
    } catch (reason) {
      if (current === reading.current) setError(errorMessage(reason))
    } finally {
      setTask('')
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
    if (!file || !parsed || !details) return
    const column = (field: Field) => parsed.headers.indexOf(mapping[field] ?? '') + 1
    if (fields.some((field) => column(field.value) < 1)) { setError('Выберите колонки: наименование, HC code и производитель'); return }
    setTask('create'); setError('')
    try {
      onCreated(await nctApi.createBatch(file, details.invoice, details.company, {
        sheet, headerRow: 0, name: column('name'), hsCode: column('hsCode'), manufacturer: column('manufacturer'),
        rows: parsed.rows.filter((row) => row.included).map((row) => row.sourceRow),
      }))
    } catch (reason) {
      setError(errorMessage(reason))
      setTask('')
    }
  }

  const dialog = asking && <DetailsDialog initial={details} companies={companies} onCancel={cancelDetails}
    onSave={(next) => { setDetails(next); setAsking(false) }} />

  const xlsx = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

  if (!parsed) return <section className="nct-import">
    <DropZone accept={xlsx} disabled={busy} label="Инвойс поставщика" onFile={pick}
      title={busy ? 'Читаю файл…' : 'Перетащите инвойс поставщика сюда'} hint="или нажмите, чтобы выбрать файл .xlsx"
      steps={['Колонки наименования, HC code и производителя найдутся по заголовкам', 'Поля заявок заполнятся по правилам шаблона НКТ', 'ОКТРУ предложит ИИ, вы подтвердите']} />
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    {dialog}
  </section>

  const included = parsed.rows.filter((row) => row.included)
  const missing = fields.filter((field) => !mapping[field.value])
  const ready = missing.length === 0 && details !== null && included.length > 0

  return <section className="nct-import">
    <div className="card card-pad nct-setup">
      <div className="nct-setup-file">
        <FileButton className="nct-file" accept={xlsx} label="Другой инвойс" busy={task === 'read'} disabled={busy}
          onChange={(event) => { const next = event.target.files?.[0]; event.target.value = ''; if (next) pick(next) }}>
          {file?.name} · другой файл
        </FileButton>
        {parsed.sheets.length > 1 && <label className="nct-inline">Лист
          <select value={sheet} disabled={busy} onChange={(event) => file && void load(file, event.target.value)}>
            {parsed.sheets.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>}
        <button type="button" className="secondary nct-details" disabled={busy} onClick={() => setAsking(true)} title="Изменить название инвойса или компанию">
          {details ? <><b>{details.invoice}</b> · {details.company}</> : 'Указать название инвойса и компанию'}
        </button>
      </div>
      <div className="nct-setup-foot">
        <span>{missing.length > 0
          ? <span className="nct-missing">Не найдена колонка: {missing.map((field) => field.label).join(', ')}. Щёлкните по её заголовку в листе ниже.</span>
          : !details ? <span className="nct-missing">Укажите название инвойса и компанию — без них партию не создать.</span>
          : included.length > 0 ? <>Будет создано <b>{included.length}</b> {plural(included.length, 'заявка', 'заявки', 'заявок')} — по одной на строку. Снимите флажок у строк, которые регистрировать не нужно.</> : 'Отметьте строки для регистрации.'}</span>
        <Button onClick={() => void create()} disabled={!ready || busy} loading={task === 'create'} loadingText="Обрабатываем…">Создать партию · {included.length}</Button>
      </div>
    </div>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
    {dialog}
    <ExcelPreview headers={parsed.headers} rows={parsed.rows} fields={fields}
      fieldForHeader={(header) => fields.find((field) => mapping[field.value] === header)?.value ?? ''}
      onFieldChange={assign}
      onIncludedChange={(sourceRow, value) => setParsed((current) => current && { ...current, rows: current.rows.map((row) => row.sourceRow === sourceRow ? { ...row, included: value } : row) })} />
  </section>
}

// Окно после выбора файла: название инвойса и компания обязательны — «Продолжить» недоступна, пока их нет. Компанию
// сотрудник выбирает сам, даже если она одна.
function DetailsDialog({ initial, companies, onCancel, onSave }: { initial: InvoiceDetails | null; companies: string[]; onCancel: () => void; onSave: (details: InvoiceDetails) => void }) {
  const [invoice, setInvoice] = useState(initial?.invoice ?? '')
  const [company, setCompany] = useState(initial?.company ?? '')
  const ready = invoice.trim() !== '' && company !== ''

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready) onSave({ invoice: invoice.trim(), company })
  }

  return <Modal title="Инвойс" subtitle="Название будет заголовком партии в списке." onClose={onCancel} width={440}
    footer={<>
      <button type="button" className="secondary" onClick={onCancel}>Отмена</button>
      <Button type="submit" form="nct-details-form" disabled={!ready}>Продолжить</Button>
    </>}>
    <form id="nct-details-form" className="nct-details-form" onSubmit={submit}>
      <label className="drawer-field"><span>Название инвойса</span>
        <input value={invoice} maxLength={100} required autoFocus placeholder="например, 357-72 Канцелярский нож" onChange={(event) => setInvoice(event.target.value)} />
      </label>
      <label className="drawer-field"><span>Компания <em>от её имени заявки подаются в НКТ</em></span>
        <select value={company} required onChange={(event) => setCompany(event.target.value)}>
          <option value="" disabled>Выберите</option>
          {companies.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      {companies.length === 0 && <p className="nct-missing">Нет компаний с ключом НКТ — на сервере нужна переменная NCT_API_KEY_&lt;компания&gt;.</p>}
    </form>
  </Modal>
}
