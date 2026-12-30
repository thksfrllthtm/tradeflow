import { EmptyRow } from '@/shared/components/EmptyState/EmptyState'
import { formatRuNumber } from '@/shared/lib/formatDisplayNumber'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { daysText } from '../markingList'
import { DASH, Tab, WarehouseTable, dayText } from './parts'
import { Loaded } from './useLoaded'
import { BillKind, StuckKind, StuckRow } from './warehouseApi'

const KINDS: Record<StuckKind, { title: string; tone: string }> = {
  unapplied: { title: 'Коды не нанесены', tone: 'warn' },
  bill: { title: 'Накладная не принята', tone: 'warn' },
  disabled: { title: 'Сотрудник отключён', tone: 'error' },
  moderation: { title: 'Ждёт модерации', tone: 'info' },
  free: { title: 'Свободный заказ', tone: '' },
  edit: { title: 'Просьба о правке', tone: 'info' },
  rows: { title: 'Просят добавить строки', tone: 'info' },
}
const SENT_TO: Record<BillKind, string> = { cargo: 'логистике', importer: 'импортёру', client: 'клиенту' }
const WIDTHS = [3, 16, 11, 30, 8, 6, 16, 10]

// Под заказом или накладной — с какого числа ждут.
function sinceText({ kind, billKind, rowNo, since }: StuckRow, now: Date) {
  const day = dayText(since, now)
  if (kind === 'unapplied') return `коды выданы ${day}`
  if (kind === 'bill') return `отправлена ${billKind ? `${SENT_TO[billKind]} ` : ''}${day}`
  if (kind === 'disabled') return `у ${billKind === 'importer' ? 'импортёра' : 'логиста'}, отключён ${day}`
  if (kind === 'edit') return `строка ${rowNo}, просьба от ${day}`
  if (kind === 'rows') return `просьба от ${day}`
  return `отправлен ${day}`
}

// «Зависло»: чего ждут дольше срока. Накладные — текстом: их страницы администратору не открываются.
export function StuckTab({ loaded }: { loaded: Loaded<StuckRow[]> }) {
  const now = new Date()
  return <Tab loaded={loaded}>{(rows) => <WarehouseTable label="Зависло" className="mkw-still" widths={WIDTHS} loading={loaded.loading}
    head={<>
      <th className="mkl-num-col">№</th>
      <th>Что ждёт</th>
      <th>Клиент</th>
      <th>Заказ или накладная</th>
      <th className="mkw-num">Кодов</th>
      <th className="mkw-num">Строк</th>
      <th>У кого ход</th>
      <th>Ждёт</th>
    </>}>
    <tbody>
      {rows.length === 0 ? <EmptyRow colSpan={WIDTHS.length}>Ничего не зависло</EmptyRow>
        : rows.map((row, index) => <tr key={index}>
          <td className="mkl-num-col">{index + 1}</td>
          <td><span className={`badge ${KINDS[row.kind].tone}`}>{KINDS[row.kind].title}</span></td>
          <td>{row.client || DASH}</td>
          <td>
            {row.billId ? <span className="mkw-name">Накладная № {row.billId}</span> : <Link className="mkl-name" href={paths.marking(row.fileId)}>{row.fileName}</Link>}
            <span className="mkl-sub">{sinceText(row, now)}</span>
          </td>
          <td className="mkw-num mkw-strong">{formatRuNumber(row.codes)}</td>
          <td className="mkw-num">{formatRuNumber(row.rows)}</td>
          <td>
            {row.turn || 'Никто не взял'}
            {(row.turnNote || !row.turn) && <span className="mkl-sub">{row.turnNote || 'импортёр не назначен'}</span>}
          </td>
          <td><span className="mkw-name">{daysText(row.days)}</span><span className="mkl-sub">{row.limit ? `срок ${row.limit}` : 'сразу'}</span></td>
        </tr>)}
    </tbody>
  </WarehouseTable>}</Tab>
}
