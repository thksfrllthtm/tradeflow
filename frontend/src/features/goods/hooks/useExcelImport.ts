import { Dispatch, SetStateAction, useRef, useState } from 'react'
import { GoodsCalculationResult, GoodsItemInput, GoodsParseRow, GoodsSourceSnapshot, SheetInfo } from '@/shared/types/goods'
import { goodsEstimatesApi } from '../goodsEstimatesApi'
import { GoodsMapping } from '../types'
import { columnMappingActions } from '../lib/columnMappingActions'
import { FILE_KEY, setDraftItem, storageKey } from '../lib/draftStorage'
import { imageDataUrl } from '../lib/excelColumns'
import { buildGloveItems, emptyMapping, matchImportedTnvedCodes, RowImage } from '../lib/importMapping'
import { rowsReady } from '../lib/importedRows'
import { requestErrorMessage } from '../lib/requestErrorMessage'
import { photosOf } from '@/shared/lib/itemPhotos'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'

type Options = {
  estimateId: number
  items: GoodsItemInput[]
  packageWeightKg: string
  setItems: Dispatch<SetStateAction<GoodsItemInput[]>>
  setResult: Dispatch<SetStateAction<GoodsCalculationResult | null>>
  setStep: (step: 1 | 2 | 3) => void
  setLoading: (loading: boolean) => void
  setError: (message: string) => void
  setStorageNotice: (notice: string) => void
  setSourceSnapshot: Dispatch<SetStateAction<GoodsSourceSnapshot | null>>
  setSelectedForDirectory: Dispatch<SetStateAction<string[]>>
}

// Лист показывается как в Excel: без строки заголовков, колонки A, B, …, строки с первой.
const headerRow = 0
const dataStartRow = 1

// Этап 1: загрузка Excel, выбор листа, отметка строк, сопоставление колонок и сборка строк сметы.
export function useExcelImport({ estimateId, items, packageWeightKg, setItems, setResult, setStep, setLoading, setError, setStorageNotice, setSourceSnapshot, setSelectedForDirectory }: Options) {
  const fileStorageKey = storageKey(FILE_KEY, estimateId)
  const [sheets, setSheets] = useState<SheetInfo[]>([])
  const [sheet, setSheet] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [rawRows, setRawRows] = useState<GoodsParseRow[]>([])
  const [parsedImages, setParsedImages] = useState<RowImage[]>([])
  const [mapping, setMapping] = useState<GoodsMapping>(emptyMapping)
  const [fileSignature, setFileSignature] = useState(() => localStorage.getItem(fileStorageKey) ?? '')
  const selectedFileRef = useRef<File | null>(null)
  const confirm = useConfirm()
  const { setMappingForHeader, setRawRowIncluded } = columnMappingActions(setMapping, setRawRows)

  async function parseFile(file: File, replaceExisting: boolean, requestedSheet = '') {
    const signature = `${file.name}:${file.size}:${file.lastModified}`
    setLoading(true); setError(''); setResult(null); setStep(1)
    try {
      const parsed = await goodsEstimatesApi.parseXlsx(file, { sheet: requestedSheet || undefined, headerRow, dataStartRow })
      setSheets(parsed.sheets)
      const selectedSheet = sheet || parsed.sheets[0]?.name || ''
      setSheet(selectedSheet)
      let newItems: GoodsItemInput[]
      setHeaders(parsed.headers ?? [])
      setRawRows(parsed.rows)
      const images = parsed.images.map((image) => ({ sourceRow: image.sourceRow, url: imageDataUrl(image) }))
      setParsedImages(images)
      const nextMapping = emptyMapping()
      setMapping(nextMapping)
      newItems = buildGloveItems(parsed.rows, images, nextMapping, packageWeightKg, items.length)
      setSourceSnapshot({ filename: file.name, signature, sheet: selectedSheet, headerRow, dataStartRow, headers: parsed.headers ?? [], rows: parsed.rows, mapping: nextMapping })
      // Готовые строки остаются до «Применить»: у строк нового файла ещё нет колонок.
      setItems((current) => replaceExisting || !rowsReady(current) ? newItems : current)
      setFileSignature(signature)
      // Подпись нужна только для вопроса о повторной загрузке того же файла: без неё разбор не ломаем.
      try { setDraftItem(fileStorageKey, signature, estimateId) } catch { /* не запомнится — не страшно */ }
      if (parsed.warnings?.length) setStorageNotice(parsed.warnings.join(' '))
      else setStorageNotice('Файл обработан. Проверьте исключённые строки и сопоставление колонок.')
      if (newItems.length === 0) setError('В выбранном диапазоне нет заполненных строк товаров')
    } catch (reason) {
      setError(requestErrorMessage(reason))
    } finally {
      setLoading(false)
    }
  }

  async function upload(picked: File) {
    // Копия в памяти: при смене листа файл отправляется снова, а файл на диске к этому времени
    // могут открыть в Excel или изменить — тогда браузер обрывает отправку («Failed to fetch»).
    let file: File
    try {
      file = new File([await picked.arrayBuffer()], picked.name, { type: picked.type, lastModified: picked.lastModified })
    } catch {
      setError('Не удалось прочитать файл. Закройте его в Excel и выберите снова.')
      return
    }
    const signature = `${file.name}:${file.size}:${file.lastModified}`
    let replaceExisting = false
    if (rowsReady(items) && fileSignature === signature) {
      if (!(await confirm({ title: 'Этот файл уже загружен в эту смету. Заменить текущие строки?', action: 'Заменить', danger: true }))) return
      replaceExisting = true
    }
    selectedFileRef.current = file
    await parseFile(file, replaceExisting)
  }

  async function reparseSelectedSheet() {
    const file = selectedFileRef.current
    if (!file) {
      setError('Сначала загрузите XLSX-файл')
      return
    }
    if (items.length > 0 && !(await confirm({ title: 'Перечитать выбранный лист и заменить текущие строки? Ручные исправления строк будут заменены.', action: 'Перечитать', danger: true }))) return
    await parseFile(file, true, sheet)
  }

  async function applyMapping() {
    if (rawRows.length === 0) return
    const ready = rowsReady(items)
    // После перезагрузки страницы фото файла есть только у строк-заготовок. У готовых строк они могут быть от другого файла.
    const images = parsedImages.length > 0 || ready ? parsedImages : items.flatMap((item) => photosOf(item).map((url) => ({ sourceRow: item.sourceRow ?? 0, url })))
    const importedItems = buildGloveItems(rawRows, images, mapping, packageWeightKg, 0)
    if (!rowsReady(importedItems)) {
      setError('В выбранных колонках пусто — выберите другие')
      return
    }
    if (ready && !(await confirm({ title: 'Пересобрать строки по выбранным колонкам? Ручные исправления текущих строк будут заменены.', action: 'Пересобрать', danger: true }))) return
    setLoading(true)
    setError('')
    try {
      const matched = await matchImportedTnvedCodes(importedItems)
      setItems(matched.items)
      setSourceSnapshot((current) => current ? { ...current, sheet, headerRow, dataStartRow, headers, rows: rawRows, mapping } : current)
      setSelectedForDirectory([])
      setResult(null)
      if (!matched.nomenclatureLoaded) {
        setStorageNotice('Коды ТН ВЭД из файла не проверены: номенклатура ТН ВЭД ЕАЭС не загружена — ставки для расчёта брать неоткуда.')
      } else if (matched.matched > 0 || matched.missing > 0) {
        setStorageNotice(`Коды ТН ВЭД сверены с номенклатурой: найдено ${matched.matched}${matched.missing > 0 ? `, нет в номенклатуре ${matched.missing}` : ''}. Ставки — пошлина ЕТТ и НДС из номенклатуры.`)
      }
      setStep(2)
    } catch (reason) {
      setError(requestErrorMessage(reason))
    } finally {
      setLoading(false)
    }
  }

  // Исходная таблица Excel из сметы на сервере.
  function restore(source: GoodsSourceSnapshot & { mapping: GoodsMapping }) {
    setSheet(source.sheet || '')
    setHeaders(source.headers ?? [])
    setRawRows(source.rows ?? [])
    setMapping(source.mapping)
  }

  return {
    sheets, sheet, setSheet, headers, rawRows, mapping,
    selectedFile: selectedFileRef.current,
    upload, reparseSelectedSheet, applyMapping, setMappingForHeader, setRawRowIncluded, restore,
  }
}
