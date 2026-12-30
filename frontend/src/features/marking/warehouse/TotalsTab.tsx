import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { roleLabels } from '@/shared/types/user'
import { Stages } from '../MarkingListPage'
import { Tab, WarehouseTable } from './parts'
import { Loaded } from './useLoaded'
import { Summary, SummaryBy, SummaryRow } from './warehouseApi'

// Этапы таблицы: заголовок и поле ответа. Процент — от выданных за месяц.
const STAGES: [title: string, field: 'applied' | 'sent' | 'cargo' | 'importer' | 'circulated' | 'client'][] = [
  ['Нанесено', 'applied'], ['Отправлено логистике', 'sent'], ['Принято логистикой', 'cargo'], ['У импортёра', 'importer'], ['Введено в оборот', 'circulated'], ['У клиента', 'client'],
]
const WIDTHS = [3, 14, 6, 5, 7.5, 7.5, ...STAGES.map(() => 6.6), 9, 8.4]
const NUMBERS = ['orders', 'rows', 'ordered', 'issued', 'applied', 'sent', 'cargo', 'importer', 'circulated', 'client', 'written', 'ours'] as const
type Totals = Pick<SummaryRow, typeof NUMBERS[number]>

// Клиент платит за выданное, кроме списанного за наш счёт. Меньше нуля — списано больше, чем выдано за месяц: коды прежних
// месяцев, клиенту их вернуть.
export const payable = (row: Pick<SummaryRow, 'issued' | 'ours'>) => row.issued - row.ours
const totalOf = (rows: SummaryRow[]) => Object.fromEntries(NUMBERS.map((name) => [name, rows.reduce((sum, row) => sum + row[name], 0)])) as Totals

// «Итоги»: за месяц по клиентам или импортёрам — заказано, выдано, докуда дошли коды, списано и сколько оплачивать.
export function TotalsTab({ loaded, by }: { loaded: Loaded<Summary>; by: SummaryBy }) {
  return <Tab loaded={loaded}>{({ month, rows }) => {
    const [year, number] = month.split('-').map(Number)
    return <WarehouseTable label="Итоги" className="mkw-totals mkw-still" widths={WIDTHS} loading={loaded.loading} foot="Счёт клиенту — по дате выдачи кодов"
      head={<>
        <th className="mkl-num-col">№</th>
        <th>{by === 'importer' ? 'Импортёр' : 'Клиент'}</th>
        <th className="mkw-num">Заказов</th>
        <th className="mkw-num">Строк</th>
        <th className="mkw-num">Заказано кодов</th>
        <th className="mkw-num">Выдано кодов</th>
        {STAGES.map(([title]) => <th key={title} className="mkl-stage-col">{title}</th>)}
        <th className="mkw-num">Списано</th>
        <th className="mkw-num">К оплате, кодов</th>
      </>}>
      <tbody>
        {rows.length === 0 ? <EmptyRow colSpan={WIDTHS.length}>За этот месяц ничего нет</EmptyRow>
          : rows.map((row, index) => <tr key={row.id}>
            <td className="mkl-num-col">{index + 1}</td>
            <td>
              <span className="mkw-name">{row.id ? row.name : by === 'importer' ? 'Без импортёра' : 'Без клиента'}</span>
              {row.role && <span className="mkl-sub">{roleLabels[row.role].toLowerCase()}</span>}
            </td>
            <Numbers row={row} pay={payable(row)} />
          </tr>)}
      </tbody>
      {rows.length > 0 && <tfoot><tr>
        <td />
        <td>Итого за {new Date(year, number - 1).toLocaleDateString('ru-RU', { month: 'long' })}</td>
        <Numbers row={totalOf(rows)} pay={rows.reduce((sum, row) => sum + payable(row), 0)} />
      </tr></tfoot>}
    </WarehouseTable>
  }}</Tab>
}

function Numbers({ row, pay }: { row: Totals; pay: number }) {
  return <>
    <td className="mkw-num">{formatRuNumber(row.orders)}</td>
    <td className="mkw-num">{formatRuNumber(row.rows)}</td>
    <td className="mkw-num">{formatRuNumber(row.ordered)}</td>
    <td className="mkw-num mkw-strong">{formatRuNumber(row.issued)}</td>
    <Stages stages={STAGES.map(([, field]) => ({ done: row[field], total: row.issued }))}
      details={STAGES.map(([title, field]) => `${title}: ${formatRuNumber(row[field])} из ${formatRuNumber(row.issued)}`)} />
    <td className={row.written > 0 ? 'mkw-num mkw-written' : 'mkw-num dir-none'}>{formatRuNumber(row.written)}{row.ours > 0 && <span className="mkl-sub">{formatRuNumber(row.ours)} за наш счёт</span>}</td>
    <td className="mkw-num mkw-pay">{formatRuNumber(pay)}</td>
  </>
}
