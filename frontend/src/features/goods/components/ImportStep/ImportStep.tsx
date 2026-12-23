import { ChangeEvent, ReactNode, useRef, useState } from 'react'
import { FileButton } from '@/shared/components/Button/Button'
import { DropZone } from '@/shared/components/DropZone/DropZone'
import { Popover } from '@/shared/components/Popover/Popover'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { ArrowRightIcon, ChevronDownIcon, PlusIcon } from '@/shared/components/icons'
import { GoodsParseRow, SheetInfo } from '@/shared/types/goods'
import { GoodsMapping } from '../../types'
import '@/shared/styles/list-page.css'
import '../../goods.css'
import '../ReviewStep/ReviewStep.css'
import './ImportStep.css'
import { ExcelPreview } from './ExcelPreview'

type MappingOption = { value: keyof GoodsMapping; label: string }

type Props = {
  // Название сметы и этапы — строка заголовка, как на этапах проверки и результата.
  header: ReactNode
  loading: boolean
  sheets: SheetInfo[]
  sheet: string
  headers: string[]
  rawRows: GoodsParseRow[]
  mapping: GoodsMapping
  fileName: string
  selectedFileAvailable: boolean
  mappingFieldOptions: MappingOption[]
  upload: (file: File) => void
  addEmptyRow: () => void
  setSheet: (value: string) => void
  reparseSelectedSheet: () => void
  mappedFieldForHeader: (header: string, mapping: GoodsMapping) => keyof GoodsMapping | ''
  setMappingForHeader: (header: string, value: keyof GoodsMapping | '') => void
  setRawRowIncluded: (sourceRow: number, included: boolean) => void
  applyMapping: () => void
}

// Подписи полей — короткие, те же, что в заголовках таблицы на этапе проверки.
const shortLabel: Record<keyof GoodsMapping, string> = { name: 'Наименование', brand: 'Марка', model: 'Модель (артикул)', data1: 'Данные 1', data2: 'Данные 2', data3: 'Данные 3', data4: 'Данные 4', data5: 'Данные 5', code: 'Код ТН ВЭД', pairs: 'Количество штук', places: 'Места', pairsPerPlace: 'В одном месте, шт / пар', grossKg: 'Брутто, кг', netKg: 'Нетто, кг', pricePerPair: 'Цена за шт / пару, USD', costInput: 'Общая стоимость, USD' }

// Этап 1 «Файл и колонки» — в одном стиле с этапами проверки и результата (классы rv-*): строка заголовка,
// панель файла (файл, лист, «Применить») и лист «как в Excel» до низа окна. Колонке
// назначают поле щелчком по её заголовку — назначенные видны в заголовках («Наименование ← Колонка 3»).
export function ImportStep({ header, loading, sheets, sheet, headers, rawRows, mapping, fileName, selectedFileAvailable, mappingFieldOptions, upload, addEmptyRow, setSheet, reparseSelectedSheet, mappedFieldForHeader, setMappingForHeader, setRawRowIncluded, applyMapping }: Props) {
  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) upload(file) }
  const titlebar = <div className="estimate-bar rv-titlebar">{header}</div>

  // Файла ещё нет — строка заголовка (название сметы и этапы: видно, что это шаг 1 из 3) и зона загрузки.
  if (headers.length === 0 && sheets.length === 0) return <div className="goods-step-page rv-step im-step">
    {titlebar}
    <DropZone accept=".xlsx,.xls" disabled={loading} label="Excel поставщика" onFile={upload}
      title={loading ? 'Читаем файл…' : 'Перетащите Excel поставщика сюда'}
      hint="или нажмите, чтобы выбрать файл .xlsx или .xls до 100 МБ"
      steps={['Колонки назначите щелчком по заголовку листа', 'Фото из XLSX сохранятся только в этой смете', 'Коды ТН ВЭД проверите, пошлины посчитаются по номенклатуре']} />
    <p className="im-alt">или <button type="button" className="button-link" onClick={addEmptyRow}>заполните строки вручную</button></p>
  </div>

  const includedCount = rawRows.filter((row) => row.included).length
  const fields = mappingFieldOptions.map((option) => ({ value: option.value, label: shortLabel[option.value] }))

  return <div className="goods-step-page rv-step im-step">
    {titlebar}

    {/* Панель файла: слева — откуда читаем, справа — сколько строк и «Применить». */}
    <div className="rv-toolbar im-toolbar card">
      {/* Лист — как в Excel, без строки заголовков: менять можно только лист (если их несколько). */}
      <SourceSettings loading={loading} fileName={fileName} sheets={sheets} sheet={sheet}
        selectedFileAvailable={selectedFileAvailable} setSheet={setSheet} reparse={reparseSelectedSheet} />
      <div className="rv-title-actions">
        <span className="rv-save-state im-count">К импорту <b>{includedCount}</b> из {rawRows.length} строк</span>
        {/* Без колонки «Наименование» строки не применить — подсказка рядом со счётчиком. */}
        {!mapping.name && <span className="rv-save-state unsaved" title="Нажмите на заголовок колонки с названиями товаров и выберите «Наименование»">Выберите колонку «Наименование»</span>}
        <FileButton accept=".xlsx,.xls" onChange={onFileChange} busy={loading}>{loading ? 'Обрабатываем…' : 'Заменить файл'}</FileButton>
        <button type="button" className="secondary with-icon" onClick={addEmptyRow}><PlusIcon />Строка вручную</button>
        <button type="button" className="im-apply" onClick={applyMapping} disabled={loading || includedCount === 0 || !mapping.name}>Применить и перейти к проверке<ArrowRightIcon /></button>
      </div>
    </div>

    <section className="rv-card card" aria-label="Строки файла">
      <ExcelPreview headers={headers} rows={rawRows} fields={fields} fieldForHeader={(column) => mappedFieldForHeader(column, mapping)} onFieldChange={(column, field) => setMappingForHeader(column, field as keyof GoodsMapping | '')} onIncludedChange={setRawRowIncluded} />
    </section>
  </div>
}

type SourceProps = {
  loading: boolean
  fileName: string
  sheets: SheetInfo[]
  sheet: string
  selectedFileAvailable: boolean
  setSheet: (value: string) => void
  reparse: () => void
}

// Откуда читаются строки — как «Параметры расчёта» на этапе проверки: сводка (файл, лист). Лист читается
// как в Excel, без строки заголовков, поэтому менять можно только лист: кнопка «Изменить» — когда листов
// несколько и файл есть во вкладке (смена листа перечитывает файл; после перезагрузки страницы его нет).
export function SourceSettings({ loading, fileName, sheets, sheet, selectedFileAvailable, setSheet, reparse }: SourceProps) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const editable = selectedFileAvailable && sheets.length > 1

  return <div className="rv-params im-source" ref={box}>
    <div className="rv-params-summary">
      <span className={`rv-params-item im-file${fileName ? '' : ' empty'}`} title={fileName || undefined}><span>Файл</span><b>{fileName || 'не выбран'}</b></span>
      <span className={`rv-params-item${sheet ? '' : ' empty'}`}><span>Лист</span><b>{sheet || 'первый'}</b></span>
      {editable && <button type="button" className={open ? 'button-link rv-params-edit open' : 'button-link rv-params-edit'} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog">Изменить
        <ChevronDownIcon size={14} />
      </button>}
    </div>

    {editable && <Popover anchor={box} open={open} onClose={() => setOpen(false)} width={380} role="dialog" label="Лист файла" className="rv-params-form im-source-form">
      <div className="rv-param im-sheets">
        <span>Лист</span>
        <Segmented role="radiogroup" label="Лист файла" value={sheet || sheets[0].name} onChange={setSheet}
          options={sheets.map((value) => ({ value: value.name, label: value.name, title: `${value.rows} строк` }))} />
      </div>
      <div className="im-source-actions">
        <span>Лист применится после перечитывания</span>
        <button type="button" className="sm" onClick={() => { setOpen(false); reparse() }} disabled={loading}
          title="Прочитать файл заново с выбранным листом">Перечитать</button>
      </div>
    </Popover>}
  </div>
}
