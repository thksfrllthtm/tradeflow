import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { createdText } from '../MarkingListPage'
import { billNote } from '../stock/stockModel'
import { DASH, Tab, WarehouseTable, dayText } from './parts'
import { Loaded } from './useLoaded'
import { Refusal } from './warehouseApi'

const WIDTHS = [3, 9, 9, 18, 10, 10, 22, 19]

// «Отказы и недостачи» по накладным месяца. Номера — текстом: страницы накладных администратору не открываются.
export function RefusalsTab({ loaded }: { loaded: Loaded<Refusal[]> }) {
  const now = new Date()
  return <Tab loaded={loaded}>{(rows) => <WarehouseTable label="Отказы и недостачи" className="mkw-still" widths={WIDTHS} loading={loaded.loading}
    head={<>
      <th className="mkl-num-col">№</th>
      <th>Когда</th>
      <th>Накладная</th>
      <th>От кого и кому</th>
      <th>Что случилось</th>
      <th className="mkw-num">Кодов</th>
      <th>Причина</th>
      <th>Чем закончилось</th>
    </>}>
    <tbody>
      {rows.length === 0 ? <EmptyRow colSpan={WIDTHS.length}>За этот месяц отказов и недостач нет</EmptyRow>
        : rows.map((row, index) => <tr key={`${row.billKind}:${row.billId}:${row.what}`}>
          <td className="mkl-num-col">{index + 1}</td>
          <td className="mkw-date">{createdText(row.at, now)}</td>
          <td className="mkw-name">№ {row.billId}</td>
          <td>{row.from} → {row.to}</td>
          <td><span className={row.what === 'refusal' ? 'badge error' : 'badge warn'}>{row.what === 'refusal' ? 'Отказ' : 'Недостача'}</span></td>
          {/* Отказались не от всей накладной — тоже «из скольких». */}
          <td className="mkw-num mkw-strong">{row.what === 'shortage' || row.codes < row.total ? `${formatRuNumber(row.codes)} из ${formatRuNumber(row.total)}` : formatRuNumber(row.codes)}</td>
          <td>{row.bySystem ? `Отклонила система${row.reason && `: ${row.reason}`}` : row.reason || DASH}</td>
          <td>
            <span className={row.outcome === 'resent' ? 'badge ok' : 'badge warn'}>{row.outcome === 'resent' ? 'Отправлена снова' : 'Не закрыто'}</span>
            {row.outcome === 'resent' && <span className="mkl-sub">{[billNote(String(row.outcomeBillId)), row.outcomeAt && dayText(row.outcomeAt, now)].filter(Boolean).join(', ')}</span>}
          </td>
        </tr>)}
    </tbody>
  </WarehouseTable>}</Tab>
}
