import { useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Toast } from '@/shared/components/Toast/Toast'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { User } from '@/shared/types/user'
import { ShipmentsList } from './MarkingShipmentsPage'
import { StockSelection, selectedShipment, stockKey, stockMatches, toggleStock, validCount, wholeStock } from './markingStock'
import { Cargo, Shipment, ShipmentInput, StockRow, shipmentsApi } from './shipmentsApi'
import '@/shared/styles/list-page.css'
import './MarkingStock.css'

// Склад клиента: коды строк заказов, которые сотрудник открыл клиенту. Клиент отправляет их карго — выбранные строки
// с количеством или весь склад; ниже — его передачи и что с ними решил карго.
export function MarkingStockPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [rows, setRows] = useState<StockRow[]>([])
  const [shipments, setShipments] = useState<Shipment[]>([])
  const [cargos, setCargos] = useState<Cargo[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришли склад или передачи — сообщение под шапкой; ошибки отправки и списка карго — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [cargoId, setCargoId] = useState(0)
  const [selection, setSelection] = useState<StockSelection>({})
  const [sending, setSending] = useState(false)
  const ask = useConfirm()

  const load = () => Promise.all([shipmentsApi.stock(), shipmentsApi.shipments()])
    .then(([stock, list]) => { setRows(stock); setShipments(list); setLoadError('') })
    .catch((reason) => setLoadError(errorMessage(reason)))

  useEffect(() => {
    void load().finally(() => setLoading(false))
    shipmentsApi.cargos().then(setCargos, (reason) => setError(errorMessage(reason)))
  }, [])

  // Подтверждение, отправка и перечитать склад и передачи. Успех и «на складе меньше кодов» (409) сбрасывают выбор —
  // остатки изменились; ошибка проверки (400) оставляет выбор как был.
  async function send(items: ShipmentInput[], total: number) {
    const cargo = cargos.find((item) => item.id === cargoId)
    if (!cargo || items.length === 0) return
    // Выбор переживает поиск — в окне и число строк: часть выбранных может быть скрыта.
    const codes = `${formatRuNumber(total)} ${plural(total, 'код', 'кода', 'кодов')}`
    const lines = `${formatRuNumber(items.length)} ${plural(items.length, 'строки', 'строк', 'строк')}`
    if (!(await ask({ title: `Отправить ${codes} из ${lines} карго ${cargo.name}?`, action: 'Отправить' }))) return
    setSending(true); setError('')
    try {
      await shipmentsApi.send(cargo.id, items)
      setSelection({})
    } catch (reason) {
      setError(errorMessage(reason))
      if ((reason as Error & { status?: number }).status === 409) setSelection({})
    }
    await load()
    setSending(false)
  }

  const visible = rows.filter((row) => stockMatches(row, query))
  const picked = selectedShipment(rows, selection)
  const whole = wholeStock(rows)
  const empty = !loading && !loadError && rows.length === 0

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="markingStock" onLogout={onLogout} />
    <section className="directory-page mks-page">
      <PageHead title="Склад" />
      {loadError && <Alert>{loadError}</Alert>}
      {empty ? <p className="loading-text">На складе пока нет маркировок</p>
        : <>
          <div className="dir-toolbar mks-toolbar">
            <SearchField className="mks-search" value={query} onChange={setQuery} label="Поиск по складу" placeholder="Наименование или артикул" />
            <select className="mks-cargo" aria-label="Карго" value={cargoId || ''} onChange={(event) => setCargoId(Number(event.target.value))}>
              <option value="">Выберите карго</option>
              {cargos.map((cargo) => <option key={cargo.id} value={cargo.id}>{cargo.name}</option>)}
            </select>
            <Button variant="secondary" disabled={!cargoId || sending || whole.items.length === 0} onClick={() => void send(whole.items, whole.total)}>Отправить всё</Button>
            <Button loading={sending} disabled={!cargoId || !picked.ok} onClick={() => void send(picked.items, picked.total)}>Отправить выбранное</Button>
          </div>
          <div className={loading ? 'dir-table-wrap dir-loading' : 'dir-table-wrap'}>
            <table className="sheet dir-table tall mks-table">
              <thead><tr>
                <th>Товар</th>
                <th className="mks-order-col">Заказ</th>
                <th className="c-num">На складе</th>
                <th className="c-num">Отправлено</th>
                <th className="c-num">У карго</th>
                <th className="mks-pick-col">Отправить</th>
              </tr></thead>
              <tbody>
                {visible.length === 0 ? <EmptyRow colSpan={6}>{loading ? 'Загружаем…' : undefined}</EmptyRow>
                  : visible.map((row) => {
                    const key = stockKey(row)
                    const checked = key in selection
                    // Подпись для диктора: наименование, без него артикул, без обоих — номер строки.
                    const label = row.name || row.article || `строка ${row.sourceRow}`
                    return <tr key={key}>
                      <td>
                        <span className="mks-name">{row.name || '—'}</span>
                        {(row.article || row.sizes) && <span className="mks-sub">{[row.article, row.sizes].filter(Boolean).join(' · ')}</span>}
                      </td>
                      <td className="mks-order-col">
                        <span className="mks-file">{row.fileName}</span>
                        {row.fileCreatedAt && <span className="mks-sub">{new Date(row.fileCreatedAt).toLocaleDateString('ru-RU')}</span>}
                      </td>
                      <td className="c-num">{formatRuNumber(row.stock)}</td>
                      <td className="c-num">{formatRuNumber(row.sent)}</td>
                      <td className="c-num">{formatRuNumber(row.accepted)}</td>
                      <td className="mks-pick-col">
                        <div className="mks-pick">
                          <input type="checkbox" checked={checked} disabled={row.stock === 0 || sending} aria-label={`Выбрать «${label}»`}
                            onChange={() => setSelection((current) => toggleStock(current, row))} />
                          <input type="number" className="sm mks-count" inputMode="numeric" min={1} max={row.stock} step={1}
                            value={selection[key] ?? ''} disabled={!checked || sending} aria-label={`Сколько кодов «${label}» отправить`}
                            aria-invalid={checked && !validCount(selection[key], row.stock) || undefined}
                            onChange={(event) => setSelection((current) => ({ ...current, [key]: event.target.value }))} />
                        </div>
                      </td>
                    </tr>
                  })}
              </tbody>
            </table>
          </div>
        </>}
      <h2 className="mks-title">Передачи</h2>
      <ShipmentsList shipments={shipments} loading={loading} counterpart="cargo" />
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}
