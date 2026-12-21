import { useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { Button } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { errorMessage } from '@/shared/lib/errorMessage'
import { MissingRow } from './importerShipmentsApi'
import { RowBoxes, ShipmentItem } from './shipmentsApi'
import { codesText, stockKey } from './stock/stockModel'

type Props = {
  title: string
  // Передача и её ждущие строки, которые принимают; load — коробки ждущих строк передачи (boxes у API логиста, импортёра и клиента).
  // Передачу перечитали (rows — другой массив) — коробки загружаются заново; тот же состав — тот же массив.
  shipmentId: number
  rows: ShipmentItem[]
  load: (id: number) => Promise<RowBoxes[]>
  // Запрос приёмки идёт — закрыть и отправить ещё раз нельзя; error — чем он кончился: отметки и причина остаются.
  busy: boolean
  error: string
  onClose: () => void
  // missing — строки, где приехало не всё; у строки, не приехавшей целиком, boxes пуст.
  onAccept: (missing: MissingRow[], note: string) => void
}

// Окно «Приехало не всё» логиста (одна строка), импортёра и клиента (вся передача): все коробки отмечены, человек снимает
// неприехавшие и пишет причину. У строки не известны коды коробок — одна отметка на всю строку. После перечитывания
// причина и отметки у оставшихся коробок сохраняются, а принять нельзя, пока не загружены коробки новых rows.
const groupsOf = (rows: ShipmentItem[], boxes: ReadonlyMap<string, RowBoxes['boxes']>) => rows.map((row) => {
  const key = stockKey(row), known = boxes.get(key) ?? []
  return { row, key, known: known.length > 0, boxes: (known.length > 0 ? known : [{ code: '', count: row.count }]).map((box) => ({ ...box, id: `${key}|${box.code}` })) }
})

export function MissingBoxesDialog({ title, shipmentId, rows, load, busy, error, onClose, onAccept }: Props) {
  // Коробки по строкам и rows, для которых они загружены.
  const [loaded, setLoaded] = useState<{ rows: ShipmentItem[]; groups: ReturnType<typeof groupsOf> } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Снятые отметки: «строка|код коробки».
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [note, setNote] = useState('Не приехала')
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
  const ready = fresh && gone.size > 0 && arrived > 0 && note.trim() !== ''
  const close = () => { if (!busy) onClose() }

  function toggle(id: string) {
    const next = new Set(gone)
    if (!next.delete(id)) next.add(id)
    setGone(next)
  }
  function accept() {
    onAccept(groups.flatMap(({ row, known, boxes: all }) => {
      const missing = all.filter((box) => gone.has(box.id))
      return missing.length === 0 ? [] : [{ fileId: row.fileId, sourceRow: row.sourceRow, boxes: known && missing.length < all.length ? missing.map((box) => box.code) : [] }]
    }), note.trim())
  }

  return <Modal title={title} width={440} onClose={close}
    footer={<>
      <Button variant="secondary" disabled={busy} onClick={close}>Отмена</Button>
      <Button disabled={!ready} loading={busy} onClick={accept}>{loaded ? `Принять ${arrived} из ${total}` : 'Принять'}</Button>
    </>}>
    {loadError ? <Alert action={<Button variant="secondary" size="sm" onClick={() => setAttempt(attempt + 1)}>Повторить</Button>}>{loadError}</Alert>
      : !loaded ? <p className="mk-marks-note" role="status">Загружаем…</p>
      : <div className="mk-send">
        <p className="mk-marks-note">Снимите отметку с коробок, которые не приехали</p>
        {groups.map(({ row, key, known, boxes: list }) => {
          const name = [row.name, row.article, row.sizes].filter(Boolean).join(' · ')
          return <div key={key} className="mk-missing" role="group" aria-label={name}>
            <p className="mk-send-label">{name}</p>
            {list.map((box) => <label key={box.id}>
              <input type="checkbox" checked={!gone.has(box.id)} disabled={busy || !fresh} onChange={() => toggle(box.id)} />
              <span>{known ? box.code : 'Вся строка'} · {codesText(box.count)}</span>
            </label>)}
          </div>
        })}
        {arrived === 0 && <p className="mk-marks-note" role="status">Не приехало ничего — закройте окно и нажмите «Отклонить»</p>}
        <label>Причина
          <textarea value={note} maxLength={500} rows={3} required disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>
      </div>}
    {error && <Alert className="mk-missing-error">{error}</Alert>}
  </Modal>
}
