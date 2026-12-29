import { Fragment } from 'react'
import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { navigate, pageOf, pageParam, paths, useQueryParams } from '@/shared/router/router'
import { BILL_PLACES, BillPlace, SteppedBill, STAGES, TURN_STAGE, billAt, billMatches, billPath, billPlace, billRows, billStages, billStep, billStrip, billTurn, importerStep, nextStep, stageDetails } from './importerBill'
import { placeGroupPage, placeGroups } from './markingList'
import { PAGE_SIZE, Pager, Stages, createdText } from './MarkingListPage'
import { GroupHead, OpenCell, PlaceDetails, PlaceStrip, StepCell, toggled, usePlace } from './PlaceList'
import { rowsText } from './stock/stockModel'

// Свёрнутые группы и раскрытые накладные (id) хранит AcceptancePage: список размонтируется, пока открыта накладная, а после
// возврата из неё должен остаться прежним. При открытии страницы свёрнуты группы, где от импортёра ничего не ждут.
export type BillsView = { closed: ReadonlySet<BillPlace>; opened: ReadonlySet<number> }
export const BILLS_VIEW: BillsView = { closed: new Set<BillPlace>(['client', 'rejected']), opened: new Set() }
const COLUMNS = 10

// Список «Приёмки» импортёра — как у логиста (CargoOrders): полоса «Где товар» и накладные группами по этим местам. «Клиент» —
// клиенты заказов накладной (clientName): виден и до приёмки. Кнопок
// действий нет: шаг делают на странице накладной, её открывает строка; уголок слева раскрывает путь накладной и её строки.
// Загрузка, поле поиска и страница накладной — AcceptancePage. importerId — за какого импортёра действует администратор.
export function ImporterBills({ bills, view, onView, importerId }: { bills: (SteppedBill & { who: string })[]; view: BillsView; onView: (view: BillsView) => void; importerId?: number }) {
  // Место (?place= — сегмент полосы; пусто — все), поиск (?q=) и страница (?page=) — в адресе.
  const [params, setParams] = useQueryParams()
  const query = params.get('q') ?? '', page = pageOf(params)
  const { closed, opened } = view

  const now = new Date()
  const strip = billStrip(bills, now, importerId !== undefined)
  const place = usePlace(strip)
  // Место — накладные с кодами в нём (как считает полоса), каждая — в своей группе.
  const visible = bills.filter((bill) => (!place || billAt(bill)[place] > 0) && billMatches(bill, query, bill.clientName))
  // Выбрано место или идёт поиск — группы раскрыты все: найденное не должно прятаться в свёрнутой.
  const allOpen = place !== undefined || query.trim() !== ''
  const list = placeGroups(BILL_PLACES, billPlace, visible, allOpen ? new Set() : closed, page, PAGE_SIZE)
  // Заголовок группы после щелчка остаётся перед глазами: открывается страница, где он теперь стоит.
  function toggleGroup(group: BillPlace) {
    const next = toggled(closed, group)
    onView({ ...view, closed: next })
    setParams({ page: pageParam(placeGroupPage(BILL_PLACES, billPlace, visible, next, group, PAGE_SIZE)) })
  }

  return <section className="card mkl-card" aria-label="Накладные">
    <PlaceStrip strip={strip} place={place} onPick={(next) => setParams({ place: next, page: '' })} />
    <div className="dir-table-wrap">
      <table className="sheet dir-table tall mkl-table mkl-bills mkl-grouped mkl-grouped-bills" aria-label="Накладные">
        <thead><tr>
          <th className="mkl-open-col" aria-label="Строки накладной" />
          <th className="mkl-num-col">№</th>
          <th className="mkl-client-col">Логистика</th>
          <th className="mkl-client-col">Клиент</th>
          <th className="mkl-file-col">Накладная</th>
          <th className="mkl-codes-col">Кодов</th>
          {STAGES.map((title) => <th key={title} className="mkl-stage-col">{title}</th>)}
          <th className="mkl-step-col">На этом шаге</th>
        </tr></thead>
        <tbody>
          {list.total === 0 ? <EmptyRow colSpan={COLUMNS}>{bills.length === 0 ? 'Передач от логистики пока нет' : undefined}</EmptyRow>
            : list.groups.map((group) => <Fragment key={group.place}>
              <GroupHead colSpan={COLUMNS} title={group.title} count={group.count} open={group.open} fixed={allOpen} warn={billTurn(group.place)} onToggle={() => toggleGroup(group.place)} />
              {group.items.map((bill, index) => {
                const href = paths.importerShipments({ importer: importerId, place, q: query, page, id: bill.id })
                const stages = billStages(bill, true)
                const step = nextStep(importerStep(bill))
                const label = `Строки накладной № ${bill.id}`
                const open = opened.has(bill.id)
                return <Fragment key={bill.id}>
                  <tr onClick={() => navigate(href, { search: true })}>
                    <OpenCell label={label} open={open} onToggle={() => onView({ ...view, opened: toggled(opened, bill.id) })} />
                    <td className="mkl-num-col">{group.from + index}</td>
                    <td className="mkl-client-col">{bill.who ? <span className="mkl-client">{bill.who}</span> : <span className="dir-none">—</span>}</td>
                    <td className="mkl-client-col">{bill.clientName ? <span className="mkl-client">{bill.clientName}</span> : <span className="dir-none">—</span>}</td>
                    <td className="mkl-file-col">
                      <Link className="mkl-name" href={href} search onClick={(event) => event.stopPropagation()}>№ {bill.id}</Link>
                      <span className="mkl-sub">{[rowsText(bill.items.length), createdText(bill.createdAt, now), bill.changedAt && `изменена ${createdText(bill.changedAt, now)}`].filter(Boolean).join(' · ')}</span>
                    </td>
                    <td className="mkl-codes-col">{formatRuNumber(bill.codeCount)}</td>
                    <Stages stages={stages} details={stageDetails(stages)} mine={step ? [TURN_STAGE[step]] : undefined} />
                    <StepCell step={billStep(bill, now)} />
                  </tr>
                  {open && <tr className="mkl-details"><td colSpan={COLUMNS}>
                    <PlaceDetails title="Путь накладной" path={billPath(bill, importerId !== undefined)} rows={billRows(bill, importerId !== undefined)} link={<Link href={href} search>Открыть накладную</Link>} label={label} now={now} />
                  </td></tr>}
                </Fragment>
              })}
            </Fragment>)}
        </tbody>
      </table>
    </div>
    <div className="mkl-foot">
      <span className="mkl-shown">Показано <b>{list.shown}</b> из {list.total}</span>
      <Pager page={list.page} pages={list.pages} onPage={(next) => setParams({ page: pageParam(next) })} />
    </div>
  </section>
}
