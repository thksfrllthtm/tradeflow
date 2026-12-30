import { useEffect, useState } from 'react'
import { goodsEstimatesApi } from '@/features/goods/goodsEstimatesApi'
import { parseCalculatorNumber } from '@/features/goods/lib/resultValues'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { Button } from '@/shared/components/Button/Button'
import { useConfirm } from '@/shared/components/ConfirmDialog/ConfirmDialog'
import { EmptyRow, EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { MoreIcon, PlusIcon, TrashIcon } from '@/shared/components/icons'
import { Menu, MenuItem, usePopover } from '@/shared/components/Popover/Popover'
import { Toast } from '@/shared/components/Toast/Toast'
import { formatRuDate } from '@/shared/lib/dates'
import { errorMessage } from '@/shared/lib/errorMessage'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { moneyText } from '@/shared/lib/rounding'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { GloveBatchSummary, glovesApi } from './glovesApi'
import { cashRest } from './lib/cashRest'
import '@/shared/styles/list-page.css'
import './gloves.css'

const shown = (value: string) => formatRuNumber(value) || '—'

// «Перчатки»: список партий. Партия — смета товаров с реквизитами партии, поэтому и удаляется как смета.
export function GlovesPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [batches, setBatches] = useState<GloveBatchSummary[]>([])
  const [loading, setLoading] = useState(true)
  // Не пришёл список — сообщение над таблицей; ошибка удаления — тостом.
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  // Партия, которая удаляется сейчас: её меню показывает спиннер, остальные недоступны.
  const [removing, setRemoving] = useState(0)
  const ask = useConfirm()

  useEffect(() => {
    let active = true
    glovesApi.batches()
      .then((list) => { if (active) setBatches(list) })
      .catch((reason) => { if (active) setLoadError(errorMessage(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  async function remove(batch: GloveBatchSummary) {
    if (!(await ask({ title: `Удалить партию ${batch.number || 'без номера'}? Удалятся её смета и сохранённые файлы.`, action: 'Удалить', danger: true }))) return
    setRemoving(batch.id); setError('')
    try {
      await goodsEstimatesApi.remove(batch.id)
      setBatches((list) => list.filter((other) => other.id !== batch.id))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRemoving(0)
    }
  }

  const empty = !loading && !loadError && batches.length === 0
  const owners = batches.some((batch) => batch.ownerName)
  const newBatch = <Button icon={<PlusIcon />} onClick={() => navigate(paths.glovesNew)}>Новая партия</Button>

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="gloves" onLogout={onLogout} />
    <section className="directory-page">
      <header className="gl-head">
        <h1>Перчатки</h1>
        {batches.length > 0 && <span>{batches.length} {plural(batches.length, 'партия', 'партии', 'партий')}</span>}
        {!empty && newBatch}
      </header>
      {loadError && <Alert>{loadError}</Alert>}
      {empty ? <EmptyState title="Партий пока нет" text="Загрузите файл поставщика — партия появится здесь после подбора цен." action={newBatch} />
        : <div className={loading ? 'dir-table-wrap gl-list-wrap dir-loading' : 'dir-table-wrap gl-list-wrap'}>
          <table className="dir-table gl-list">
            <thead><tr>
              <th scope="col">Инвойс</th><th scope="col">Дата инвойса</th><th scope="col">Вагон</th>
              <th scope="col" className="c-num">Мест</th><th scope="col" className="c-num">Пар</th><th scope="col" className="c-num">Сумма инвойса, USD</th>
              <th scope="col" className="c-num">К оплате, KZT</th><th scope="col" className="c-num">Касса, USD</th><th scope="col" className="c-num">Остаток кассы, USD</th>
              {owners && <th scope="col">Сотрудник</th>}
              <th scope="col" className="gl-menu" aria-label="Действия" />
            </tr></thead>
            <tbody>
              {batches.length === 0 ? <EmptyRow colSpan={owners ? 11 : 10}>{loading ? 'Загружаем…' : 'Список не загружен'}</EmptyRow>
                : batches.map((batch) => {
                  const priced = (parseCalculatorNumber(batch.totalCostUsd) ?? 0) > 0
                  return <tr key={batch.id} onClick={() => navigate(paths.glovesBatch(batch.id))}>
                    <td><Link className="gl-open" href={paths.glovesBatch(batch.id)} onClick={(event) => event.stopPropagation()}>{batch.number || 'без номера'}</Link></td>
                    <td className="gl-num">{batch.invoiceDate ? formatRuDate(batch.invoiceDate) : '—'}</td>
                    <td className="gl-num">{batch.wagon || '—'}</td>
                    <td className="c-num">{shown(batch.places)}</td>
                    <td className="c-num">{shown(batch.pairs)}</td>
                    <td className="c-num">{priced ? shown(batch.totalCostUsd) : '—'}</td>
                    <td className="c-num gl-payment">{priced ? shown(batch.customsPaymentsKzt) : '—'}</td>
                    <td className="c-num">{shown(batch.cashUsd)}</td>
                    <td className="c-num">{priced ? <Rest batch={batch} /> : <span className="dir-none gl-text">цены не подобраны</span>}</td>
                    {owners && <td>{batch.ownerName || '—'}</td>}
                    {/* Меню в портале: щелчки по нему всплывают по дереву React до строки — не открывать партию. */}
                    <td className="gl-menu" onClick={(event) => event.stopPropagation()}>
                      <RowMenu disabled={removing !== 0} loading={removing === batch.id} onRemove={() => void remove(batch)} />
                    </td>
                  </tr>
                })}
            </tbody>
          </table>
        </div>}
    </section>
    {error && <Toast onClose={() => setError('')}>{error}</Toast>}
  </main>
}

function Rest({ batch }: { batch: GloveBatchSummary }) {
  // По неполному итогу остаток был бы завышен и мог бы попасть «в норму».
  if (batch.incomplete) return <span className="gl-tag">итог неполный</span>
  const rest = cashRest(batch.cashUsd, { usdKzt: batch.usdKzt, totals: { customsPaymentsKzt: batch.customsPaymentsKzt } }, batch.gapMin, batch.gapMax)
  if (!rest) return <>—</>
  return <span className={rest.ok ? 'gl-rest-cell ok' : 'gl-rest-cell'}>{!rest.ok && <span className="gl-tag">{rest.label}</span>}<b>{formatRuNumber(moneyText(rest.rest))}</b></span>
}

function RowMenu({ disabled, loading, onRemove }: { disabled: boolean; loading: boolean; onRemove: () => void }) {
  const menu = usePopover()
  return <>
    <button type="button" ref={menu.anchor} className="icon-button sm ghost" data-tip="Действия с партией" aria-label="Действия с партией"
      aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} aria-busy={loading || undefined} onClick={menu.toggle}>
      {loading ? <span className="spinner" aria-hidden="true" /> : <MoreIcon />}
    </button>
    <Menu anchor={menu.anchor} open={menu.open} onClose={menu.close} align="end" label="Действия с партией">
      <MenuItem danger icon={<TrashIcon size={16} />} onClick={onRemove}>Удалить</MenuItem>
    </Menu>
  </>
}
