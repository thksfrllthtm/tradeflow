import { useEffect, useMemo, useRef, useState } from 'react'
import { photosOf } from '@/shared/lib/itemPhotos'
import { GoodsItemInput } from '@/shared/types/goods'
import { MAX_ROW_PHOTOS } from '../../lib/rowPhotos'
import { NOTHING_FOUND } from '@/shared/components/EmptyState/EmptyState'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { IconButton } from '@/shared/components/Button/Button'
import { Modal } from '@/shared/components/Modal/Modal'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, StarIcon, SwapIcon, TrashIcon } from '@/shared/components/icons'
import '@/shared/styles/list-page.css'
import './RowPhotos.css'

type Props = {
  items: GoodsItemInput[]
  itemId: string
  startIndex: number
  onClose: () => void
  onRemove: (itemId: string, index: number) => void
  onMakeMain: (itemId: string, index: number) => void
  onMove: (itemId: string, index: number, toId: string) => void
}

const rowName = (item: GoodsItemInput) => item.name || item.supplierName || 'Без наименования'

// Фото строки сметы: слева фото крупно, справа — все фото строки и действия: сделать главным,
// перенести в другую строку (список строк с поиском), удалить. ← → листают, Esc закрывает.
// Строка без фото закрывает окно.
export function RowPhotos({ items, itemId, startIndex, onClose, onRemove, onMakeMain, onMove }: Props) {
  const rowIndex = items.findIndex((item) => item.id === itemId)
  const item = items[rowIndex]
  const photos = item ? photosOf(item) : []
  const [index, setIndex] = useState(startIndex)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [moving, setMoving] = useState(false)
  const [query, setQuery] = useState('')
  const [moved, setMoved] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const current = Math.max(0, Math.min(index, photos.length - 1))
  const many = photos.length > 1

  function select(next: number) {
    setIndex(next); setConfirmDelete(false); setMoving(false)
  }
  const step = (delta: number) => select((current + delta + photos.length) % photos.length)

  useEffect(() => { if (photos.length === 0) onClose() }, [photos.length, onClose])
  useEffect(() => { if (moving) searchRef.current?.focus() }, [moving])
  useEffect(() => {
    if (!moved) return
    const timer = window.setTimeout(() => setMoved(''), 2600)
    return () => window.clearTimeout(timer)
  }, [moved])

  // Esc «закрыть окно» — у Modal. Открыт перенос или подтверждение удаления — Esc сначала закрывает их:
  // перехват раньше Modal (capture) и preventDefault — общий стек Esc такое нажатие пропускает.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!moving && !confirmDelete) return
        event.preventDefault()
        if (moving) setMoving(false)
        else setConfirmDelete(false)
        return
      }
      if ((event.target as HTMLElement).tagName === 'INPUT') return
      if (event.key === 'ArrowLeft' && many) step(-1)
      if (event.key === 'ArrowRight' && many) step(1)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  })

  const targets = useMemo(() => {
    const words = query.trim().toLowerCase()
    return items.map((other, at) => ({ other, at })).filter(({ other, at }) => other.id && other.id !== itemId
      && (!words || String(at + 1) === words || rowName(other).toLowerCase().includes(words)))
  }, [items, itemId, query])

  if (!item || photos.length === 0) return null

  function moveTo(target: GoodsItemInput, at: number) {
    onMove(itemId, current, target.id ?? '')
    setMoving(false); setQuery('')
    setMoved(`Фото перенесено в строку ${at + 1}`)
  }

  return <Modal bare dark label={`Фото строки ${rowIndex + 1}`} onClose={onClose} className="rp-card">
      <div className="rp-stage">
        <img src={photos[current]} alt={`Фото ${current + 1} из ${photos.length}, строка ${rowIndex + 1}`} />
        {many && <>
          <IconButton size="lg" tone="photo" className="rp-nav prev" onClick={() => step(-1)} label="Предыдущее фото"><ChevronLeftIcon size={20} /></IconButton>
          <IconButton size="lg" tone="photo" className="rp-nav next" onClick={() => step(1)} label="Следующее фото"><ChevronRightIcon size={20} /></IconButton>
        </>}
        <span className="rp-counter">{current + 1} / {photos.length}{current === 0 && ' · главное'}</span>
      </div>

      <aside className="rp-side">
        <header className="rp-head">
          <div>
            <span className="rp-row">Строка {rowIndex + 1}</span>
            <h2 title={rowName(item)}>{rowName(item)}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Закрыть" data-tooltip="Закрыть (Esc)"><CloseIcon /></button>
        </header>

        <section className="rp-section">
          <h3>Фото строки <span className="count">{photos.length}</span></h3>
          <div className="rp-grid" role="listbox" aria-label="Все фото строки">
            {photos.map((photo, at) => <button key={at} type="button" role="option" aria-selected={at === current} className={at === current ? 'rp-thumb active' : 'rp-thumb'} onClick={() => select(at)} data-tooltip={at === 0 ? 'Главное фото' : `Фото ${at + 1}`} aria-label={at === 0 ? 'Главное фото' : `Фото ${at + 1}`}>
              <img src={photo} alt="" />{at === 0 && <i>главное</i>}
            </button>)}
          </div>
        </section>

        <section className="rp-section rp-actions">
          {current > 0 && <button type="button" className="rp-action" onClick={() => { onMakeMain(itemId, current); select(0) }}>
            <StarIcon className="rp-action-icon" /><span>Сделать главным<small>миниатюра строки и первое фото для подбора кода</small></span>
          </button>}

          <div className={moving ? 'rp-move open' : 'rp-move'}>
            <button type="button" className="rp-action" onClick={() => { setMoving((open) => !open); setConfirmDelete(false) }} aria-expanded={moving} disabled={items.length < 2}>
              <SwapIcon className="rp-action-icon" /><span>Перенести в другую строку<small>если фото попало не к тому товару</small></span>
            </button>
            {moving && <div className="rp-targets">
              <SearchField inputRef={searchRef} value={query} onChange={setQuery} placeholder="Номер строки или название" label="Найти строку" />
              <ul>
                {targets.map(({ other, at }) => {
                  const count = photosOf(other).length
                  const full = count >= MAX_ROW_PHOTOS
                  return <li key={other.id}>
                    <button type="button" onClick={() => moveTo(other, at)} disabled={full} title={full ? `У строки уже ${MAX_ROW_PHOTOS} фото` : `Перенести фото в строку ${at + 1}`}>
                      <span className="rp-target-num">{at + 1}</span>
                      {count ? <img src={photosOf(other)[0]} alt="" /> : <span className="rp-target-empty" aria-hidden="true" />}
                      <span className="rp-target-name">{rowName(other)}</span>
                      <small>{full ? 'полно' : count ? `${count} фото` : 'без фото'}</small>
                    </button>
                  </li>
                })}
                {targets.length === 0 && <li className="rp-target-none">{NOTHING_FOUND}</li>}
              </ul>
            </div>}
          </div>

          {confirmDelete
            ? <div className="rp-confirm">
                <span>Удалить это фото из строки?</span>
                <div>
                  <button type="button" className="danger" onClick={() => { onRemove(itemId, current); setConfirmDelete(false) }}>Удалить</button>
                  <button type="button" className="secondary" onClick={() => setConfirmDelete(false)}>Отмена</button>
                </div>
              </div>
            : <button type="button" className="rp-action delete" onClick={() => { setConfirmDelete(true); setMoving(false) }}>
                <TrashIcon className="rp-action-icon" /><span>Удалить фото</span>
              </button>}
        </section>

        <footer className="rp-foot">
          {moved ? <span className="rp-done" role="status"><CheckIcon size={14} className="goods-inline-icon" /> {moved}</span> : <span>← → листать · Esc закрыть</span>}
        </footer>
      </aside>
  </Modal>
}
