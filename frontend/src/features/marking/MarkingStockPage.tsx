import { Fragment, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { ArrowLeftIcon } from '@/shared/components/icons'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { SHORT_TITLES } from './MarkingPage'
import { ShipmentsList } from './MarkingShipmentsPage'
import { MarkingFile, markingApi } from './markingApi'
import { StockFile, StockSelection, pickAllStock, selectedShipment, stockFiles, stockKey, stockMatches, toggleStock, validCount, wholeStock } from './markingStock'
import { Cargo, Shipment, ShipmentInput, StockRow, shipmentsApi } from './shipmentsApi'
import '@/shared/styles/list-page.css'
import './MarkingListPage.css'
import './MarkingPage.css'
import './MarkingStock.css'

type Picked = { items: ShipmentInput[]; total: number; ok: boolean }

// Что отмечают на странице: слова подсказки у кнопки («Выбрано: 2 файла») и окна подтверждения («из 2 файлов»).
const UNITS = {
  files: { idle: 'Отметьте файлы для отправки', chosen: ['файл', 'файла', 'файлов'], from: ['файла', 'файлов', 'файлов'] },
  rows: { idle: 'Отметьте строки для отправки', chosen: ['строка', 'строки', 'строк'], from: ['строки', 'строк', 'строк'] },
} as const
const counted = (count: number, [one, few, many]: readonly [string, string, string]) => `${formatRuNumber(count)} ${plural(count, one, few, many)}`

// Отправка кодов карго — общая для списка файлов и файла склада: выбор карго, «Отправить выбранное», подтверждение,
// отправка и перечитать склад (reload). Успех и «на складе меньше кодов» (409) сбрасывают выбор (reset) — остатки
// изменились; ошибка проверки (400) оставляет выбор как был. Ошибки отправки и списка карго — тостом.
function useStockSend(unit: keyof typeof UNITS, reload: () => Promise<unknown>, reset: () => void) {
  const [cargos, setCargos] = useState<Cargo[]>([])
  const [cargoId, setCargoId] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const ask = useConfirm()

  useEffect(() => { shipmentsApi.cargos().then(setCargos, (reason) => setError(errorMessage(reason))) }, [])

  // from — откуда коды, для окна подтверждения: «2 файлов», «1 строки».
  async function send(picked: Picked, from: string) {
    const cargo = cargos.find((item) => item.id === cargoId)
    if (!cargo || !picked.ok) return
    const codes = `${formatRuNumber(picked.total)} ${plural(picked.total, 'код', 'кода', 'кодов')}`
    if (!(await ask({ title: `Отправить ${codes} из ${from} карго ${cargo.name}?`, action: 'Отправить' }))) return
    setSending(true); setError('')
    try {
      await shipmentsApi.send(cargo.id, picked.items)
      reset()
    } catch (reason) {
      setError(errorMessage(reason))
      if ((reason as Error & { status?: number }).status === 409) reset()
    }
    await reload()
    setSending(false)
  }

  // count — сколько файлов или строк отмечено (выбор переживает поиск — часть может быть скрыта). Подсказка объясняет,
  // почему кнопка неактивна: ничего не отмечено или неверное количество у строки.
  const controls = (picked: Picked, count: number) => {
    const words = UNITS[unit]
    const from = counted(count, words.from)
    const state = picked.items.length === 0 ? '' : picked.ok ? 'chosen' : 'error'
    return <div className="mks-send">
      {/* Один и тот же узел меняет текст — диктор озвучивает смену выбора. */}
      <p className={['mks-picked', state].filter(Boolean).join(' ')} role="status">
        {state === '' ? words.idle : state === 'error' ? 'Проверьте количество'
          : <>Выбрано: <b>{formatRuNumber(count)}</b> {plural(count, words.chosen[0], words.chosen[1], words.chosen[2])}, <b>{formatRuNumber(picked.total)}</b> {plural(picked.total, 'код', 'кода', 'кодов')}</>}
      </p>
      <select className="mks-cargo" aria-label="Карго" value={cargoId || ''} onChange={(event) => setCargoId(Number(event.target.value))}>
        <option value="">Выберите карго</option>
        {cargos.map((cargo) => <option key={cargo.id} value={cargo.id}>{cargo.name}</option>)}
      </select>
      <Button loading={sending} disabled={!cargoId || !picked.ok} onClick={() => void send(picked, from)}>Отправить выбранное</Button>
    </div>
  }
  const toast = error && <Toast onClose={() => setError('')}>{error}</Toast>
  return { sending, controls, toast }
}

// Где коды файла, по пути кода: на складе → ждут приёмки → у карго. Отрезок — по числу кодов, пустые не выводятся;
// цвет слов подписи — легенда полосы, поэтому полоса для диктора скрыта.
function StockCodes({ file }: { file: StockFile }) {
  const parts = [
    { className: '', count: file.stock, text: 'на складе' },
    { className: 'mks-sent', count: file.sent, text: 'ждут приёмки' },
    { className: 'mks-accepted', count: file.accepted, text: 'у карго' },
  ].filter((part) => part.count > 0)
  return <div className="mkl-progress mks-codes">
    <div className="mkl-segs" aria-hidden="true">
      {parts.map((part) => <span key={part.text} className={['progress mkl-seg', part.className].filter(Boolean).join(' ')} style={{ flexGrow: part.count }} />)}
    </div>
    <p className="mkl-stage-now">
      {parts.map((part, index) => <Fragment key={part.text}>
        {index > 0 && ' · '}
        <span className={part.className || undefined}><b className="mkl-stage-count">{formatRuNumber(part.count)}</b> {part.text}</span>
      </Fragment>)}
    </p>
  </div>
}

// Галочка «выбрать все» в шапке: часть выбрана — промежуточное состояние.
const partly = (on: boolean) => (element: HTMLInputElement | null) => { if (element) element.indeterminate = on }

// Склад клиента: файлы (заказы), коды строк которых сотрудник открыл клиенту, — как список заказов маркировок.
// Отмеченные файлы уходят карго целиком; щелчок по файлу открывает его строки. Ниже — передачи и что с ними решил карго.
export function MarkingStockPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [rows, setRows] = useState<StockRow[]>([])
  const [shipments, setShipments] = useState<Shipment[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришли склад или передачи — сообщение под шапкой.
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  // Отмеченные файлы (fileId).
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())

  const load = () => Promise.all([shipmentsApi.stock(), shipmentsApi.shipments()])
    .then(([stock, list]) => { setRows(stock); setShipments(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))
  const { sending, controls, toast } = useStockSend('files', load, () => setPicked(new Set()))

  useEffect(() => { void load().finally(() => setLoading(false)) }, [])

  const files = stockFiles(rows)
  const needle = query.trim().toLowerCase()
  const visible = files.filter((file) => file.fileName.toLowerCase().includes(needle))
  // Файл без кодов на складе не отметить.
  const free = visible.filter((file) => file.stock > 0)
  const allPicked = free.length > 0 && free.every((file) => picked.has(file.fileId))
  const whole = wholeStock(rows.filter((row) => picked.has(row.fileId)))
  const fileCount = new Set(whole.items.map((item) => item.fileId)).size
  const empty = !loading && !loadError && rows.length === 0
  const pick = (ids: number[], on: boolean) => setPicked((current) => {
    const next = new Set(current)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    return next
  })

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="markingStock" onLogout={onLogout} />
    <section className="directory-page mks-page">
      <PageHead title="Склад" subtitle={empty ? undefined : 'Полученные коды маркировки — отправляйте карго целыми файлами или откройте файл и выберите строки'} />
      {loadError && <Alert>{loadError}</Alert>}
      {empty ? <p className="loading-text">На складе пока пусто. Коды появятся здесь, когда по вашему заказу будут получены маркировки.</p>
        : <section className="card mkl-card" aria-label="Файлы склада">
          <div className="mkl-card-head">
            <SearchField className="mkl-search" value={query} onChange={setQuery} label="Поиск по складу" placeholder="Имя файла" />
            {controls({ ...whole, ok: whole.total > 0 }, fileCount)}
          </div>
          <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
            <table className="sheet dir-table tall mkl-table mks-files">
              <thead><tr>
                <th className="mks-check-col"><input type="checkbox" aria-label="Выбрать все показанные файлы" checked={allPicked} disabled={free.length === 0 || sending}
                  ref={partly(!allPicked && free.some((file) => picked.has(file.fileId)))} onChange={() => pick(free.map((file) => file.fileId), !allPicked)} /></th>
                <th className="mkl-num-col">№</th>
                <th className="mkl-file-col">Файл</th>
                <th className="mkl-stages-col">Коды</th>
              </tr></thead>
              <tbody>
                {visible.length === 0 ? <EmptyRow colSpan={4}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                  : visible.map((file, index) => {
                    const sub = [`${formatRuNumber(file.rows.length)} ${plural(file.rows.length, 'строка', 'строки', 'строк')}`,
                      file.fileCreatedAt && new Date(file.fileCreatedAt).toLocaleDateString('ru-RU')].filter(Boolean).join(' · ')
                    return <tr key={file.fileId} className={picked.has(file.fileId) ? 'mks-on' : undefined} onClick={() => navigate(paths.markingStockFile(file.fileId))}>
                      {/* Щелчок по галочке и рядом с ней не открывает файл. */}
                      <td className="mks-check-col" onClick={(event) => event.stopPropagation()}>
                        <input type="checkbox" checked={picked.has(file.fileId)} disabled={file.stock === 0 || sending} aria-label={`Выбрать «${file.fileName}»`}
                          onChange={(event) => pick([file.fileId], event.target.checked)} />
                      </td>
                      <td className="mkl-num-col">{index + 1}</td>
                      <td className="mkl-file-col">
                        <Link className="mkl-name" href={paths.markingStockFile(file.fileId)} onClick={(event) => event.stopPropagation()}>{file.fileName}</Link>
                        <span className="mkl-sub">{sub}</span>
                      </td>
                      <td className="mkl-stages-col"><StockCodes file={file} /></td>
                    </tr>
                  })}
              </tbody>
            </table>
          </div>
        </section>}
      <h2 className="mks-title">Передачи</h2>
      {!loading && shipments.length === 0 ? <p className="loading-text">Передач пока нет. Здесь будет видно, что вы отправили и что карго принял или отклонил.</p>
        : <ShipmentsList shipments={shipments} loading={loading} counterpart="cargo" />}
    </section>
    {toast}
  </main>
}

// Файл склада: строки заказа с кодами — таблицей, как у заказа (столбцы заказа, «Артикул» закреплён), только для чтения;
// вместо «Статуса» и «Маркировки» — счётчики кодов и сколько отправить. Отмеченные строки с количеством уходят карго.
export function MarkingStockFilePage({ user, fileId, onLogout }: { user: User; fileId: number; onLogout: () => void }) {
  const [file, setFile] = useState<MarkingFile | null>(null)
  const [rows, setRows] = useState<StockRow[]>([])
  const [loading, setLoading] = useState(true)
  // Файла нет (404) — сообщение со ссылкой на склад; другие ошибки загрузки — под шапкой.
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<StockSelection>({})

  const keep = (stock: StockRow[]) => setRows(stock.filter((row) => row.fileId === fileId))
  const reload = () => shipmentsApi.stock().then((stock) => { keep(stock); setLoadError('') }).catch((reason) => setLoadError(errorMessage(reason)))
  const { sending, controls, toast } = useStockSend('rows', reload, () => setSelection({}))

  useEffect(() => {
    Promise.all([markingApi.file(fileId), shipmentsApi.stock()])
      .then(([order, stock]) => { setFile(order); keep(stock) })
      .catch((reason: Error & { status?: number }) => { if (reason.status === 404) setMissing(true); else setLoadError(errorMessage(reason)) })
      .finally(() => setLoading(false))
  }, [fileId])

  // Строки заказа, у которых есть коды, — в порядке таблицы заказа; index — номер строки в заказе.
  const byRow = new Map(rows.map((row) => [row.sourceRow, row]))
  const lines = (file?.rows ?? []).flatMap((row, index) => {
    const item = byRow.get(row.sourceRow)
    return item ? [{ row, index, item }] : []
  })
  const shown = lines.filter((line) => stockMatches(line.item, query))
  const free = shown.map((line) => line.item).filter((item) => item.stock > 0)
  const allPicked = free.length > 0 && free.every((item) => stockKey(item) in selection)
  const picked = selectedShipment(rows, selection)
  const fields = file?.fields ?? []
  const nothing = missing ? 'Файл не найден: его удалили или ссылка неверная.' : file && lines.length === 0 ? 'В этом файле нет маркировок на складе.' : ''

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="markingStock" onLogout={onLogout} />
    <section className="directory-page mk-page">
      <header className="mk-head">
        <div className="mk-head-file">
          <Link href={paths.markingStock} className="icon-button sm" aria-label="Склад" data-tip="Склад"><ArrowLeftIcon size={16} /></Link>
          <h1 data-tip={file?.fileName}>{file?.fileName ?? 'Склад'}</h1>
        </div>
      </header>
      {loadError && <Alert>{loadError}</Alert>}
      {loading ? <p className="loading-text">Загружаем…</p>
        : nothing ? <p className="loading-text">{nothing} <Link href={paths.markingStock}>Вернуться на склад</Link></p>
        : file && <>
          <div className="dir-toolbar mks-toolbar">
            <SearchField className="mks-search" value={query} onChange={setQuery} label="Поиск по файлу" placeholder="Наименование или артикул" />
            {controls(picked, picked.items.length)}
          </div>
          <div className="dir-table-wrap mk-table-wrap">
            <table aria-label="Строки файла" className={['sheet mk-table mk-pick mks-file-table', fields.some((field) => field.key === 'article') && 'mk-pin-article'].filter(Boolean).join(' ')}>
              <thead><tr>
                <th title="Номер строки"><input type="checkbox" className="mk-pick-box" aria-label="Выбрать все показанные строки" checked={allPicked} disabled={free.length === 0 || sending}
                  ref={partly(!allPicked && free.some((item) => stockKey(item) in selection))} onChange={() => setSelection((current) => pickAllStock(current, free, !allPicked))} />№</th>
                <th className="mks-num">На складе</th>
                <th className="mks-num">Отправлено</th>
                <th className="mks-num">У карго</th>
                <th>Отправить</th>
                {fields.map((field) => {
                  const short = SHORT_TITLES[field.key]
                  return <th key={field.key} className={field.key === 'article' ? 'mk-article' : undefined}>
                    <span className="mk-th" title={short ? field.title : undefined}>{short ?? field.title}</span>
                  </th>
                })}
              </tr></thead>
              <tbody>
                {shown.length === 0 ? <EmptyRow colSpan={5 + fields.length} />
                  : shown.map(({ row, index, item }) => {
                    const key = stockKey(item)
                    const checked = key in selection
                    // Подпись для диктора: наименование, без него артикул, без обоих — номер строки.
                    const label = item.name || item.article || `строка ${item.sourceRow}`
                    return <tr key={row.sourceRow} className={checked ? 'mk-picked' : undefined}>
                      <td className="mk-row-no" title={`Строка ${row.sourceRow} в файле`}>
                        <input type="checkbox" className="mk-pick-box" checked={checked} disabled={item.stock === 0 || sending} aria-label={`Выбрать «${label}»`}
                          onChange={() => setSelection((current) => toggleStock(current, item))} />{index + 1}
                      </td>
                      <td className="mks-num">{formatRuNumber(item.stock)}</td>
                      <td className="mks-num">{formatRuNumber(item.sent)}</td>
                      <td className="mks-num">{formatRuNumber(item.accepted)}</td>
                      <td>
                        <input type="number" className="sm mks-count" inputMode="numeric" min={1} max={item.stock} step={1}
                          value={selection[key] ?? ''} disabled={!checked || sending} aria-label={`Сколько кодов «${label}» отправить`}
                          aria-invalid={checked && !validCount(selection[key], item.stock) || undefined}
                          onChange={(event) => setSelection((current) => ({ ...current, [key]: event.target.value }))} />
                      </td>
                      {fields.map((field) => <td key={field.key} className={field.key === 'article' ? 'mk-article' : undefined}>{row.cells[field.key]?.value}</td>)}
                    </tr>
                  })}
              </tbody>
            </table>
          </div>
        </>}
    </section>
    {toast}
  </main>
}
