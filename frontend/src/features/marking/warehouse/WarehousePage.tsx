import { FormEvent, useEffect, useState } from 'react'
import { Alert } from '@/shared/components/Alert/Alert'
import { AppHeader } from '@/shared/components/AppHeader/AppHeader'
import { BackLink } from '@/shared/components/BackLink/BackLink'
import { PageHead } from '@/shared/components/PageHead/PageHead'
import { SearchField } from '@/shared/components/SearchField/SearchField'
import { Segmented } from '@/shared/components/Segmented/Segmented'
import { todayIso } from '@/shared/lib/dates'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { plural } from '@/shared/lib/plural'
import { useQueryParams } from '@/shared/router/router'
import { User } from '@/shared/types/user'
import { listPath } from '../markingList'
import { rowsText } from '../stock/stockModel'
import { CodeSearch } from './CodeSearch'
import { DeletedTab } from './DeletedTab'
import { RefusalsTab } from './RefusalsTab'
import { StuckTab } from './StuckTab'
import { TotalsTab } from './TotalsTab'
import { useLoaded } from './useLoaded'
import { PlaceName, SummaryBy, WarehousePlace, Writeoff, warehouseApi } from './warehouseApi'
import { WriteoffsTab } from './WriteoffsTab'
import '@/shared/styles/list-page.css'
import '../MarkingListPage.css'
import './WarehousePage.css'

const TABS = ['totals', 'stuck', 'writeoffs', 'deleted', 'refusals'] as const
const BY: { value: SummaryBy; label: string }[] = [{ value: 'client', label: 'По клиентам' }, { value: 'importer', label: 'По импортёрам' }]

const billsText = (count: number) => `${formatRuNumber(count)} ${plural(count, 'накладная', 'накладные', 'накладных')}`
// Плашки: название и что сказать после числа строк.
const PLACES: Record<PlaceName, { title: string; note: (place: WarehousePlace) => string }> = {
  moderation: { title: 'На модерации', note: ({ orders = 0 }) => `${formatRuNumber(orders)} ${plural(orders, 'заказ', 'заказа', 'заказов')}` },
  clients: { title: 'У клиентов', note: ({ applied = 0 }) => `нанесено ${formatRuNumber(applied)}` },
  cargo: { title: 'У логистики', note: ({ bills = 0 }) => billsText(bills) },
  importers: { title: 'У импортёров', note: ({ waiting = 0, codes }) => waiting === 0 ? '' : `ждут ввода в оборот${waiting < codes ? ` ${formatRuNumber(waiting)}` : ''}` },
  transit: { title: 'Едут клиенту', note: ({ bills = 0 }) => billsText(bills) },
  client: { title: 'У клиента', note: () => 'приняты' },
}

// «Склад маркировок» администратора: где коды сейчас, итоги месяца, что зависло, списанные коды, удалённые заказы, отказы и
// недостачи. Вкладка, месяц, разрез итогов и искомый код — в адресе. Код найден — вместо вкладок его путь.
export function WarehousePage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [params, setParams] = useQueryParams()
  const code = (params.get('code') ?? '').trim()
  const [draft, setDraft] = useState(code)
  useEffect(() => setDraft(code), [code])
  // Ошибка действия на «Списанных»: видна и после ухода с вкладки или в поиск кода, пока её не закроют.
  const [error, setError] = useState('')

  function search(event: FormEvent) {
    event.preventDefault()
    setParams({ code: draft.trim() })
  }

  return <main className="app-shell directory-shell">
    <AppHeader user={user} section="marking" onLogout={onLogout} />
    <section className="directory-page mkl-page">
      <PageHead title="Склад маркировок"
        back={code ? <BackLink onClick={() => setParams({ code: '' })}>Склад</BackLink> : <BackLink href={listPath()}>Маркировки</BackLink>}
        actions={<form role="search" onSubmit={search}><SearchField className="mkl-head-search" value={draft} onChange={setDraft} label="Найти код маркировки" placeholder="Найти код маркировки" /></form>} />
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {code ? <CodeSearch code={code} /> : <Sections onError={setError} />}
    </section>
  </main>
}

function Sections({ onError }: { onError: (message: string) => void }) {
  const [params, setParams] = useQueryParams()
  const tab = TABS.find((name) => name === params.get('tab')) ?? 'totals'
  const by: SummaryBy = params.get('by') === 'importer' ? 'importer' : 'client'
  const asked = params.get('month') ?? ''
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : todayIso().slice(0, 7)
  // Всё сразу: числа на вкладках — длины их списков.
  const summary = useLoaded(() => warehouseApi.summary(month, by), `${month} ${by}`)
  const stuck = useLoaded(warehouseApi.stuck, '')
  const writeoffs = useLoaded(() => warehouseApi.writeoffs(month), month)
  const deleted = useLoaded(() => warehouseApi.deleted(month), month)
  const refusals = useLoaded(() => warehouseApi.refusals(month), month)

  return <>
    {summary.data && <section className="card mkl-places mkw-places" aria-label="Где коды сейчас">
      {summary.data.places.map((item) => <div key={item.place} className="mkl-place"><span className="mkl-place-text">
        <span className="mkl-place-title">{PLACES[item.place].title}</span>
        <span className="mkl-place-codes"><b>{formatRuNumber(item.codes)}</b> {plural(item.codes, 'код', 'кода', 'кодов')}</span>
        <span className="mkl-place-sub">{[rowsText(item.rows), item.rows > 0 && PLACES[item.place].note(item)].filter(Boolean).join(' · ')}</span>
      </span></div>)}
    </section>}
    <div className="dir-toolbar mkw-toolbar">
      <Segmented role="tablist" label="Разделы склада" value={tab} onChange={(next) => setParams({ tab: next === 'totals' ? '' : next })} options={[
        { value: 'totals', label: 'Итоги' },
        { value: 'stuck', label: 'Зависло', count: stuck.data?.length },
        { value: 'writeoffs', label: 'Списанные', count: writeoffs.data?.length },
        { value: 'deleted', label: 'Удалённые заказы', count: deleted.data?.length },
        { value: 'refusals', label: 'Отказы и недостачи', count: refusals.data?.length },
      ]} />
      <div className="mkw-tools">
        {tab === 'totals' && <Segmented role="radiogroup" label="Итоги" value={by} onChange={(next) => setParams({ by: next === 'client' ? '' : next })} options={BY} />}
        {tab === 'stuck' && <span>Дольше срока: решение сотрудника — 2 дня, шаг с товаром — 14 дней</span>}
        {tab === 'writeoffs' && writeoffs.data && <WrittenSum rows={writeoffs.data} />}
        {tab !== 'stuck' && <input type="month" className="mkw-month" aria-label="Месяц" value={month} onChange={(event) => setParams({ month: event.target.value })} />}
      </div>
    </div>
    {tab === 'totals' && <TotalsTab loaded={summary} by={by} />}
    {tab === 'stuck' && <StuckTab loaded={stuck} />}
    {tab === 'writeoffs' && <WriteoffsTab loaded={writeoffs} onPaid={summary.reload} onError={onError} />}
    {tab === 'deleted' && <DeletedTab loaded={deleted} />}
    {tab === 'refusals' && <RefusalsTab loaded={refusals} />}
  </>
}

function WrittenSum({ rows }: { rows: Writeoff[] }) {
  const sum = (list: Writeoff[]) => list.reduce((total, row) => total + row.codes, 0)
  const codes = sum(rows)
  return <span>Списано <b>{formatRuNumber(codes)}</b> {plural(codes, 'код', 'кода', 'кодов')}, из них <b>{formatRuNumber(sum(rows.filter((row) => row.ours)))}</b> за наш счёт</span>
}
