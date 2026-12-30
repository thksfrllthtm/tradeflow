import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { navigate, paths } from '@/shared/router/router'
import { dateTimeText } from '../stock/stockModel'
import { DASH, Tab, WarehouseTable, dayText } from './parts'
import { Loaded } from './useLoaded'
import { DeletedOrder, DeletedStage } from './warehouseApi'

export const DELETED_STAGES: Record<DeletedStage, { title: string; tone: string }> = {
  draft: { title: 'Черновик', tone: '' },
  moderation: { title: 'На модерации', tone: 'info' },
  received: { title: 'Маркировки получены', tone: 'ok' },
}
const WIDTHS = [3, 13, 12, 12, 28, 7, 10, 15]

// «Удалённые заказы» месяца; строка открывает снимок заказа (DeletedOrderPage).
export function DeletedTab({ loaded }: { loaded: Loaded<DeletedOrder[]> }) {
  const now = new Date()
  return <Tab loaded={loaded}>{(rows) => <WarehouseTable label="Удалённые заказы" widths={WIDTHS} loading={loaded.loading}
    head={<>
      <th className="mkl-num-col">№</th>
      <th>Удалён</th>
      <th>Кто удалил</th>
      <th>Клиент</th>
      <th>Заказ</th>
      <th className="mkw-num">Строк</th>
      <th className="mkw-num">Кодов было</th>
      <th>Этап при удалении</th>
    </>}>
    <tbody>
      {rows.length === 0 ? <EmptyRow colSpan={WIDTHS.length}>За этот месяц удалённых заказов нет</EmptyRow>
        : rows.map((row, index) => <tr key={row.id} onClick={() => navigate(paths.markingDeleted(row.id))}>
          <td className="mkl-num-col">{index + 1}</td>
          <td className="mkw-date">{dateTimeText(row.deletedAt)}</td>
          <td>{row.deletedBy || DASH}</td>
          <td>{row.client || DASH}</td>
          <td>
            <Link className="mkl-name" href={paths.markingDeleted(row.id)} onClick={(event) => event.stopPropagation()}>{row.name}</Link>
            <span className="mkl-sub">{[row.sheet && `лист «${row.sheet}»`, `создан ${dayText(row.createdAt, now)}`].filter(Boolean).join(' · ')}</span>
          </td>
          <td className="mkw-num">{formatRuNumber(row.rows)}</td>
          <td className={row.codes > 0 ? 'mkw-num mkw-written' : 'mkw-num dir-none'}>{formatRuNumber(row.codes)}</td>
          <td><span className={`badge ${DELETED_STAGES[row.stage].tone}`}>{DELETED_STAGES[row.stage].title}</span></td>
        </tr>)}
    </tbody>
  </WarehouseTable>}</Tab>
}
