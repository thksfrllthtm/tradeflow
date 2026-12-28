import { ReactNode, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { BanIcon, CheckIcon, CloseIcon, RestoreIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { MissingRow } from './importerShipmentsApi'
import { RowBoxes, ShipmentItem } from './shipmentsApi'
import { stockKey } from './stock/stockModel'

type Props = {
  title: string
  // Передача и её ждущие строки, которые принимают; load — коробки ждущих строк передачи (boxes у API логиста, импортёра и клиента).
  // Передачу перечитали (rows — другой массив) — коробки загружаются заново; тот же состав — тот же массив. Другая
  // передача (shipmentId) — отметки и причина с начала.
  shipmentId: number
  rows: ShipmentItem[]
  load: (id: number) => Promise<RowBoxes[]>
  // Вся приёмка в этом окне (логист): принять можно и всё, а не приехало ничего — отклонить; иначе — только «Приехало не всё».
  whole?: boolean
  // Над текстом окна: переключатель накладных.
  head?: ReactNode
  // Запрос приёмки идёт — закрыть и отправить ещё раз нельзя; error — чем он кончился: отметки и причина остаются.
  busy: boolean
  error: string
  onClose: () => void
  // missing — строки, где приехало не всё; у строки, не приехавшей целиком, boxes пуст.
  onAccept: (missing: MissingRow[], note: string) => void
}

const NOTE = 'Не приехала'

// Окно «Приехало не всё» импортёра и клиента (вся передача) и «Принять накладную» логиста (whole): таблица коробок, строка —
// коробка; все отмечены, человек снимает неприехавшие и пишет причину. У строки не известны коды коробок — одна отметка
// «Вся строка». Поиск и «Не приехали» только прячут строки: отметки спрятанных остаются, отметка в шапке меняет показанные.
// После перечитывания причина и отметки у оставшихся коробок сохраняются, поиск и «Не приехали» сбрасываются (новые коробки
// не должны оказаться спрятанными), а принять нельзя, пока не загружены коробки новых rows.
const groupsOf = (rows: ShipmentItem[], boxes: ReadonlyMap<string, RowBoxes['boxes']>) => rows.map((row) => {
  const key = stockKey(row), known = boxes.get(key) ?? []
  return { row, known: known.length > 0, boxes: (known.length > 0 ? known : [{ code: '', count: row.count }]).map((box) => ({ ...box, id: `${key}|${box.code}` })) }
})

export function MissingBoxesDialog({ title, shipmentId, rows, load, whole, head, busy, error, onClose, onAccept }: Props) {
  // Коробки по строкам и rows, для которых они загружены.
  const [loaded, setLoaded] = useState<{ rows: ShipmentItem[]; groups: ReturnType<typeof groupsOf> } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Снятые отметки: «строка|код коробки».
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [note, setNote] = useState(NOTE)
  const [query, setQuery] = useState('')
  // «Не приехали»: коробки, снятые на момент включения (null — показаны все). Вернули отметку — строка остаётся на месте
  // до переключения: иначе под курсор встала бы соседняя, и второй щелчок двойного вернул бы и её.
  const [listed, setListed] = useState<ReadonlySet<string> | null>(null)
  // Не key у окна: оно открылось бы заново, и фокус ушёл бы с переключателя накладных.
  const [shownId, setShownId] = useState(shipmentId)
  if (shownId !== shipmentId) {
    setShownId(shipmentId); setLoaded(null); setGone(new Set()); setNote(NOTE); setQuery(''); setListed(null)
  }
  useEffect(() => {
    let current = true
    setLoadError('')
    load(shipmentId).then((list) => {
      if (!current) return
      const groups = groupsOf(rows, new Map(list.map((row) => [stockKey(row), row.boxes ?? []])))
      const ids = new Set(groups.flatMap((group) => group.boxes.map((box) => box.id)))
      setLoaded({ rows, groups })
      setGone((prev) => new Set([...prev].filter((id) => ids.has(id))))
      setQuery(''); setListed(null)
    }, (reason) => { if (current) setLoadError(errorMessage(reason)) })
    return () => { current = false }
  }, [load, shipmentId, rows, attempt])

  const groups = loaded?.groups ?? [], fresh = loaded?.rows === rows
  const total = groups.reduce((sum, group) => sum + group.boxes.length, 0), arrived = total - gone.size
  const noted = note.trim() !== ''
  const ready = fresh && (whole ? gone.size === 0 || noted : gone.size > 0 && arrived > 0 && noted)
  const reject = whole && loaded !== null && arrived === 0
  const close = () => { if (!busy) onClose() }
  // Строки таблицы: поиск — по коду коробки, артикулу и названию товара.
  const needle = query.trim().toLowerCase()
  const shown = groups.flatMap(({ row, boxes: list }) => list.map((box) => ({ ...box, row })))
    .filter((box) => (!listed || listed.has(box.id)) && (!needle || [box.code, box.row.article, box.row.name].some((text) => text.toLowerCase().includes(needle))))
  const shownIds = shown.map((box) => box.id), shownHere = shownIds.filter((id) => !gone.has(id)).length
  const locked = busy || !fresh

  // Снять или вернуть отметки коробок.
  function mark(ids: string[], here: boolean) {
    const next = new Set(gone)
    for (const id of ids) if (here) next.delete(id); else next.add(id)
    setGone(next)
  }
  function accept() {
    onAccept(groups.flatMap(({ row, known, boxes: all }) => {
      const missing = all.filter((box) => gone.has(box.id))
      return missing.length === 0 ? [] : [{ fileId: row.fileId, sourceRow: row.sourceRow, boxes: known && missing.length < all.length ? missing.map((box) => box.code) : [] }]
    }), note.trim())
  }

  return <Modal title={title} width={800} className="mk-missing-modal" onClose={close}
    footer={<>
      <Button variant="secondary" icon={<CloseIcon />} disabled={busy} onClick={close}>Отмена</Button>
      <Button variant={reject ? 'danger-solid' : 'primary'} icon={loaded && reject ? <BanIcon /> : <CheckIcon />} disabled={!ready} loading={busy} onClick={accept}>{!loaded ? 'Принять' : reject ? 'Отклонить накладную'
        : whole && !groups.every((group) => group.known) && gone.size === 0 ? 'Принять' : whole && gone.size === 0 ? `Принять ${formatRuNumber(total)} ${plural(total, 'коробку', 'коробки', 'коробок')}` : `Принять ${arrived} из ${total}`}</Button>
    </>}>
    {head && <div className="mk-missing-head">{head}</div>}
    {loadError ? <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={() => setAttempt(attempt + 1)}>Повторить</Button>}>{loadError}</Alert>
      : !loaded ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : <>
        <p className="mk-marks-note">Снимите отметку с коробок, которые не приехали</p>
        <div className="mk-missing-tools">
          {/* Esc в поиске с текстом стирает текст, а не закрывает окно со всеми отметками; в пустом — закрывает, как везде. */}
          <SearchField value={query} onChange={setQuery} label="Поиск коробки" placeholder="Артикул или код коробки"
            onKeyDown={(event) => { if (event.key === 'Escape') { if (query) setQuery(''); else close() } }} />
          <Segmented role="radiogroup" label="Какие коробки показать" value={listed ? 'gone' : 'all'} onChange={(value) => setListed(value === 'gone' ? gone : null)}
            options={[{ value: 'all', label: 'Все', count: total }, { value: 'gone', label: 'Не приехали', count: gone.size }]} />
        </div>
        {/* ponytail: строки рисуются все — на тысячи коробок в одной накладной понадобится окно строк, как в таблице заказа. */}
        <div className="dir-table-wrap mk-missing-wrap">
          <table className="sheet mk-missing-table" aria-label="Коробки">
            <thead><tr>
              <th scope="col"><input type="checkbox" aria-label="Все коробки в таблице" checked={shown.length > 0 && shownHere === shown.length} disabled={locked || shown.length === 0}
                ref={(input) => { if (input) input.indeterminate = shownHere > 0 && shownHere < shown.length }} onChange={() => mark(shownIds, shownHere < shown.length)} /></th>
              {['Код коробки', 'Артикул', 'Товар', 'Размеры', 'Кодов'].map((head) => <th key={head} scope="col">{head}</th>)}
            </tr></thead>
            <tbody>{shown.length === 0 ? <EmptyRow colSpan={6} compact /> : shown.map((box, at) => {
              const { row } = box, here = !gone.has(box.id)
              // Щелчок по строке — та же отметка (по самой отметке её ставит onChange); выделили мышью код, чтобы скопировать, — не щелчок.
              return <tr key={box.id} className={[at > 0 && shown[at - 1].row !== row && 'first', !here && 'gone'].filter(Boolean).join(' ') || undefined}
                onClick={(event) => { if (!locked && !(event.target instanceof HTMLInputElement) && !window.getSelection()?.toString()) mark([box.id], !here) }}>
                <td><input type="checkbox" aria-label={box.code || `Вся строка: ${[row.name, row.article, row.sizes].filter(Boolean).join(' · ')}`} checked={here} disabled={locked} onChange={() => mark([box.id], !here)} /></td>
                <td>{box.code || 'Вся строка'}</td>
                <td>{row.article}</td>
                <td>{row.name}</td>
                <td>{row.sizes}</td>
                <td>{formatRuNumber(box.count)}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        {!whole && arrived === 0 && <p className="mk-marks-note" role="status">Не приехало ничего — закройте окно и нажмите «Отклонить»</p>}
        {(!whole || gone.size > 0) && <label className="mk-missing-reason">Причина
          <input value={note} maxLength={500} required disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>}
      </>}
    {error && <Alert>{error}</Alert>}
  </Modal>
}
