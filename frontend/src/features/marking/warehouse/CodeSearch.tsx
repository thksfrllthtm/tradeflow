import { EmptyState } from '@/shared/components/EmptyState/EmptyState'
import { Link } from '@/shared/router/Link'
import { paths } from '@/shared/router/router'
import { billNote, dateTimeText } from '../stock/stockModel'
import { DASH, Facts, LoadError, WarehouseTable, dayText } from './parts'
import { useLoaded } from './useLoaded'
import { CodeStep, CodeStepName, CodeWhere, FoundCode, WriteoffReason, warehouseApi } from './warehouseApi'
import { REASONS } from './WriteoffsTab'

// Шаг в таблице пути и коротко — в «Где сейчас» («У клиента — принят 24.12»).
const STEPS: Record<CodeStepName, [title: string, short: string]> = {
  issued: ['Выдан', 'выдан'],
  applied: ['Нанесён', 'нанесён'],
  sent: ['Отправлен логистике', 'отправлен'],
  cargo: ['Принят логистикой', 'принят'],
  toImporter: ['Отправлен импортёру', 'отправлен импортёру'],
  importer: ['Принят импортёром', 'принят'],
  circulated: ['Введён в оборот', 'введён в оборот'],
  handed: ['Передан клиенту', 'передан'],
  client: ['Принят клиентом', 'принят'],
  written: ['Списан', 'списан'],
}
const WHERE: Record<Exclude<CodeWhere, 'written'>, string> = { clients: 'У клиента', cargo: 'У логистики', importers: 'У импортёра', transit: 'Едет клиенту', client: 'У клиента' }
const WIDTHS = [4, 18, 24, 18, 36]

function whereBadge({ where, steps }: FoundCode, now: Date) {
  const last = steps.at(-1)
  const day = last?.at ? ` ${dayText(last.at, now)}` : ''
  if (where === 'written') return <span className="badge error">Списан{day}</span>
  return <span className={where === 'client' ? 'badge ok' : 'badge info'}>{WHERE[where]}{last && ` — ${STEPS[last.what][1]}${day}`}</span>
}

function documentText({ what, billId, note }: CodeStep, { fileName, rowNo }: FoundCode) {
  if (what === 'written') return REASONS[note as WriteoffReason]?.title ?? note
  if (billId) return billNote(String(billId))
  if (what === 'issued') return fileName && `заказ «${fileName}»${rowNo ? `, строка ${rowNo}` : ''}`
  return what === 'applied' ? 'отметка «Коды нанесены»' : note
}

// Поиск кода (?code=): чей он, где сейчас и весь его путь.
export function CodeSearch({ code }: { code: string }) {
  const { data, error, loading, reload } = useLoaded(() => warehouseApi.code(code), code)
  if (loading) return <p className="loading-text">Ищем…</p>
  if (!data) return <LoadError error={error} onRetry={reload} />
  if (!data.found) return <EmptyState title="Код не найден" />
  const now = new Date()
  const { fileName, rowNo } = data
  // Код списан вместе с заказом — открывается снимок заказа; ни заказа, ни снимка (fileId 0) — только имя.
  const href = data.deletedId ? paths.markingDeleted(data.deletedId) : data.fileId ? paths.marking(data.fileId) : ''
  return <>
    <Facts className="card card-pad" items={[
      ['Код', <span className="mkw-code">{data.code}</span>],
      ['Клиент', data.client],
      ['Заказ и строка', fileName && <>{href ? <Link className="mkw-link" href={href}>{fileName}</Link> : fileName}{rowNo ? `, строка ${rowNo}` : ''}</>],
      ['Товар', data.title],
      ['Где сейчас', whereBadge(data, now)],
    ]} />
    <h2 className="mkw-caption">Путь кода</h2>
    <WarehouseTable label="Путь кода" className="mkw-still mkw-low" widths={WIDTHS} head={<>
      <th className="mkl-num-col">№</th>
      <th>Когда</th>
      <th>Что произошло</th>
      <th>Кто</th>
      <th>Документ</th>
    </>}>
      <tbody>{data.steps.map((step, index) => <tr key={index}>
        <td className="mkl-num-col">{index + 1}</td>
        <td className="mkw-date">{dateTimeText(step.at) || DASH}</td>
        <td className="mkw-name">{STEPS[step.what][0]}</td>
        <td>{step.who || DASH}</td>
        <td>{documentText(step, data) || DASH}</td>
      </tr>)}</tbody>
    </WarehouseTable>
  </>
}
