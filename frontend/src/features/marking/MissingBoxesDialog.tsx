import { ReactNode, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { BanIcon, CheckIcon, CloseIcon, RestoreIcon } from '@/shared/components/icons'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { MissingRow } from './importerShipmentsApi'
import { RowBoxes, ShipmentItem } from './shipmentsApi'
import { codesText, stockKey } from './stock/stockModel'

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

// Окно «Приехало не всё» импортёра и клиента (вся передача) и «Принять накладную» логиста (whole): все коробки отмечены,
// человек снимает неприехавшие и пишет причину. У строки не известны коды коробок — одна отметка на всю строку. После
// перечитывания причина и отметки у оставшихся коробок сохраняются, а принять нельзя, пока не загружены коробки новых rows.
const groupsOf = (rows: ShipmentItem[], boxes: ReadonlyMap<string, RowBoxes['boxes']>) => rows.map((row) => {
  const key = stockKey(row), known = boxes.get(key) ?? []
  return { row, key, known: known.length > 0, boxes: (known.length > 0 ? known : [{ code: '', count: row.count }]).map((box) => ({ ...box, id: `${key}|${box.code}` })) }
})

export function MissingBoxesDialog({ title, shipmentId, rows, load, whole, head, busy, error, onClose, onAccept }: Props) {
  // Коробки по строкам и rows, для которых они загружены.
  const [loaded, setLoaded] = useState<{ rows: ShipmentItem[]; groups: ReturnType<typeof groupsOf> } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Снятые отметки: «строка|код коробки».
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [note, setNote] = useState(NOTE)
  // Не key у окна: оно открылось бы заново, и фокус ушёл бы с переключателя накладных.
  const [shownId, setShownId] = useState(shipmentId)
  if (shownId !== shipmentId) {
    setShownId(shipmentId); setLoaded(null); setGone(new Set()); setNote(NOTE)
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
    }, (reason) => { if (current) setLoadError(errorMessage(reason)) })
    return () => { current = false }
  }, [load, shipmentId, rows, attempt])

  const groups = loaded?.groups ?? [], fresh = loaded?.rows === rows
  const total = groups.reduce((sum, group) => sum + group.boxes.length, 0), arrived = total - gone.size
  const noted = note.trim() !== ''
  const ready = fresh && (whole ? gone.size === 0 || noted : gone.size > 0 && arrived > 0 && noted)
  const reject = whole && loaded !== null && arrived === 0
  const close = () => { if (!busy) onClose() }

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

  return <Modal title={title} width={whole ? 560 : 440} onClose={close}
    footer={<>
      <Button variant="secondary" icon={<CloseIcon />} disabled={busy} onClick={close}>Отмена</Button>
      <Button variant={reject ? 'danger-solid' : 'primary'} icon={loaded && reject ? <BanIcon /> : <CheckIcon />} disabled={!ready} loading={busy} onClick={accept}>{!loaded ? 'Принять' : reject ? 'Отклонить накладную'
        : whole && !groups.every((group) => group.known) && gone.size === 0 ? 'Принять' : whole && gone.size === 0 ? `Принять ${formatRuNumber(total)} ${plural(total, 'коробку', 'коробки', 'коробок')}` : `Принять ${arrived} из ${total}`}</Button>
    </>}>
    {head && <div className="mk-missing-head">{head}</div>}
    {loadError ? <Alert action={<Button variant="secondary" size="sm" icon={<RestoreIcon size={14} />} onClick={() => setAttempt(attempt + 1)}>Повторить</Button>}>{loadError}</Alert>
      : !loaded ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : <div className="mk-send">
        <p className="mk-marks-note">Снимите отметку с коробок, которые не приехали</p>
        {groups.map(({ row, key, known, boxes: list }) => {
          const name = [row.name, row.article, row.sizes].filter(Boolean).join(' · ')
          const ids = list.map((box) => box.id), some = ids.some((id) => !gone.has(id))
          return <div key={key} className="mk-missing" role="group" aria-label={name}>
            {whole ? <label>
              <input type="checkbox" checked={some} disabled={busy || !fresh} onChange={() => mark(ids, !some)} />
              <span className="mk-send-label">{name}</span>
            </label> : <p className="mk-send-label">{name}</p>}
            {(!whole || known) && <div className={whole ? 'mk-missing-boxes' : 'mk-missing'}>{list.map((box) => <label key={box.id}>
              <input type="checkbox" checked={!gone.has(box.id)} disabled={busy || !fresh} onChange={() => mark([box.id], gone.has(box.id))} />
              <span>{whole ? box.code : `${known ? box.code : 'Вся строка'} · ${codesText(box.count)}`}</span>
            </label>)}</div>}
          </div>
        })}
        {!whole && arrived === 0 && <p className="mk-marks-note" role="status">Не приехало ничего — закройте окно и нажмите «Отклонить»</p>}
        {(!whole || gone.size > 0) && <label>Причина
          <textarea value={note} maxLength={500} rows={3} required disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>}
      </div>}
    {error && <Alert className="mk-missing-error">{error}</Alert>}
  </Modal>
}
